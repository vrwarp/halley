import { describe, expect, it } from 'vitest';
import { halleyVersion } from './version.js';

describe('halleyVersion', () => {
  it('reports the version stamped into the image', () => {
    expect(halleyVersion({ HALLEY_VERSION: 'v1.2.3' })).toBe('v1.2.3');
    expect(halleyVersion({ HALLEY_VERSION: ' edge-1a2b3c4 \n' })).toBe('edge-1a2b3c4');
  });

  it('is dev when nothing was stamped', () => {
    expect(halleyVersion({})).toBe('dev');
    expect(halleyVersion({ HALLEY_VERSION: '  ' })).toBe('dev');
  });
});
