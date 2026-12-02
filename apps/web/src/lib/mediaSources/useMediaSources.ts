import useSWR from 'swr';

import type {MediaSourceOption} from './types';

/** The sources the composer's media menu offers: only those whose keys exist on the server (`GET /workspaces/:id/media/sources`). */
export function useMediaSources(workspaceId: string | undefined): MediaSourceOption[] {
  const {data} = useSWR<{success: boolean; data: {sources: MediaSourceOption[]}}>(workspaceId ? `/workspaces/${workspaceId}/media/sources` : null, {revalidateOnFocus: false});
  return data?.data.sources ?? [];
}
