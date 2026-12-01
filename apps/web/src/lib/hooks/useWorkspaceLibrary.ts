import type {LabelDto, LibraryPageDto, SignatureDto} from '@plunk/types';
import useSWRInfinite from 'swr/infinite';
import type {ZodType} from 'zod';

import {network} from '../network';

type Resource = 'labels' | 'signatures';
type Response<T> = {success: true; data: LibraryPageDto<T>};

const base = (workspaceId: string, resource: Resource) => `/workspaces/${encodeURIComponent(workspaceId)}/${resource}`;

/**
 * The labels or signatures of a workspace as pages of a keyset list (`GET labels`, `GET signatures`). `hasData` says whether the workspace has any
 * row regardless of the search, and stays `undefined` until the first answer, so a page never shows its empty state while it loads. The previous
 * pages stay on screen while a new search loads (`keepPreviousData`), so clearing a search never flashes the empty state.
 */
function useLibrary<T>(workspaceId: string, resource: Resource, search: string) {
  const {data, error, isLoading, isValidating, size, setSize, mutate} = useSWRInfinite<Response<T>>(
    (index, previous: Response<T> | null) => {
      if (previous && previous.data.nextCursor === null) return null;
      const query = new URLSearchParams();
      if (search.trim() !== '') query.set('search', search.trim());
      if (index > 0 && previous?.data.nextCursor) query.set('cursor', previous.data.nextCursor);
      const suffix = query.toString();
      return `${base(workspaceId, resource)}${suffix ? `?${suffix}` : ''}`;
    },
    {keepPreviousData: true, revalidateFirstPage: true},
  );
  const last = data?.[data.length - 1]?.data;
  return {
    items: data?.flatMap(page => page.data.data) ?? [],
    hasData: data?.[0]?.data.hasData,
    hasMore: Boolean(last?.nextCursor),
    isLoading,
    isLoadingMore: isValidating && size > (data?.length ?? 0),
    error,
    loadMore: () => setSize(size + 1),
    mutate,
  };
}

export const useLabels = (workspaceId: string, search = '') => useLibrary<LabelDto>(workspaceId, 'labels', search);
export const useSignatures = (workspaceId: string, search = '') => useLibrary<SignatureDto>(workspaceId, 'signatures', search);

export interface LabelFormValues {
  name: string;
  color: string;
}

export interface SignatureFormValues {
  name: string;
  content: string;
}

export async function createLabel(workspaceId: string, values: LabelFormValues): Promise<LabelDto> {
  return (await network.fetch<{success: true; data: LabelDto}, ZodType<LabelFormValues>>('POST', base(workspaceId, 'labels'), values)).data;
}

export const updateLabel = (workspaceId: string, id: string, values: LabelFormValues) =>
  network.fetch<unknown, ZodType<LabelFormValues>>('PUT', `${base(workspaceId, 'labels')}/${encodeURIComponent(id)}`, values);

export const deleteLabel = (workspaceId: string, id: string) => network.fetch('DELETE', `${base(workspaceId, 'labels')}/${encodeURIComponent(id)}`);

export async function createSignature(workspaceId: string, values: SignatureFormValues): Promise<SignatureDto> {
  return (await network.fetch<{success: true; data: SignatureDto}, ZodType<SignatureFormValues>>('POST', base(workspaceId, 'signatures'), values)).data;
}

export const updateSignature = (workspaceId: string, id: string, values: SignatureFormValues) =>
  network.fetch<unknown, ZodType<SignatureFormValues>>('PUT', `${base(workspaceId, 'signatures')}/${encodeURIComponent(id)}`, values);

export const deleteSignature = (workspaceId: string, id: string) => network.fetch('DELETE', `${base(workspaceId, 'signatures')}/${encodeURIComponent(id)}`);
