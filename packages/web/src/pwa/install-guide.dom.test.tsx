// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallAppBanner } from '../components/InstallAppBanner.js';
import { ANDROID_GUIDE_QUERY, hasInstallGuide } from './install-guide.js';

const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  macSafari16: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
};

function device(ua: string, maxTouchPoints: number, matches: string[] = []) {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua);
  vi.spyOn(window.navigator, 'maxTouchPoints', 'get').mockReturnValue(maxTouchPoints);
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (q) => ({ matches: matches.includes(q), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
  );
}

const guide = () => document.querySelector('pwa-install') as (HTMLElement & { isDialogHidden: boolean }) | null;

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('which browsers have install steps', () => {
  it.each([
    ['Safari on iPhone', UA.iphoneSafari, 5, true],
    ['Chrome on iPhone', UA.iphoneChrome, 5, true],
    ['iPad, which says it is a Mac', UA.ipad, 5, true],
    ['Safari 16 on a Mac (no Add to Dock)', UA.macSafari16, 0, false],
    ['Chrome on a Mac (has its own prompt)', UA.macChrome, 0, false],
    ['Firefox on Windows (cannot install)', UA.windowsFirefox, 0, false],
  ])('%s', (_name, ua, touch, expected) => {
    device(ua, touch);
    expect(hasInstallGuide()).toBe(expected);
  });

  it('on Android without a prompt, only in the phone layout: the wide one has a dead Install button', () => {
    device(UA.androidFirefox, 5, [ANDROID_GUIDE_QUERY]);
    expect(hasInstallGuide()).toBe(true);
    device(UA.androidFirefox, 5);
    expect(hasInstallGuide()).toBe(false);
  });
});

describe('the install card', () => {
  it('opens the steps when the browser has no prompt, and closes them when the dashboard is left', async () => {
    device(UA.iphoneChrome, 5);
    const { unmount } = render(<InstallAppBanner />);
    expect(guide()).toBeNull(); // nothing is loaded before the click
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(guide()?.isDialogHidden).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();

    unmount();
    expect(guide()?.isDialogHidden).toBe(true);
  });

  it("uses the browser's own prompt when there is one, without the steps", async () => {
    device(UA.macChrome, 0);
    guide()?.remove();
    render(<InstallAppBanner />);
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event('beforeinstallprompt'), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' }) });
    act(() => void window.dispatchEvent(event));
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Install' })).toBeNull());
    expect(prompt).toHaveBeenCalledOnce();
    expect(guide()).toBeNull();
  });
});
