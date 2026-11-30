import {InvitationSchemas} from '@plunk/shared';
import {useRouter} from 'next/router';
import {useCallback, useSyncExternalStore} from 'react';

const OAUTH_INVITATION_KEY = 'plunk:oauth-invitation';

export function getInvitationToken(query: string | string[] | undefined): string | undefined {
  const invitation = InvitationSchemas.lookup.safeParse({token: query});
  return invitation.success ? invitation.data.token : undefined;
}

/**
 * The token lives in the URL fragment (`/auth/signup#invite=<token>`). Browsers never send the
 * fragment, so web server, proxy and API logs cannot record the bearer token.
 */
export function invitationHref(token: string, page: 'signup' | 'login' = 'signup'): string {
  return `/auth/${page}#${new URLSearchParams({invite: token})}`;
}

/** `present` is true when the fragment has an `invite` entry; `token` only when it is exactly one well-formed token. */
export function parseInvitationHash(hash: string): {present: boolean; token: string | undefined} {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const values = params.getAll('invite');
  return {present: values.length > 0, token: values.length === 1 ? getInvitationToken(values[0]) : undefined};
}

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/**
 * The invitation in the current URL fragment. `ready` is false until the page has hydrated (the
 * fragment does not exist on the server); do not decide anything before it is true.
 */
export function useInvitationFragment(): {ready: boolean; present: boolean; token: string | undefined} {
  const router = useRouter();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const unsubscribe = subscribeToHash(onChange);
      router.events?.on('routeChangeComplete', onChange);
      router.events?.on('hashChangeComplete', onChange);
      return () => {
        unsubscribe();
        router.events?.off('routeChangeComplete', onChange);
        router.events?.off('hashChangeComplete', onChange);
      };
    },
    [router.events],
  );
  const hash = useSyncExternalStore(
    subscribe,
    () => window.location.hash,
    () => null,
  );

  return hash === null ? {ready: false, present: false, token: undefined} : {ready: true, ...parseInvitationHash(hash)};
}

// OAuth returns to the dashboard in the same tab. Keep the invitation out of the provider's URL.
export function setOAuthInvitation(token: string | undefined) {
  try {
    if (token) {
      sessionStorage.setItem(OAUTH_INVITATION_KEY, token);
    } else {
      sessionStorage.removeItem(OAUTH_INVITATION_KEY);
    }
  } catch {
    // If storage is blocked, the recipient can reopen the original invitation after signing in.
  }
}

export function getOAuthInvitation(): string | undefined {
  try {
    return getInvitationToken(sessionStorage.getItem(OAUTH_INVITATION_KEY) ?? undefined);
  } catch {
    return undefined;
  }
}

export async function copyInvitationLink(url: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // A denied clipboard write uses the same manual selection as plain HTTP.
  }
  return false;
}
