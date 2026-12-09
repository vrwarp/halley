import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appBaseOfSide,
  createAppUrls,
  normalizeAppBase,
  otherSideEditorUrl,
  parseAppRoute,
  sideOfAppBase,
  signInReturnTo,
} from './app-route.js';

describe('app routes under a base address', () => {
  const next = createAppUrls('/next/');

  it('puts every screen under the base address', () => {
    expect(next.dashboardUrl()).toBe('/next/');
    expect(next.dashboardUrl('history')).toBe('/next/?tab=history');
    expect(next.dashboardUrl('chats')).toBe('/next/?tab=chats');
    expect(next.adminUrl()).toBe('/next/?view=admin');
    expect(next.adminUrl(true)).toBe('/next/?view=optimize');
    expect(next.editorUrl('s1')).toBe('/next/?session=s1');
    expect(next.editorUrl('s1', '/about')).toBe('/next/?session=s1&page=/about');
  });

  it('round-trips every screen through its address', () => {
    expect(parseAppRoute(next.dashboardUrl('history'))).toMatchObject({ screen: 'dashboard', tab: 'history' });
    expect(parseAppRoute(next.adminUrl(true))).toMatchObject({ screen: 'admin', focusOptimize: true });
    expect(parseAppRoute(next.editorUrl('s1', '/events/2026'))).toMatchObject({
      screen: 'editor',
      sessionId: 's1',
      page: '/events/2026',
    });
  });

  it('keeps the root addresses unchanged for the root base', () => {
    const root = createAppUrls('/');
    expect(root.dashboardUrl()).toBe('/');
    expect(root.adminUrl()).toBe('/?view=admin');
    expect(root.editorUrl('s1', '/a b?c')).toBe('/?session=s1&page=/a%20b%3Fc');
  });

  it('normalizes base addresses', () => {
    expect(normalizeAppBase(undefined)).toBe('/');
    expect(normalizeAppBase('')).toBe('/');
    expect(normalizeAppBase('/')).toBe('/');
    expect(normalizeAppBase('next')).toBe('/next/');
    expect(normalizeAppBase('/next')).toBe('/next/');
    expect(normalizeAppBase('/next/')).toBe('/next/');
  });

  it('knows which side each base address shows', () => {
    expect(sideOfAppBase('/')).toBe('normal');
    expect(sideOfAppBase('/next/')).toBe('improved');
    expect(sideOfAppBase('/next')).toBe('improved');
    expect(appBaseOfSide('improved')).toBe('/next/');
    expect(appBaseOfSide('normal')).toBe('/');
  });

  it('sends a draft of the other side to that side with a full address', () => {
    // In the normal bundle
    expect(otherSideEditorUrl('s1', 'improved', '/')).toBe('/next/?session=s1');
    expect(otherSideEditorUrl('s1', 'normal', '/')).toBeNull();
    expect(otherSideEditorUrl('s1', undefined, '/')).toBeNull();
    // In the improved bundle
    expect(otherSideEditorUrl('s1', 'normal', '/next/')).toBe('/?session=s1');
    expect(otherSideEditorUrl('s1', undefined, '/next/')).toBe('/?session=s1');
    expect(otherSideEditorUrl('s1', 'improved', '/next/')).toBeNull();
  });

  it('comes back to the base address after signing in', () => {
    expect(signInReturnTo('https://h.test/next/?session=s1&page=/about&authError=x')).toBe(
      '/next/?session=s1&page=/about',
    );
  });
});

describe('a bundle built for a base address', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('builds its own links from the base address it was built for', async () => {
    vi.stubEnv('BASE_URL', '/next/');
    vi.resetModules();
    const built = await import('./app-route.js');
    expect(built.APP_BASE).toBe('/next/');
    expect(built.dashboardUrl()).toBe('/next/');
    expect(built.dashboardUrl('history')).toBe('/next/?tab=history');
    expect(built.adminUrl()).toBe('/next/?view=admin');
    expect(built.editorUrl('s1', '/about')).toBe('/next/?session=s1&page=/about');
    expect(built.otherSideEditorUrl('s2', 'normal')).toBe('/?session=s2');
    expect(built.otherSideEditorUrl('s2', 'improved')).toBeNull();
  });
});
