import { describe, expect, it } from 'vitest';
import { adminUrl, appRouteTemplate, canOpenPublishFromLink, dashboardUrl, editorUrl, parseAppRoute, samePreviewPage, signInReturnTo, wantsPublish } from './app-route.js';

describe('app routes', () => {
  it('round-trips every screen through its URL', () => {
    expect(parseAppRoute(dashboardUrl())).toMatchObject({ screen: 'dashboard', tab: 'drafts' });
    expect(parseAppRoute(dashboardUrl('history'))).toMatchObject({ screen: 'dashboard', tab: 'history' });
    expect(parseAppRoute(adminUrl())).toMatchObject({ screen: 'admin' });
    expect(adminUrl('overview')).toBe(adminUrl());
    expect(parseAppRoute(adminUrl())).toMatchObject({ adminSection: 'overview' });
    expect(parseAppRoute(adminUrl('people'))).toMatchObject({ screen: 'admin', adminSection: 'people' });
    expect(parseAppRoute('/?view=admin&tab=email')).toMatchObject({ screen: 'admin', adminSection: 'email' });
    expect(parseAppRoute('/?view=admin&section=nonsense')).toMatchObject({ screen: 'admin', adminSection: 'overview' });
    expect(parseAppRoute(editorUrl('s1'))).toMatchObject({ screen: 'editor', sessionId: 's1', page: '/' });
    expect(parseAppRoute(editorUrl('s1', '/events/2026'))).toMatchObject({ sessionId: 's1', page: '/events/2026' });
  });

  it('keeps the old address of the site check working: it is the Site & server tab of admin', () => {
    const old = parseAppRoute('/?view=optimize');
    expect(old).toMatchObject({ screen: 'admin', adminSection: 'site' });
    expect(old).toEqual(parseAppRoute(adminUrl('site')));
    expect(old).not.toHaveProperty('focusOptimize');
  });

  it("opens admin's email tab from the links in the digest and the certificate reminder", () => {
    // As packages/control-plane/src/email/service.ts writes them
    expect(parseAppRoute('https://h.test/?view=admin&section=email')).toMatchObject({ screen: 'admin', adminSection: 'email', emailPart: null });
    expect(parseAppRoute('https://h.test/?view=admin&section=email&part=renew')).toMatchObject({ screen: 'admin', adminSection: 'email', emailPart: 'renew' });
    for (const part of ['mail', 'settings', 'connection', 'setup', 'renew'] as const) {
      const url = adminUrl('email', part);
      expect(parseAppRoute(url)).toMatchObject({ adminSection: 'email', emailPart: part });
      expect(appRouteTemplate(parseAppRoute(url))).toBe(url);
    }
    expect(parseAppRoute('/?view=admin&section=email&part=nope').emailPart).toBeNull();
  });

  it("opens the publish window from the button in Halley's emails, only for whoever can publish an unpublished draft", () => {
    const href = 'https://h.test/?session=s1&publish=1';
    expect(wantsPublish(href)).toBe(true);
    expect(wantsPublish(signInReturnTo(href))).toBe(true); // survives signing in
    expect(wantsPublish(editorUrl('s1'))).toBe(false);
    expect(canOpenPublishFromLink({ status: 'sleeping', canPublish: true })).toBe(true);
    expect(canOpenPublishFromLink({ status: 'running', canPublish: false })).toBe(false);
    expect(canOpenPublishFromLink({ status: 'published', canPublish: true })).toBe(false);
    expect(canOpenPublishFromLink({ status: 'merged', canPublish: true })).toBe(false);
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
    expect(t('/?view=optimize')).toBe('/?view=admin&section=site');
  });
});
