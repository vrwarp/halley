import { describe, expect, it, vi } from 'vitest';
import {
  PreviewCaptureSession,
  fitCaptureDimensions,
  supportsDesktopTabCapture,
} from './preview-capture.js';

function createMockCaptureEnv(overrides?: {
  getDisplayMedia?: ReturnType<typeof vi.fn>;
  cropToReject?: boolean;
}) {
  const listeners = new Map<string, Set<() => void>>();
  let readyState: MediaStreamTrackState = 'live';
  const stopTrack = vi.fn(() => {
    readyState = 'ended';
  });
  const cropTo = vi.fn(async () => {
    if (overrides?.cropToReject) throw new Error('Not self-capture');
  });

  const videoTrack = {
    get readyState() {
      return readyState;
    },
    stop: stopTrack,
    cropTo,
    addEventListener: vi.fn((type: string, cb: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb);
    }),
  };

  const stream = {
    getVideoTracks: () => [videoTrack],
    getTracks: () => [videoTrack],
  } as unknown as MediaStream;

  const getDisplayMedia = overrides?.getDisplayMedia ?? vi.fn(async () => stream);
  const setFocusBehavior = vi.fn();
  class MockCaptureController {
    setFocusBehavior = setFocusBehavior;
  }
  const fromElement = vi.fn(async () => ({ __brand: 'CropTarget' as const }));
  class MockImageCapture {
    grabFrame = vi.fn();
  }

  const win = {
    isSecureContext: true,
    navigator: { mediaDevices: { getDisplayMedia } },
    CropTarget: { fromElement },
    CaptureController: MockCaptureController,
    ImageCapture: MockImageCapture,
  };

  const triggerEnded = () => {
    readyState = 'ended';
    for (const cb of [...(listeners.get('ended') ?? [])]) cb();
  };

  return { win, getDisplayMedia, setFocusBehavior, fromElement, cropTo, stopTrack, triggerEnded };
}

describe('supportsDesktopTabCapture', () => {
  it('returns true when Desktop Chromium APIs are present on a secure origin', () => {
    const { win } = createMockCaptureEnv();
    expect(supportsDesktopTabCapture(win)).toBe(true);
  });

  it('returns false when insecure or missing CropTarget / ImageCapture / getDisplayMedia', () => {
    const { win } = createMockCaptureEnv();
    expect(supportsDesktopTabCapture({ ...win, isSecureContext: false })).toBe(false);
    expect(supportsDesktopTabCapture({ ...win, CropTarget: undefined })).toBe(false);
    expect(supportsDesktopTabCapture({ ...win, ImageCapture: undefined })).toBe(false);
    expect(supportsDesktopTabCapture({ ...win, navigator: { mediaDevices: {} } })).toBe(false);
  });
});

describe('fitCaptureDimensions', () => {
  it('keeps dimensions unchanged when within maxWidth', () => {
    expect(fitCaptureDimensions(780, 1400, 1400)).toEqual({ width: 780, height: 1400 });
  });

  it('scales down large Retina captures while preserving aspect ratio', () => {
    expect(fitCaptureDimensions(2800, 1600, 1400)).toEqual({ width: 1400, height: 800 });
  });
});

describe('PreviewCaptureSession', () => {
  const fakeEl = {} as Element;

  it('starts a current-tab cropped stream, sets no-focus-change, and reuses the warm stream', async () => {
    const env = createMockCaptureEnv();
    const session = new PreviewCaptureSession({ win: env.win });

    expect(session.isWarm()).toBe(false);
    const res1 = await session.ensureStream(fakeEl);
    expect(res1).toBe('ready');
    expect(session.isWarm()).toBe(true);
    expect(env.getDisplayMedia).toHaveBeenCalledTimes(1);
    const passedOpts = env.getDisplayMedia.mock.calls[0]![0] as Record<string, unknown>;
    expect(passedOpts.preferCurrentTab).toBe(true);
    expect(passedOpts.selfBrowserSurface).toBe('include');
    expect(passedOpts.surfaceSwitching).toBe('exclude');
    expect(passedOpts.monitorTypeSurfaces).toBe('exclude');
    expect(passedOpts.systemAudio).toBe('exclude');
    expect(passedOpts.audio).toBe(false);
    expect(env.setFocusBehavior).toHaveBeenCalledWith('no-focus-change');
    expect(env.fromElement).toHaveBeenCalledWith(fakeEl);
    expect(env.cropTo).toHaveBeenCalledTimes(1);

    // Second call reuses the warm stream without re-prompting
    const res2 = await session.ensureStream(fakeEl);
    expect(res2).toBe('ready');
    expect(env.getDisplayMedia).toHaveBeenCalledTimes(1);
  });

  it('returns cancelled quietly when the user dismisses Chrome dialog', async () => {
    const err = new Error('Permission denied');
    err.name = 'NotAllowedError';
    const env = createMockCaptureEnv({ getDisplayMedia: vi.fn(async () => Promise.reject(err)) });
    const session = new PreviewCaptureSession({ win: env.win });

    expect(await session.ensureStream(fakeEl)).toBe('cancelled');
    expect(session.isWarm()).toBe(false);
  });

  it('returns wrong-surface and stops the track if cropTo rejects', async () => {
    const env = createMockCaptureEnv({ cropToReject: true });
    const session = new PreviewCaptureSession({ win: env.win });

    expect(await session.ensureStream(fakeEl)).toBe('wrong-surface');
    expect(session.isWarm()).toBe(false);
    expect(env.stopTrack).toHaveBeenCalledTimes(1);
  });

  it('clears warm state silently when Chrome native Stop sharing ends the track', async () => {
    const onEnded = vi.fn();
    const env = createMockCaptureEnv();
    const session = new PreviewCaptureSession({ win: env.win, onEnded });

    await session.ensureStream(fakeEl);
    expect(session.isWarm()).toBe(true);

    env.triggerEnded();
    expect(session.isWarm()).toBe(false);
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it('stops active tracks cleanly on stop()', async () => {
    const env = createMockCaptureEnv();
    const session = new PreviewCaptureSession({ win: env.win });
    await session.ensureStream(fakeEl);
    session.stop();
    expect(session.isWarm()).toBe(false);
    expect(env.stopTrack).toHaveBeenCalledTimes(1);
  });
});
