import type {InstagramInboxPage, InstagramInboxSend, InstagramInboxThread} from '@plunk/types';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import type {ZodType} from 'zod';

import {network} from '../network';

type Response<T> = {data: T};
const polling = {refreshInterval: 12_000, refreshWhenHidden: false, shouldRetryOnError: false, keepPreviousData: false};

export function useInstagramInbox(workspaceId: string, accountId: string | null, threadId: string | null) {
  const base = accountId && `/workspaces/${encodeURIComponent(workspaceId)}/social-channels/${encodeURIComponent(accountId)}/inbox`;
  const pages = useSWRInfinite<Response<InstagramInboxPage>>((index, previous) => {
    if (index === 0) return base;
    const cursor = previous?.data.nextCursor;
    return base && cursor ? `${base}?after=${encodeURIComponent(cursor)}` : null;
  }, {...polling, revalidateAll: true});
  const threadPath = base && threadId ? `${base}/${encodeURIComponent(threadId)}` : null;
  const thread = useSWR<Response<InstagramInboxThread>>(threadPath, polling);

  return {
    pages, thread,
    send: async (text: string, key: string) => {
      if (!threadPath) throw new Error('No conversation selected');
      const result = await network.fetch<Response<InstagramInboxSend>, ZodType<{text: string}>>(
        'POST', `${threadPath}/messages`, {text}, {'Idempotency-Key': key},
      );
      void thread.mutate();
      void pages.mutate();
      return result.data;
    },
  };
}
