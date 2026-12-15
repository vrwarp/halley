import { describe, expect, it } from 'vitest';
import { adminUrl, dashboardUrl, editorUrl, parseAppRoute, samePreviewPage, signInReturnTo } from './app-route.js';

describe('app routes', () => {
  it('round-trips every screen through its URL', () => {
    expect(parseAppRoute(dashboardUrl())).toMatchObject({ screen: 'dashboard', tab: 'drafts' });
    expect(parseAppRoute(dashboardUrl('history'))).toMatchObject({ screen: 'dashboard', tab: 'history' });
    expect(parseAppRoute(adminUrl())).toMatchObject({ screen: 'admin', focusOptimize: false });
    expect(parseAppRoute(adminUrl(true))).toMatchObject({ screen: 'admin', focusOptimize: true });
    expect(parseAppRoute(editorUrl('s1'))).toMatchObject({ screen: 'editor', sessionId: 's1', page: '/' });
    expect(parseAppRoute(editorUrl('s1', '/events/2026'))).toMatchObject({ sessionId: 's1', page: '/events/2026' });
  });

  it('keeps page paths readable and encodes the rest', () => {
    expect(editorUrl('s1', '/about')).toBe('/?session=s1&page=/about');
    expect(editorUrl('s1', '/a b?c')).toBe('/?session=s1&page=/a%20b%3Fc');
    expect(parseAppRoute('/?session=s1&page=about').page).toBe('/about');
  });

  it('treats trailing slashes as the same preview page', () => {
    expect(samePreviewPage('/about/', '/about')).toBe(true);
    expect(samePreviewPage('/', '/')).toBe(true);
    expect(samePreviewPage('/about', '/contact')).toBe(false);
  });

  it('drops one-shot sign-in notices from the return-to path', () => {
    expect(signInReturnTo('https://h.test/?session=s1&page=/about&authError=x&email=a%40b')).toBe(
      '/?session=s1&page=/about',
    );
    expect(signInReturnTo('https://h.test/')).toBe('/');
  });
});

describe('route templates for the flight recorder', () => {
  it('names the screen without ids or page paths', async () => {
    const { appRouteTemplate } = await import('./app-route.js');
    const t = (href: string) => appRouteTemplate(parseAppRoute(href));
    expect(t('/')).toBe('/');
    expect(t('/?tab=history')).toBe('/?tab=history');
    expect(t('/?session=abc-123')).toBe('/?session=:x');
    expect(t('/?session=abc-123&page=/staff/ruth-smith')).toBe('/?session=:x&page=:x');
    expect(t('/?view=help&case=42')).toBe('/?view=help&case=:x');
    expect(t('/?view=help-admin')).toBe('/?view=help-admin');
    expect(t('/?view=reports&report=42')).toBe('/');
    expect(t('/?view=optimize')).toBe('/?view=optimize');
  });
});
