import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  copyInvitationLink,
  getInvitationToken,
  getOAuthInvitation,
  invitationHref,
  parseInvitationHash,
  setOAuthInvitation,
} from '../invitationLink';

const token = 'meetingInvite_1234567890';

afterEach(() => {
  vi.unstubAllGlobals();
  setOAuthInvitation(undefined);
});

describe('invitation links', () => {
  it('reads the invitation from the URL fragment only', () => {
    expect(parseInvitationHash(`#invite=${token}`)).toEqual({present: true, token});
    expect(parseInvitationHash(`invite=${token}`)).toEqual({present: true, token});
    expect(parseInvitationHash('')).toEqual({present: false, token: undefined});
    expect(parseInvitationHash(`#other=${token}`)).toEqual({present: false, token: undefined});
    expect(parseInvitationHash('#invite=../x')).toEqual({present: true, token: undefined});
    expect(parseInvitationHash(`#invite=${token}&invite=${token}`)).toEqual({present: true, token: undefined});
  });

  it('reads only a single, well-formed token from the query', () => {
    expect(getInvitationToken(token)).toBe(token);
    expect(getInvitationToken(undefined)).toBeUndefined();
    expect(getInvitationToken('')).toBeUndefined();
    expect(getInvitationToken(`../${token}`)).toBeUndefined();
    expect(getInvitationToken([token])).toBeUndefined();
  });

  it('encodes an invitation as a single parameter on the dashboard auth route', () => {
    const signup = new URL(invitationHref('abc&invite=second'), 'https://dashboard.example');
    expect(signup.pathname).toBe('/auth/signup');
    expect(signup.search).toBe('');
    expect(new URLSearchParams(signup.hash.slice(1)).getAll('invite')).toEqual(['abc&invite=second']);
    expect(invitationHref(token, 'login')).toBe(`/auth/login#invite=${token}`);
  });

  it('keeps the OAuth continuation in this tab until cleared', () => {
    setOAuthInvitation(token);
    expect(getOAuthInvitation()).toBe(token);
    setOAuthInvitation(undefined);
    expect(getOAuthInvitation()).toBeUndefined();
  });

  it('copies the original URL and reports when manual selection is needed', async () => {
    const url = `http://dashboard.example${invitationHref(token)}`;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {clipboard: {writeText}});
    await expect(copyInvitationLink(url)).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith(url);

    writeText.mockRejectedValueOnce(new Error('Clipboard permission denied'));
    await expect(copyInvitationLink(url)).resolves.toBe(false);
    vi.stubGlobal('navigator', {});
    await expect(copyInvitationLink(url)).resolves.toBe(false);
  });
});
