import { describe, expect, it } from 'vitest';
import { dateWords, firstRequest, pageNames } from '../src/session-search.js';
import { setup } from './helpers/email-fixture.js';

describe('searching edits', () => {
  it('matches title, who asked, publish date, pages, summary and the original request; every word must match', async () => {
    const { cp, users } = await setup();
    const create = async (title: string, cookie: string) => {
      const res = await cp.app.request('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ title }) });
      return ((await res.json()) as { session: { id: string } }).session.id;
    };
    const worship = await create('[The Crossing] Sunday Worship Thread 12/06/26', users.office.cookie);
    cp.db.updateSession(worship, { status: 'merged', merged_at: '2026-12-02T18:00:00.000Z', changed_files_json: JSON.stringify(['src/content/sermons/kingdom-come-matthew.json']) });
    cp.db.upsertSessionArchive({
      sessionId: worship,
      transcriptJson: JSON.stringify({ entries: [
        { role: 'user', text: '<standing_instructions from="admin">Always be kind</standing_instructions>\n<email_thread ref="x"><request from="Linda">Details for Thanksgiving Service: Speaker Rev. Daniel Tai</request></email_thread>' },
        { role: 'assistant', text: 'I edited src/pages/index.astro' },
      ] }),
      handoffSummary: 'Added a placeholder title for the Dec 6 sermon.',
    });
    const draft = await create('Picnic page', users.pastor.cookie);
    cp.db.updateSession(draft, { changed_files_json: JSON.stringify(['src/pages/events.astro']) });

    const search = async (q: string, published = false) =>
      ((await (await cp.app.request(`/api/sessions/search?q=${encodeURIComponent(q)}${published ? '&published=1' : ''}`, { headers: { Cookie: users.youth.cookie } })).json()) as {
        results: Array<{ sessionId: string; match: { field: string; snippet: string } | null; pages: string[] }>;
      }).results;

    expect((await search('worship')).map((r) => r.sessionId)).toEqual([worship]);
    expect((await search('worship'))[0]!.match).toBeNull(); // matched in the title
    const byRequest = await search('thanksgiving');
    expect(byRequest.map((r) => r.sessionId)).toEqual([worship]);
    expect(byRequest[0]!.match).toEqual({ field: 'request', snippet: expect.stringContaining('Thanksgiving Service') });
    expect((await search('placeholder'))[0]!.match!.field).toBe('summary');
    expect((await search('linda office'))[0]!.match!.field).toBe('who'); // the owner's name
    expect((await search('sermons'))[0]!.pages).toEqual(['sermons kingdom come matthew']);
    expect((await search('events')).map((r) => r.sessionId)).toEqual([draft]); // drafts match on pages
    expect((await search('worship dec')).map((r) => r.sessionId)).toEqual([worship]); // date words
    expect(await search('worship picnic')).toEqual([]); // every word must match
    expect(await search('kind')).toEqual([]); // standing instructions are not the request
    expect(await search('index.astro')).toEqual([]); // the rest of the chat is not searched
    expect(await search('picnic', true)).toEqual([]); // published only
    expect(await search('')).toEqual([]);
  });

  it('helpers: date words, page names, first request', () => {
    expect(dateWords('2026-12-06T20:00:00Z')).toMatch(/12\/06\/26 · 12\/6\/2026 · 2026-12-06 · December 6, 2026 · Dec 6/);
    expect(pageNames(['src/pages/events/index.astro', 'public/images/2026/retreat.webp'])).toEqual(['events', 'retreat']);
    expect(firstRequest('not json')).toBe('');
  });
});
