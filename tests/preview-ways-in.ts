/**
 * J28's table: every way into the preview proxy (docs/support-plan.md, "The same-origin preview").
 *
 * A route whose handler reaches the proxy is marked in the control plane
 * (`markPreviewProxyEntry`); `packages/control-plane/test/preview-ways-in.test.ts` walks the app's
 * routes and fails when a marked route has no row here, or a row no route. J28
 * (`tests/preview-sandbox.e2e.test.ts`) sends each row's probes to a real stack and checks what
 * comes back.
 *
 * `<seg>` is the draft's `<draft>~<key>`, `<draft>` the draft id alone, `<id>` the draft id in an
 * API address, `<site>` the fixture site's own base (`/test-site`).
 */
export interface PreviewProbe {
  /** What this probe shows. */
  name: string;
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  /** Send the signed-in person's cookie too (it must make no difference to a preview read). */
  withCookie?: boolean;
  expect: {
    status: number;
    /** The response carries `Content-Security-Policy: sandbox …`. */
    sandboxed: boolean;
    /** `Location`, for a redirect. */
    location?: string;
    /** The body contains the draft's content (the fixture page's heading). */
    draftContent: boolean;
  };
}

export interface PreviewWayIn {
  /** `METHOD path` as the control plane registers it (`ALL /*` for middleware on every path). */
  route: string;
  /** What reaches the proxy this way, in a few words. */
  what: string;
  /** Who can send it: the preview itself (sandboxed), or only the app. */
  from: 'preview' | 'app';
  probes: PreviewProbe[];
}

export const PREVIEW_WAYS_IN: PreviewWayIn[] = [
  {
    route: 'ALL /p/:sessionId/*',
    what: 'preview pages, assets and the editor reads, by the key in the address',
    from: 'preview',
    probes: [
      {
        name: 'keyed page',
        method: 'GET',
        path: '/p/<seg><site>/j28',
        headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'iframe' },
        expect: { status: 200, sandboxed: true, draftContent: true },
      },
      {
        name: 'keyed health read',
        method: 'GET',
        path: '/p/<seg>/__editor/health',
        headers: { Accept: 'application/json' },
        expect: { status: 200, sandboxed: true, draftContent: false },
      },
      {
        name: 'keyless address (cookie sent)',
        method: 'GET',
        path: '/p/<draft><site>/j28',
        headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'document' },
        withCookie: true,
        expect: { status: 404, sandboxed: true, draftContent: false },
      },
      {
        name: 'wrong key',
        method: 'GET',
        path: '/p/<draft>~AAAAAAAAAAAAAAAAAAAAAA<site>/j28',
        headers: { Accept: 'text/html' },
        expect: { status: 404, sandboxed: true, draftContent: false },
      },
      {
        name: 'a write straight from the preview',
        method: 'POST',
        path: '/p/<seg>/__editor/patch',
        headers: { 'Content-Type': 'application/json' },
        withCookie: true,
        expect: { status: 405, sandboxed: true, draftContent: false },
      },
    ],
  },
  {
    route: 'ALL /p/:sessionId',
    what: 'the preview root without a trailing slash',
    from: 'preview',
    probes: [
      {
        name: 'keyless root',
        method: 'GET',
        path: '/p/<draft>',
        headers: { Accept: 'text/html' },
        withCookie: true,
        expect: { status: 404, sandboxed: true, draftContent: false },
      },
    ],
  },
  {
    route: 'ALL /*',
    what: 'a root-relative request whose Referer is a keyed preview address (what the rewrite missed)',
    from: 'preview',
    probes: [
      {
        name: 'image by keyed Referer',
        method: 'GET',
        path: '/images/welcome.svg',
        headers: { Referer: '<origin>/p/<seg><site>/j28' },
        expect: { status: 200, sandboxed: true, draftContent: false },
      },
      {
        name: 'page by keyed Referer is redirected to its keyed address',
        method: 'GET',
        path: '/j28',
        headers: { Referer: '<origin>/p/<seg><site>/j28', 'Sec-Fetch-Dest': 'document', Accept: 'text/html' },
        withCookie: true,
        expect: { status: 302, sandboxed: true, location: '/p/<seg><site>/j28', draftContent: false },
      },
      {
        name: 'page by keyed Referer, no Sec-Fetch-Dest',
        method: 'GET',
        path: '/j28',
        headers: { Referer: '<origin>/p/<seg><site>/j28', Accept: 'text/html' },
        expect: { status: 302, sandboxed: true, location: '/p/<seg><site>/j28', draftContent: false },
      },
      {
        name: 'keyless Referer is not routed to the draft',
        method: 'GET',
        path: '/j28',
        headers: { Referer: '<origin>/p/<draft><site>/j28', Accept: 'text/html' },
        withCookie: true,
        expect: { status: 200, sandboxed: false, draftContent: false },
      },
    ],
  },
  {
    route: 'POST /api/sessions/:id/editor/:action',
    what: "the app's inline-edit writes, with the session cookie (never sent by the preview)",
    from: 'app',
    probes: [
      {
        name: 'from a sandboxed page',
        method: 'POST',
        path: '/api/sessions/<id>/editor/patch',
        headers: { 'Content-Type': 'text/plain', Origin: 'null' },
        withCookie: true,
        expect: { status: 403, sandboxed: false, draftContent: false },
      },
      {
        name: 'from another site',
        method: 'POST',
        path: '/api/sessions/<id>/editor/patch',
        headers: { 'Content-Type': 'text/plain', Origin: 'https://elsewhere.example' },
        withCookie: true,
        expect: { status: 403, sandboxed: false, draftContent: false },
      },
      {
        name: 'without the cookie',
        method: 'POST',
        path: '/api/sessions/<id>/editor/patch',
        headers: { 'Content-Type': 'application/json' },
        expect: { status: 401, sandboxed: false, draftContent: false },
      },
    ],
  },
];

/**
 * Ways in that are not HTTP routes. WebSocket upgrades are handled before routing
 * (`ws-bridge.ts`): every upgrade under `/p/` is refused, so none reaches the proxy.
 */
export const PREVIEW_UPGRADES_REFUSED = ['/p/<seg>/', '/p/<seg>/@vite/client', '/p/<seg>/vite-hmr'];
