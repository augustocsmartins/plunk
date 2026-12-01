import type {PinterestBoard, PinterestBoards} from '@plunk/types';
import useSWR from 'swr';
import type {ZodType} from 'zod';

import {network} from '../network';

interface BoardsResponse {
  success: true;
  data: PinterestBoards;
}

/**
 * The boards of one Pinterest channel. Reading keeps what the API cached for five minutes; `refresh` asks Pinterest
 * again, and `create` adds the new board to the list that is already on screen.
 */
export function usePinterestBoards(workspaceId: string, accountId: string) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/social-channels/${encodeURIComponent(accountId)}/pinterest/boards`;
  const {data, error, isLoading, mutate} = useSWR<BoardsResponse>(path, {revalidateOnFocus: false, shouldRetryOnError: false});

  return {
    boards: data?.data.boards ?? [],
    truncated: data?.data.truncated ?? false,
    error,
    isLoading,
    refresh: async () => {
      const fresh = await network.fetch<BoardsResponse>('GET', `${path}?refresh=true`);
      await mutate(fresh, {revalidate: false});
    },
    create: async (name: string) => {
      const {data: board} = await network.fetch<{success: true; data: PinterestBoard}, ZodType<{name: string}>>('POST', path, {name});
      await mutate(
        current => ({success: true, data: {truncated: current?.data.truncated ?? false, boards: [...(current?.data.boards ?? []).filter(item => item.id !== board.id), board]}}),
        {revalidate: false},
      );
      return board;
    },
  };
}
