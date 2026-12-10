// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

const sw = vi.hoisted(() => ({ needRefresh: false, update: vi.fn(), options: null }));
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: options => {
    sw.options = options;
    const needRefresh = useState(sw.needRefresh);
    return { needRefresh, offlineReady: [false, () => {}], updateServiceWorker: sw.update };
  },
}));
import UpdateToast from './UpdateToast';

afterEach(() => { cleanup(); vi.restoreAllMocks(); sw.needRefresh = false; sw.update.mockReset(); });

describe('update available toast', () => {
  it('stays hidden until a new service worker is waiting', () => {
    render(<UpdateToast/>);
    expect(screen.queryByText('Update available')).toBeNull();
  });

  it('activates the waiting worker only when asked, and can be dismissed', () => {
    sw.needRefresh = true;
    const { unmount } = render(<UpdateToast/>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(sw.update).toHaveBeenCalledWith(true);
    expect(screen.getByRole('button', { name: 'Updating…' }).disabled).toBe(true);
    unmount();
    render(<UpdateToast/>);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByText('Update available')).toBeNull();
    expect(sw.update).toHaveBeenCalledOnce();
  });

  it('checks for updates when the app returns to the foreground', () => {
    render(<UpdateToast/>);
    const registration = { update: vi.fn(() => Promise.resolve()) };
    vi.spyOn(window, 'setInterval').mockImplementation(() => 0);
    sw.options.onRegisteredSW('/sw.js', registration);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).toHaveBeenCalledOnce();
  });
});
