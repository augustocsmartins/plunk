import {cleanup, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {broadcast, channels, installBroadcastChannel} from '../../publish/__tests__/mediaSourcesHarness';
import {MediaSourcePopup} from '../MediaSourcePopup';

const base = {source: 'google_drive', nonce: 'nonce-1234567890abcd', success: true, importId: null, replaces: null, message: null, pickerUri: null};
let heard: Array<Record<string, unknown>>;

beforeEach(() => {
  installBroadcastChannel();
  heard = [];
  const listener = new (globalThis.BroadcastChannel as unknown as new (name: string) => {onmessage: ((event: {data: Record<string, unknown>}) => void) | null})('plunk.media-source-popup');
  listener.onmessage = event => heard.push(event.data);
  vi.useFakeTimers();
  vi.spyOn(window, 'close').mockImplementation(() => undefined);
  Object.defineProperty(window, 'opener', {value: null, configurable: true});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  channels.clear();
});

// The page the Google and Canva popups end on (TryPost `integrations/MediaSourcePopup.vue`).
describe('the media source popup page', () => {
  it('reports the result on the broadcast channel and the opener, then closes itself', () => {
    const opener = {closed: false, postMessage: vi.fn()};
    Object.defineProperty(window, 'opener', {value: opener, configurable: true});
    render(<MediaSourcePopup {...base} />);
    expect(heard).toEqual([{type: 'media-source-popup', source: 'google_drive', nonce: base.nonce, success: true, import_id: null, replaces: null, message: null}]);
    expect(opener.postMessage).toHaveBeenCalledWith(heard[0], window.location.origin);
    expect(screen.getByTestId('media-source-popup').getAttribute('data-success')).toBe('true');
    expect(screen.getByText('Google Drive is connected. Pick your file in Plunk.')).toBeTruthy();
    vi.advanceTimersByTime(1000);
    expect(window.close).toHaveBeenCalled();
  });

  it('a failure says why and reports it with the message code', () => {
    render(<MediaSourcePopup {...base} success={false} message="scope_not_granted" />);
    expect(screen.getByTestId('media-source-popup').getAttribute('data-success')).toBe('false');
    expect(screen.getByText('Plunk needs access to the file you pick. Try again and allow it.')).toBeTruthy();
    expect(heard[0]).toMatchObject({success: false, message: 'scope_not_granted'});
  });

  it('a google photos sign-in moves on to the picker instead of closing', () => {
    const replace = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({...window.location, origin: 'http://localhost:3000', replace} as unknown as Location);
    render(<MediaSourcePopup {...base} source="google_photos" pickerUri="https://photos.google.test/picker/abc" />);
    expect(replace).toHaveBeenCalledWith('https://photos.google.test/picker/abc/autoclose');
    vi.advanceTimersByTime(2000);
    expect(window.close).not.toHaveBeenCalled();
  });

  it('a canva return carries the import and the media it replaces', () => {
    render(<MediaSourcePopup {...base} source="canva" importId="imp1" replaces="media-1" />);
    expect(heard[0]).toMatchObject({source: 'canva', import_id: 'imp1', replaces: 'media-1'});
    expect(screen.getByText('Your design is on its way to Plunk.')).toBeTruthy();
    void broadcast;
  });

  it('a window nobody opened stays open for the user to close', () => {
    render(<MediaSourcePopup {...base} nonce={null} />);
    expect(screen.getByText('You can close this window now.')).toBeTruthy();
    vi.advanceTimersByTime(2000);
    expect(window.close).not.toHaveBeenCalled();
  });
});
