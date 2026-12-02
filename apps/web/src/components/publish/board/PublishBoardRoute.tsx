import type {BoardColumnDto, BoardGroup, BoardPageDto} from '@plunk/types';
import {useRouter} from 'next/router';
import {useCallback} from 'react';
import useSWR from 'swr';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {boardSearch, readListQuery} from '../../../lib/publish/listQuery';
import type {Query} from '../../../lib/publish/returnTo';
import {network} from '../../../lib/network';
import {PublishBoard} from './PublishBoard';

type Envelope = {success: true; data: BoardPageDto};

/** The board of the Publish page, wired to the API: its columns for the grouping in the address, and the next page of one column by its own cursor. */
export function PublishBoardRoute({scopeBase, timezone, canInvite}: {scopeBase: string; timezone: string; canInvite: boolean}) {
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? '';
  const query = readListQuery(router.query as Query);
  const search = boardSearch(query, timezone);
  const key = `${scopeBase}/publish/board?${search}`;
  const {data} = useSWR<Envelope>(workspaceId && router.isReady ? key : null, {keepPreviousData: true});
  const loadColumn = useCallback(async (column: string, cursor: string): Promise<BoardColumnDto> => (await network.fetch<{success: true; data: BoardColumnDto}>('GET', `${scopeBase}/publish/board/columns/${encodeURIComponent(column)}?${search}&cursor=${encodeURIComponent(cursor)}`)).data, [scopeBase, search]);
  if (!data) return null;
  return <PublishBoard page={data.data} group={data.data.group as BoardGroup} loadColumn={loadColumn} onConnect={() => void router.push('/settings?tab=social')} onInvite={() => void router.push('/settings?tab=team')} canInvite={canInvite} />;
}
