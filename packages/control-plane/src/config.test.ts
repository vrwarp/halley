import { describe, expect, it } from 'vitest';
import { deriveGitHubPagesUrl, envBoolean, loadConfig, loadImprovementsConfig, resolveLiveSiteUrl } from './config.js';

describe('deriveGitHubPagesUrl', () => {
  it('derives https://<owner>.github.io/<repo> for project repositories', () => {
    expect(deriveGitHubPagesUrl('vrwarp/thecrossing.website')).toBe(
      'https://vrwarp.github.io/thecrossing.website',
    );
  });

  it('lowercases the owner hostname while preserving repository path case', () => {
    expect(deriveGitHubPagesUrl('MyOrg/MySite')).toBe('https://myorg.github.io/MySite');
  });

  it('omits the repo subpath for user/org root repositories (<owner>.github.io)', () => {
    expect(deriveGitHubPagesUrl('vrwarp/vrwarp.github.io')).toBe('https://vrwarp.github.io');
    expect(deriveGitHubPagesUrl('MyOrg/myorg.github.io')).toBe('https://myorg.github.io');
  });

  it('returns null for invalid repo strings', () => {
    expect(deriveGitHubPagesUrl('')).toBeNull();
    expect(deriveGitHubPagesUrl('only-one-part')).toBeNull();
    expect(deriveGitHubPagesUrl('a/b/c')).toBeNull();
  });
});

describe('resolveLiveSiteUrl', () => {
  it('derives the GitHub Pages URL from HALLEY_REPO by default (ignoring stale astro.config site)', () => {
    expect(
      resolveLiveSiteUrl(
        { repo: 'other-user/thecrossing.website', liveSiteUrl: '' },
        'https://vrwarp.github.io/thecrossing.website',
      ),
    ).toBe('https://other-user.github.io/thecrossing.website');
  });

  it('allows HALLEY_LIVE_SITE_URL to override the derived URL', () => {
    expect(
      resolveLiveSiteUrl(
        { repo: 'vrwarp/thecrossing.website', liveSiteUrl: 'https://thecrossing.church/' },
        'https://vrwarp.github.io/thecrossing.website',
      ),
    ).toBe('https://thecrossing.church');
  });

  it('returns null when HALLEY_LIVE_SITE_URL is "none" or "off"', () => {
    expect(
      resolveLiveSiteUrl(
        { repo: 'vrwarp/thecrossing.website', liveSiteUrl: 'none' },
        'https://vrwarp.github.io/thecrossing.website',
      ),
    ).toBeNull();
    expect(
      resolveLiveSiteUrl(
        { repo: 'vrwarp/thecrossing.website', liveSiteUrl: 'OFF' },
        'https://vrwarp.github.io/thecrossing.website',
      ),
    ).toBeNull();
  });

  it('falls back to detectedSiteUrl if HALLEY_REPO is not owner/repo', () => {
    expect(
      resolveLiveSiteUrl({ repo: '', liveSiteUrl: '' }, 'https://example.org/site/'),
    ).toBe('https://example.org/site');
  });
});

