/**
 * The handoff note of a draft that leaves the improved side: which source is used, in order
 * (capture, export from the runner, salvage by a model, git), with every source faked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import type { HalleyConfig } from '../src/config.js';
import { createHandoffSalvager, HANDOFF_SALVAGE_CEILING_USD } from '../src/handoff-salvage.js';
import { checkTranscript, handoffSummaryOf, resolveHandoffNote, SALVAGE_FRAGMENT_CHARS, type HandoffSources } from '../src/move-handoff.js';
import type { ModelCatalogService, RuntimeModelConfigStore } from '../src/proxy/model-catalog.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

const HEAD = 'c3'.repeat(20);
const transcript = (text: string) => JSON.stringify({ entries: [{ role: 'user', text }, { role: 'assistant', text: 'Done.' }] });

function setup() {
  const clock = new FakeClock();
  const { db } = makeTestDb(clock);
  const session = makeTestSession(db, { side: 'improved' });
  const asked: string[] = [];
  const sources = (over: Partial<HandoffSources> = {}): HandoffSources => ({
    db,
    exportTranscript: async () => {
      asked.push('export');
      return transcript('From the runner');
    },
    salvage: async (fragments) => {
      asked.push(`salvage:${fragments.length}`);
      return 'The person asked for new Easter times.';
    },
    describeBranch: async () => {
      asked.push('git');
      return { checkpoints: ['Added Easter times', 'Fixed the heading'], changedFiles: ['M\tsrc/pages/easter.md'] };
    },
    ...over,
  });
  return { db, session, asked, sources };
}

describe('handoff note sources, in order', () => {
  it('1. uses the newest readable capture and asks nothing else', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, transcript('Older request'));
    t.db.saveTranscriptCapture(t.session.id, transcript('Newest request'));
    const note = await resolveHandoffNote(t.sources(), t.session, { reason: 'move', headSha: HEAD });
    expect(note.source).toBe('capture');
    expect(note.note).toContain('Newest request');
    expect(note.note).toContain(`commit ${HEAD.slice(0, 7)}`);
    expect(note.note).toMatch(/moved back to the normal version/);
    expect(JSON.parse(note.transcriptJson!).entries).toHaveLength(2);
    expect(t.asked).toEqual([]);
  });

  it('1b. skips a damaged newest capture for an older readable one', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, transcript('The readable one'));
    t.db.saveTranscriptCapture(t.session.id, '{"entries":[{"role":"user","text":"cut of');
    const note = await resolveHandoffNote(t.sources(), t.session, { reason: 'move', headSha: HEAD });
    expect(note.source).toBe('capture');
    expect(note.note).toContain('The readable one');
    expect(t.asked).toEqual([]);
  });

  it('2. reads the transcript from the runner when no capture is usable', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, 'not json at all');
    const note = await resolveHandoffNote(t.sources(), t.session, { reason: 'move', headSha: HEAD });
    expect(note.source).toBe('export');
    expect(note.note).toContain('From the runner');
    expect(note.transcriptJson).toContain('From the runner');
    expect(t.asked).toEqual(['export']);
  });

  it('3. has a model reconstruct a summary from damaged captures when the runner cannot be read', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, '{"entries":[{"role":"user","text":"Please add East');
    const failing = t.sources({
      exportTranscript: async () => {
        t.asked.push('export');
        throw new Error('fetch failed');
      },
    });
    const note = await resolveHandoffNote(failing, t.session, { reason: 'canary_down', headSha: HEAD });
    expect(note.source).toBe('salvage');
    expect(note.note).toContain('The person asked for new Easter times.');
    expect(note.note).toMatch(/reconstructed from what could still be read and may be incomplete/);
    expect(note.note).toMatch(/could not be reached/);
    expect(note.transcriptJson).toBeNull();
    // What a person is shown of it: the reconstructed summary, not the opening lines
    expect(handoffSummaryOf(note.note)).toMatch(/^Reconstructed summary of the earlier conversation:\nThe person asked for new Easter times\.$/);
    expect(t.asked[0]).toBe('export');
    expect(t.asked[1]).toMatch(/^salvage:\d+$/);
    expect(t.asked).toHaveLength(2);
  });

  it('3b. does not ask the runner at all when the improved host is down', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, 'broken');
    const note = await resolveHandoffNote(t.sources({ exportTranscript: null }), t.session, { reason: 'canary_down', headSha: HEAD });
    expect(note.source).toBe('salvage');
    expect(t.asked).toEqual(['salvage:6']);
  });

  it('4. falls back to git when nothing of the conversation is left', async () => {
    const t = setup();
    const note = await resolveHandoffNote(t.sources({ exportTranscript: null }), t.session, { reason: 'canary_down', headSha: HEAD });
    expect(note.source).toBe('git');
    expect(note.note).toContain('- Added Easter times');
    expect(note.note).toContain('src/pages/easter.md');
    expect(note.note).toMatch(/No part of the earlier conversation could be read/);
    expect(note.transcriptJson).toBeNull();
    // No fragments: the model is not asked
    expect(t.asked).toEqual(['git']);
    const summary = handoffSummaryOf(note.note);
    expect(summary).toMatch(/^Saved steps, newest first:/);
    expect(summary).toContain('- Added Easter times');
    expect(summary).not.toMatch(/HANDOFF NOTE|commit /);
    expect(handoffSummaryOf('HANDOFF NOTE: nothing else')).toBe('');
  });

  it('4b. falls back to git when the model has nothing to say, may not be asked, or fails', async () => {
    for (const salvage of [async () => null, async () => '   ', async () => Promise.reject(new Error('rate limited')), null]) {
      const t = setup();
      t.db.saveTranscriptCapture(t.session.id, 'broken');
      const note = await resolveHandoffNote(t.sources({ exportTranscript: null, salvage }), t.session, { reason: 'move', headSha: HEAD });
      expect(note.source).toBe('git');
      expect(note.note).toContain('- Added Easter times');
    }
  });

  it('never throws: with every source failing the note still says what happened', async () => {
    const t = setup();
    const note = await resolveHandoffNote(
      {
        db: t.db,
        exportTranscript: async () => Promise.reject(new Error('down')),
        salvage: null,
        describeBranch: async () => Promise.reject(new Error('no mirror')),
      },
      t.session,
      { reason: 'canary_down', headSha: null },
    );
    expect(note.source).toBe('git');
    expect(note.note).toMatch(/^HANDOFF NOTE: /);
    expect(note.note).toMatch(/Nothing had been saved yet/);
  });

  it('an empty conversation in the capture is passed over for the runner, whose empty one is accepted', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, JSON.stringify({ entries: [] }));
    const note = await resolveHandoffNote(
      t.sources({ exportTranscript: async () => JSON.stringify({ entries: [] }) }),
      t.session,
      { reason: 'drill', headSha: HEAD },
    );
    expect(note.source).toBe('export');
    expect(note.note).toMatch(/Nothing had been said in the earlier thread yet/);
  });

  it('hands the model only the newest part of oversized fragments', async () => {
    const t = setup();
    t.db.saveTranscriptCapture(t.session.id, `{"broken":"${'x'.repeat(SALVAGE_FRAGMENT_CHARS * 2)}`);
    await resolveHandoffNote(t.sources({ exportTranscript: null }), t.session, { reason: 'move', headSha: HEAD });
    expect(t.asked[0]).toBe(`salvage:${SALVAGE_FRAGMENT_CHARS}`);
  });

  it('tells usable transcripts from damaged ones', () => {
    expect(checkTranscript(transcript('x'))).toEqual({ usable: true, said: true });
    expect(checkTranscript('{"entries":[]}')).toEqual({ usable: true, said: false });
    expect(checkTranscript('{"entries":')).toEqual({ usable: false });
    expect(checkTranscript('{"other":1}')).toEqual({ usable: false });
    expect(checkTranscript('null')).toEqual({ usable: false });
  });
});

describe('the salvage model call', () => {
  function salvager(opts: { key?: string; capped?: boolean; fetch?: FetchFn } = {}) {
    const spends: Array<{ userId: string; usd: number; meta: unknown }> = [];
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch: FetchFn =
      opts.fetch ??
      (async (url, init) => {
        requests.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return Response.json({
          content: [{ type: 'text', text: ' The person wanted Easter times. ' }],
          usage: { input_tokens: 1000, output_tokens: 100 },
        });
      });
    const run = createHandoffSalvager(
      {
        config: { anthropicApiKey: opts.key ?? 'key', opencodeApiKey: '', anthropicBaseUrl: 'http://anthropic.test' } as HalleyConfig,
        db: {
          getSpendStatus: () => ({ spentTodayUsd: 0, dailyCapUsd: 10, extraGrantedUsd: 0, capped: Boolean(opts.capped) }),
          recordSpend: ((userId: string, usd: number, _in: number, _out: number, _day: unknown, meta: unknown) => {
            spends.push({ userId, usd, meta });
          }) as never,
        },
        modelCatalog: { getModelRates: () => ({ input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 }) } as unknown as ModelCatalogService,
        modelConfigStore: {
          getActive: () => ({ escalationModelId: 'opus-latest', modelProvider: 'anthropic' }),
        } as unknown as RuntimeModelConfigStore,
        resolveAnthropicModel: async () => 'claude-opus-test',
        fetch,
        clock: new FakeClock(),
      },
      { id: 's1', owner_user_id: 'u1' },
    );
    return { run, spends, requests };
  }

  it('asks the escalation model once and records the cost against the owner as a handoff', async () => {
    const t = salvager();
    expect(await t.run('fragment text')).toBe('The person wanted Easter times.');
    expect(t.requests).toHaveLength(1);
    expect(t.requests[0]!.url).toBe('http://anthropic.test/v1/messages');
    expect(t.requests[0]!.body.model).toBe('claude-opus-test');
    expect(Number(t.requests[0]!.body.max_tokens)).toBeLessThanOrEqual(900);
    expect(JSON.stringify(t.requests[0]!.body.messages)).toContain('fragment text');
    expect(t.spends).toHaveLength(1);
    expect(t.spends[0]).toMatchObject({ userId: 'u1', meta: { sessionId: 's1', purpose: 'handoff', model: 'claude-opus-test' } });
    expect(t.spends[0]!.usd).toBeGreaterThan(0);
    expect(t.spends[0]!.usd).toBeLessThan(HANDOFF_SALVAGE_CEILING_USD);
  });

  it('makes no call without a key, at the daily cap, or when the fragments alone exceed the ceiling', async () => {
    const noKey = salvager({ key: '' });
    expect(await noKey.run('x')).toBeNull();
    const capped = salvager({ capped: true });
    expect(await capped.run('x')).toBeNull();
    const huge = salvager();
    expect(await huge.run('x'.repeat(200_000))).toBeNull();
    for (const t of [noKey, capped, huge]) {
      expect(t.requests).toEqual([]);
      expect(t.spends).toEqual([]);
    }
  });

  it('a refused call is an error for the caller to fall back on, with nothing recorded', async () => {
    const t = salvager({ fetch: async () => new Response('overloaded', { status: 529 }) });
    await expect(t.run('x')).rejects.toThrow(/529/);
    expect(t.spends).toEqual([]);
  });
});
