import { describe, expect, it } from 'vitest';
import {
  DRIVE_FOLDER_NOTICE_BODY,
  DRIVE_FOLDER_NOTICE_TITLE,
  extractGoogleUrlsFromText,
  friendlyGoogleKind,
  parseGoogleUrl,
} from './google-url.js';

describe('parseGoogleUrl', () => {
  it('parses Google Docs standard, multi-account, and published URLs', () => {
    const std = parseGoogleUrl(
      'https://docs.google.com/document/d/1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE/edit?usp=sharing',
    );
    expect(std).toMatchObject({
      supported: true,
      kind: 'doc',
      id: '1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE',
      canonicalKey: 'doc:1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE',
      isPublishedUrl: false,
    });

    const multi = parseGoogleUrl(
      'https://docs.google.com/document/u/1/d/1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE/view',
    );
    expect(multi).toMatchObject({
      supported: true,
      kind: 'doc',
      canonicalKey: 'doc:1VMozLPSrsQoYX1cotzysdbYWA7NFHdv8BTGhSyDweCE',
    });

    const pub = parseGoogleUrl(
      'https://docs.google.com/document/d/e/2PACX-1vQ_testPublishId12345/pub?embedded=true',
    );
    expect(pub).toMatchObject({
      supported: true,
      kind: 'doc',
      isPublishedUrl: true,
      canonicalKey: 'doc:e/2PACX-1vQ_testPublishId12345',
    });
  });

  it('parses Google Sheets URLs and preserves gid from query or hash', () => {
    const hashGid = parseGoogleUrl(
      'https://docs.google.com/spreadsheets/d/1lsuomS3ifwFyo0NsKC6M33LbSWk8u-krvo3neEpscc8/edit#gid=123456',
    );
    expect(hashGid).toMatchObject({
      supported: true,
      kind: 'sheet',
      gid: '123456',
      canonicalKey: 'sheet:1lsuomS3ifwFyo0NsKC6M33LbSWk8u-krvo3neEpscc8#123456',
    });

    const queryGid = parseGoogleUrl(
      'https://docs.google.com/spreadsheets/d/1lsuomS3ifwFyo0NsKC6M33LbSWk8u-krvo3neEpscc8/htmlembed?gid=789',
    );
    expect(queryGid).toMatchObject({
      supported: true,
      kind: 'sheet',
      gid: '789',
    });
  });

  it('parses Google Slides URLs', () => {
    const slide = parseGoogleUrl(
      'https://docs.google.com/presentation/d/1WV_3VZs8jV23lh3TngYyUwCzTyA-t5riSBsWdiwSq9s/edit#slide=id.p',
    );
    expect(slide).toMatchObject({
      supported: true,
      kind: 'slide',
      id: '1WV_3VZs8jV23lh3TngYyUwCzTyA-t5riSBsWdiwSq9s',
    });
  });

  it('parses Google Forms responder, editor, and forms.gle shortlinks', () => {
    const responder = parseGoogleUrl(
      'https://docs.google.com/forms/d/e/1FAIpQLSc9r3v6hyqnXEkOAx7TIFUiE6JbmVMm30M3t59qWtbi4dG82A/viewform?usp=sf_link',
    );
    expect(responder).toMatchObject({
      supported: true,
      kind: 'form',
      isPublishedUrl: true,
      isFormEditorUrl: false,
      isShortLink: false,
    });

    const editor = parseGoogleUrl(
      'https://docs.google.com/forms/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit',
    );
    expect(editor).toMatchObject({
      supported: true,
      kind: 'form',
      isFormEditorUrl: true,
    });

    const shortLink = parseGoogleUrl('https://forms.gle/tUFUTv8LvMuYKLqB9');
    expect(shortLink).toMatchObject({
      supported: true,
      kind: 'form',
      isShortLink: true,
      id: 'tUFUTv8LvMuYKLqB9',
    });
  });

  it('parses Google Drive single files and preserves resourcekey', () => {
    const file = parseGoogleUrl(
      'https://drive.google.com/file/d/1vX9enFWXOe46n8V03EWoQazhdkg5QBLu/view?usp=sharing&resourcekey=0-AbCdEf12',
    );
    expect(file).toMatchObject({
      supported: true,
      kind: 'drive_file',
      id: '1vX9enFWXOe46n8V03EWoQazhdkg5QBLu',
      resourceKey: '0-AbCdEf12',
    });

    const openLink = parseGoogleUrl('https://drive.google.com/open?id=1vX9enFWXOe46n8V03EWoQazhdkg5QBLu');
    expect(openLink).toMatchObject({
      supported: true,
      kind: 'drive_file',
      id: '1vX9enFWXOe46n8V03EWoQazhdkg5QBLu',
    });

    const ucLink = parseGoogleUrl(
      'https://drive.usercontent.google.com/download?id=1vX9enFWXOe46n8V03EWoQazhdkg5QBLu&export=download',
    );
    expect(ucLink).toMatchObject({
      supported: true,
      kind: 'drive_file',
      id: '1vX9enFWXOe46n8V03EWoQazhdkg5QBLu',
    });
  });

  it('explicitly rejects Google Drive folders', () => {
    const folder = parseGoogleUrl(
      'https://drive.google.com/drive/folders/1OWMBYUc4jfj2ZtECoo0Jb3zj3Q7j3mL-?usp=sharing',
    );
    expect(folder).toMatchObject({
      supported: false,
      reason: 'drive_folder',
    });

    const multiUserFolder = parseGoogleUrl(
      'https://drive.google.com/drive/u/0/folders/146-Julj75gi5NERdyC7QB-Vur6PCdSMn',
    );
    expect(multiUserFolder).toMatchObject({
      supported: false,
      reason: 'drive_folder',
    });
  });

  it('words a refused folder as one sentence for the link field, and as a heading and body for the notice', () => {
    const folder = parseGoogleUrl('https://drive.google.com/drive/folders/1OWMBYUc4jfj2ZtECoo0Jb3zj3Q7j3mL-');
    expect(folder && !folder.supported && folder.message).toBe(
      "Google Drive folders aren't supported — please paste a link to a single file instead.",
    );
    expect(DRIVE_FOLDER_NOTICE_TITLE).toBe("Google Drive folders aren't supported");
    expect(DRIVE_FOLDER_NOTICE_BODY).toBe('Paste a link to a single file instead.');
  });

  it('returns null for non-Google or invalid URLs', () => {
    expect(parseGoogleUrl('https://example.com/document/d/1234567890')).toBeNull();
    expect(parseGoogleUrl('not a url')).toBeNull();
  });
});

describe('extractGoogleUrlsFromText', () => {
  it('detects bare-URL-only paste vs prose paste and deduplicates', () => {
    const bare = extractGoogleUrlsFromText('  https://forms.gle/tUFUTv8LvMuYKLqB9  ');
    expect(bare.isOnlyGoogleUrls).toBe(true);
    expect(bare.supported).toHaveLength(1);
    expect(bare.rejectedFolders).toHaveLength(0);

    const prose = extractGoogleUrlsFromText(
      'Add https://forms.gle/tUFUTv8LvMuYKLqB9 and https://forms.gle/tUFUTv8LvMuYKLqB9. Also https://drive.google.com/drive/folders/1OWMBYUc4jfj2ZtECoo0Jb3zj3Q7j3mL-',
    );
    expect(prose.isOnlyGoogleUrls).toBe(false);
    expect(prose.supported).toHaveLength(1);
    expect(prose.rejectedFolders).toHaveLength(1);
  });

  it('formats friendly labels', () => {
    expect(friendlyGoogleKind('doc')).toBe('Google Doc');
    expect(friendlyGoogleKind('drive_file')).toBe('Drive File');
  });
});
