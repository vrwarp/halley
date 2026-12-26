import { DRIVE_FOLDER_NOTICE_BODY, type GoogleResourceAttachment } from '@halley/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';
import {
  AddGoogleLinkPopover,
  GoogleFolderNotice,
  GoogleResourceChipStrip,
  GoogleResourceInspector,
  intentLabelFor,
  type GoogleChipState,
} from './GoogleResourceChips.js';

const publicForm: GoogleResourceAttachment = {
  canonicalKey: 'form:e/1FAIpQLTest',
  kind: 'form',
  id: '1FAIpQLTest',
  title: 'Fall Retreat Sign-Up',
  originalUrl: 'https://forms.gle/abc1234',
  viewUrl: 'https://docs.google.com/forms/d/e/1FAIpQLTest/viewform',
  embedUrl: 'https://docs.google.com/forms/d/e/1FAIpQLTest/viewform?embedded=true',
  embedHtml: '<iframe src="https://docs.google.com/forms/d/e/1FAIpQLTest/viewform?embedded=true" title="Fall Retreat Sign-Up" width="100%" height="680" loading="lazy" style="border:0;"></iframe>',
  visibility: 'public',
  instructions: 'Anyone can submit this form without signing in.',
  fixSteps: [],
  warnings: [],
  intent: 'embed',
  availableIntents: ['embed', 'link'],
  downloadStatus: 'not_applicable',
};

const privateDoc: GoogleResourceAttachment = {
  canonicalKey: 'doc:1PrivDoc12345',
  kind: 'doc',
  id: '1PrivDoc12345',
  title: 'Private Google Doc',
  originalUrl: 'https://docs.google.com/document/d/1PrivDoc12345/edit',
  viewUrl: 'https://docs.google.com/document/d/1PrivDoc12345/view',
  visibility: 'private',
  instructions: 'Website visitors cannot view this yet.',
  fixSteps: [
    'Open the doc in Google and click Share.',
    'Under General access, choose Anyone with the link (Viewer).',
    'Come back here and click Re-check access.',
  ],
  warnings: [],
  intent: 'link',
  availableIntents: ['link'],
  downloadStatus: 'skipped_private',
};

describe('GoogleResourceChips', () => {
  it('renders desktop chip strip with checking, public, and private chips', () => {
    const chips: GoogleChipState[] = [
      { status: 'checking', canonicalKey: 'drive_file:1Check', kind: 'drive_file', originalUrl: 'https://drive.google.com/file/d/1Check/view' },
      { status: 'ready', canonicalKey: publicForm.canonicalKey, resource: publicForm },
      { status: 'ready', canonicalKey: privateDoc.canonicalKey, resource: privateDoc },
    ];
    const html = renderToStaticMarkup(
      <GoogleResourceChipStrip
        chips={chips}
        activeKey={publicForm.canonicalKey}
        onSelect={() => {}}
        onRemove={() => {}}
        onClearAll={() => {}}
        variant="desktop"
      />,
    );
    expect(html).toContain('Checking access…');
    expect(html).toContain('Fall Retreat Sign-Up');
    expect(html).toContain('Private Google Doc');
    expect(html).toContain('Fix sharing to use');
    expect(html).toContain('border-stone-900'); // neutral obsidian selection ring
  });

  it('renders public Form inspector with zero-agent embed code and Copy code button', () => {
    const html = renderToStaticMarkup(
      <GoogleResourceInspector
        chip={{ status: 'ready', canonicalKey: publicForm.canonicalKey, resource: publicForm }}
        currentRoute="/events"
        onChangeIntent={() => {}}
        onRecheck={() => {}}
        onClose={() => {}}
        variant="desktop"
      />,
    );
    expect(html).toContain('How should Halley use this?');
    expect(html).toContain('Embed form');
    expect(html).toContain('Link button');
    expect(html).toContain('Embed code');
    expect(html).toContain('Copy code');
    expect(html).toContain('viewform?embedded=true');
  });

  it('renders private Doc inspector with 3-step recovery guide, Re-check, and sign-in link escape hatch', () => {
    const html = renderToStaticMarkup(
      <GoogleResourceInspector
        chip={{ status: 'ready', canonicalKey: privateDoc.canonicalKey, resource: privateDoc }}
        currentRoute="/resources"
        onChangeIntent={() => {}}
        onRecheck={() => {}}
        onClose={() => {}}
        variant="desktop"
      />,
    );
    expect(html).toContain('How to make it visible on your site:');
    expect(html).toContain('Recheck access');
    expect(html).toContain('Open in Google');
    expect(html).toContain('Keep private and add a sign-in link button instead');
  });

  it('phone inspector: a private link has "Open in Google" once, next to the steps; other links keep it in the footer', () => {
    const count = (html: string) => html.split('Open in Google').length - 1;
    const inspector = (resource: GoogleResourceAttachment) =>
      renderToStaticMarkup(
        <GoogleResourceInspector
          chip={{ status: 'ready', canonicalKey: resource.canonicalKey, resource }}
          currentRoute="/resources"
          onChangeIntent={() => {}}
          onRecheck={() => {}}
          onClose={() => {}}
          variant="mobile"
        />,
      );
    const privateHtml = inspector(privateDoc);
    expect(privateHtml).toContain('How to make it visible on your site:');
    expect(count(privateHtml)).toBe(1);
    expect(privateHtml).toContain('Done');
    expect(count(inspector(publicForm))).toBe(1);
    // a private link that came without steps still needs its way to Google
    expect(count(inspector({ ...privateDoc, fixSteps: [] }))).toBe(1);
  });

  it('renders AddGoogleLinkPopover and GoogleFolderNotice', () => {
    const addHtml = renderToStaticMarkup(
      <AddGoogleLinkPopover onSubmitUrl={() => null} onClose={() => {}} />,
    );
    expect(addHtml).toContain('Attach a Google link');
    expect(addHtml).toContain('Supports Google Docs, Sheets, Slides, Forms');

    const folderHtml = renderToStaticMarkup(
      <GoogleFolderNotice message={DRIVE_FOLDER_NOTICE_BODY} onDismiss={() => {}} />,
    );
    // a heading and a body that say different things
    expect(folderHtml).toContain("Google Drive folders aren&#x27;t supported</div>");
    expect(folderHtml).toContain('Paste a link to a single file instead.</div>');
    expect(folderHtml.split('supported').length - 1).toBe(1);
  });

  it('maps type-specific plain-English intent labels', () => {
    expect(intentLabelFor('sheet', 'extract', false)).toBe('Import table');
    expect(intentLabelFor('drive_file', 'extract', true)).toBe('Add to site');
    expect(intentLabelFor('drive_file', 'extract', false)).toBe('Add file to site');
  });
});

describe('parseUserMessageDisplay with Google Resource metadata', () => {
  it('extracts clean Google badges and strips [Google Resource Detail] lines', () => {
    const raw = [
      '[Google Resource 1] kind=sheet title="CE Schedule 2026" visibility=public intent=embed viewUrl="https://docs.google.com/spreadsheets/d/1abc/view"',
      '[Google Resource Detail] embedUrl="https://docs.google.com/spreadsheets/d/1abc/htmlembed"',
      '[Google Resource Detail] embedHtml="<iframe ...></iframe>"',
      '[Current Preview] route=/resources/ce viewport=desktop mode=edit',
      '',
      'Embed this schedule at the top of the CE page.',
    ].join('\n');

    const parsed = parseUserMessageDisplay(raw);
    expect(parsed.badges).toEqual(['Sheet: CE Schedule 2026']);
    expect(parsed.body).toBe('Embed this schedule at the top of the CE page.');
  });
});
