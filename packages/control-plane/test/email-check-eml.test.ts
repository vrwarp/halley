import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkMessages } from '../src/email/check-eml.js';
import { eml, externalPass, internal, TENANT } from './helpers/email-fixture.js';

const opts = { tenantId: TENANT, internalDomains: ['church.org'], mailbox: 'halley@church.org', users: ['office@church.org'] };

describe('email:check (Phase 0 helper for real saved mail)', () => {
  it('reports verdicts, threading links, and attachments', async () => {
    const heic = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'real-photo.heic'));
    const rows = await checkMessages(
      [
        { name: '1-new.eml', raw: Buffer.from(eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<a@church.org>', ...internal }, 'Add the picnic')) },
        { name: '2-reply.eml', raw: Buffer.from(eml({ From: 'jen@gmail.com', To: 'halley@church.org', Subject: 'Re: Picnic', 'Message-ID': '<b@gmail.com>', 'In-Reply-To': '<a@church.org>', ...externalPass('gmail.com') }, 'Bring chairs\n\nOn Mon, Linda wrote:\n> Add the picnic', [{ name: 'IMG_1.HEIC', type: 'image/heic', data: heic }])) },
        { name: '3-lost.eml', raw: Buffer.from(eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'RE: Picnic', 'Message-ID': '<c@church.org>' }, 'hmm')) },
      ],
      opts,
    );
    expect(rows.map((r) => [r.verdict, r.threading])).toEqual([
      ['verified editor office@church.org', 'new'],
      ['authenticated outsider', 'linked'],
      ['SPOOF? claims office@church.org but failed verification', 'unlinked-reply'],
    ]);
    expect(rows[1]!.threadsTo).toBe('1-new.eml');
    expect(rows[1]!.request).toBe('Bring chairs');
    expect(rows[1]!.attachments[0]).toMatch(/^IMG_1\.jpg \(image\/jpeg/);
  }, 30_000);
});