describe('self-improvement configuration', () => {
  const load = (env: NodeJS.ProcessEnv = {}) =>
    loadImprovementsConfig(env, { dataDir: '/data', fallbackProvider: 'anthropic' });

  it('is off by default, with the documented defaults', () => {
    expect(load()).toEqual({
      improvementsLevel: 'off',
      codeRepo: 'vrwarp/halley',
      codeBaseBranch: 'main',
      codeUpstreamRepo: '',
      devLocalCodeRepo: '',
      deployedCommit: '',
      canaryWorkspaceHostUrl: '',
      developerUrl: '',
      buildsDir: '/data/builds',
      developerModel: 'opencode-go/glm-5.3',
      developerTriageModel: '',
      developerReviewModel: '',
      developerDailyCapUsd: 5,
      developerRunE2e: false,
    });
  });

  it('loadConfig carries the level (off unless HALLEY_IMPROVEMENTS is set)', () => {
    const prev = process.env.HALLEY_IMPROVEMENTS;
    try {
      delete process.env.HALLEY_IMPROVEMENTS;
      expect(loadConfig().improvementsLevel).toBe('off');
      process.env.HALLEY_IMPROVEMENTS = 'full';
      expect(loadConfig().improvementsLevel).toBe('full');
    } finally {
      if (prev === undefined) delete process.env.HALLEY_IMPROVEMENTS;
      else process.env.HALLEY_IMPROVEMENTS = prev;
    }
  });

  it('parses every variable', () => {
    expect(
      load({
        HALLEY_IMPROVEMENTS: ' Reports ',
        HALLEY_CODE_REPO: 'church/halley-fork',
        HALLEY_CODE_BASE_BRANCH: 'trunk',
        HALLEY_CODE_UPSTREAM_REPO: 'vrwarp/halley',
        HALLEY_DEV_LOCAL_CODE_REPO: '/tmp/code',
        HALLEY_DEPLOYED_COMMIT: 'abc123',
        HALLEY_BUILD_SHA: 'ignored-when-deployed-commit-is-set',
        HALLEY_CANARY_WORKSPACE_HOST_URL: 'http://canary:4000/',
        HALLEY_DEVELOPER_URL: 'http://developer:4100',
        HALLEY_BUILDS_DIR: '/builds',
        HALLEY_DEVELOPER_MODEL: 'anthropic/claude-haiku-5-5',
        HALLEY_DEVELOPER_TRIAGE_MODEL: 'claude-haiku-5-5',
        HALLEY_DEVELOPER_REVIEW_MODEL: 'claude-opus-5-5',
        HALLEY_DEVELOPER_DAILY_CAP_USD: '12.5',
        HALLEY_DEVELOPER_RUN_E2E: 'true',
      }),
    ).toEqual({
      improvementsLevel: 'reports',
      codeRepo: 'church/halley-fork',
      codeBaseBranch: 'trunk',
      codeUpstreamRepo: 'vrwarp/halley',
      devLocalCodeRepo: '/tmp/code',
      deployedCommit: 'abc123',
      canaryWorkspaceHostUrl: 'http://canary:4000',
      developerUrl: 'http://developer:4100',
      buildsDir: '/builds',
      developerModel: 'anthropic/claude-haiku-5-5',
      developerTriageModel: 'claude-haiku-5-5',
      developerReviewModel: 'claude-opus-5-5',
      developerDailyCapUsd: 12.5,
      developerRunE2e: true,
    });
  });

  it('defaults the deployed commit to the build SHA', () => {
    expect(load({ HALLEY_BUILD_SHA: 'deadbeef' }).deployedCommit).toBe('deadbeef');
  });

  it('fails loudly on values it does not understand', () => {
    expect(() => load({ HALLEY_IMPROVEMENTS: 'on' })).toThrow(/HALLEY_IMPROVEMENTS.*off, reports, or full/);
    expect(() => load({ HALLEY_CODE_REPO: 'not-a-slug' })).toThrow(/HALLEY_CODE_REPO.*owner\/name/);
    expect(() => load({ HALLEY_CODE_UPSTREAM_REPO: 'a/b/c' })).toThrow(/HALLEY_CODE_UPSTREAM_REPO/);
    expect(() => load({ HALLEY_CANARY_WORKSPACE_HOST_URL: 'canary:4000' })).toThrow(/HALLEY_CANARY_WORKSPACE_HOST_URL/);
    expect(() => load({ HALLEY_DEVELOPER_URL: 'ftp://developer' })).toThrow(/HALLEY_DEVELOPER_URL/);
    expect(() => load({ HALLEY_DEVELOPER_DAILY_CAP_USD: '-1' })).toThrow(/HALLEY_DEVELOPER_DAILY_CAP_USD/);
    expect(() => load({ HALLEY_DEVELOPER_RUN_E2E: 'maybe' })).toThrow(/HALLEY_DEVELOPER_RUN_E2E/);
    expect(() => load({ HALLEY_DEVELOPER_MODEL: 'nosuchprovider/model' })).toThrow(/HALLEY_DEVELOPER_MODEL/);
  });

  it('envBoolean accepts the usual spellings', () => {
    expect(envBoolean('X', false, { X: 'YES' })).toBe(true);
    expect(envBoolean('X', true, { X: 'off' })).toBe(false);
    expect(envBoolean('X', true, {})).toBe(true);
    expect(envBoolean('X', false, { X: '  ' })).toBe(false);
  });
});
