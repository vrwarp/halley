/**
 * Unit tests never touch the network. Code that calls `fetch` without the test providing an
 * answer (for example the check whether reporting is on) gets a plain network failure instead of
 * a real request from happy-dom. Tests that need answers replace `fetch` themselves.
 */
globalThis.fetch = (async () => {
  throw new TypeError('fetch is not available in unit tests');
}) as typeof fetch;
