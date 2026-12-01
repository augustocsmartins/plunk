import {describe, expect, it} from 'vitest';

import {pickActiveWorkspace} from '../activeWorkspace';

const first = {id: 'workspace-1'};
const second = {id: 'workspace-2'};
const workspaces = [first, second];

describe('pickActiveWorkspace', () => {
  it('returns null while there are no workspaces', () => {
    expect(pickActiveWorkspace([], null)).toBeNull();
    expect(pickActiveWorkspace([], 'workspace-1')).toBeNull();
  });

  it('keeps the stored workspace without persisting it again', () => {
    expect(pickActiveWorkspace(workspaces, 'workspace-2')).toEqual({workspace: second, persist: false});
  });

  // After signing out, or in a new browser, no id is stored: requests made before this point
  // went out without X-Workspace-Id, so the caller must persist the id and fetch again
  it('falls back to the first workspace and asks to persist it when nothing is stored', () => {
    expect(pickActiveWorkspace(workspaces, null)).toEqual({workspace: first, persist: true});
  });

  it('treats an empty stored id as nothing stored', () => {
    expect(pickActiveWorkspace(workspaces, '')).toEqual({workspace: first, persist: true});
  });

  // The user may have been removed from the stored workspace: requests used a stale id
  it('falls back to the first workspace and asks to persist it when the stored one is gone', () => {
    expect(pickActiveWorkspace(workspaces, 'workspace-removed')).toEqual({workspace: first, persist: true});
  });
});
