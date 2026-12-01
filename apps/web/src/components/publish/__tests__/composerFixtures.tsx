import {cleanup, render} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, vi} from 'vitest';

import {account} from '../../../lib/composer/__fixtures__';
import type {GuardRouter} from '../../../lib/composer/unsavedChanges';
import {PostComposerDialog, type PostComposerDialogProps} from '../composer/PostComposerDialog';
import {installDomShims} from './libraryFixtures';

export {account, image} from '../../../lib/composer/__fixtures__';
export {installDomShims};

export function fakeRouter(asPath = '/publish/queue'): GuardRouter & {handlers: Record<string, (...args: never[]) => void>; popGuard: () => boolean} {
  const handlers: Record<string, (...args: never[]) => void> = {};
  let pop: () => boolean = () => true;
  return {
    asPath,
    push: vi.fn(),
    back: vi.fn(),
    beforePopState: callback => void (pop = callback as () => boolean),
    events: {on: (event, handler) => void (handlers[event] = handler), off: event => void delete handlers[event], emit: vi.fn()},
    handlers,
    popGuard: () => pop(),
  };
}

export const ig1 = account('ig1', 'INSTAGRAM', {display_name: 'Studio Alfa', username: 'alfa'});
export const ig2 = account('ig2', 'INSTAGRAM', {display_name: 'São Paulo Store', username: 'saopaulostore'});
export const ig3 = account('ig3', 'INSTAGRAM', {display_name: '', username: 'nameless'});
export const ig4 = account('ig4', 'INSTAGRAM', {display_name: 'Beta Labs', username: 'beta', has_posting_schedule: false});
export const channels = [ig1, ig2, ig3, ig4];

/** The next Monday far enough ahead that a picked time is always in the future. */
export const FUTURE_DAY = '2099-01-05';

export function setupDom() {
  beforeEach(() => {
    installDomShims();
    window.localStorage.clear();
    vi.spyOn(window.history, 'go').mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export function renderComposer(overrides: Partial<PostComposerDialogProps> = {}) {
  const router = fakeRouter();
  const onSubmit = vi.fn<PostComposerDialogProps['onSubmit']>((_composition, _another, onSaved) => onSaved());
  const onOpenChange = vi.fn();
  const props: PostComposerDialogProps = {open: true, onOpenChange, workspaceId: 'studio', userId: 'u1', socialAccounts: channels, router, onSubmit, canManageAccounts: true, now: () => new Date('2030-01-01T12:00:00.000Z'), ...overrides};
  const user = userEvent.setup();
  const view = render(<PostComposerDialog {...props} />);
  return {...view, user, router, onSubmit, onOpenChange, rerenderWith: (next: Partial<PostComposerDialogProps>) => view.rerender(<PostComposerDialog {...props} {...next} />)};
}
