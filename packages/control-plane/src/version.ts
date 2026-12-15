/**
 * Halley's one version number, stamped into each image at build time (`HALLEY_VERSION` build
 * arg): `vX.Y.Z` for a tagged release, `edge-<short sha>` for a build of `main`, and `dev` when it
 * is unset (a local or from-source build). See docs/releasing.md.
 */
export function halleyVersion(env: NodeJS.ProcessEnv = process.env): string {
  return (env.HALLEY_VERSION || '').trim() || 'dev';
}
