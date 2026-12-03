import type {RepurposeDestination, RepurposeDto, RepurposeItemDto, RepurposePublishMode, RepurposeSourceFormat} from '@plunk/types';
import type {ZodType} from 'zod';

import {network} from '../network';

/** The calls of the Repurpose tab (`controllers/SocialRepurposes.ts`). */
export const repurposesKey = '/social/repurposes';
export const repurposeItemsKey = (id: string) => `/social/repurposes/${encodeURIComponent(id)}/items`;

export interface RepurposeForm {
  source_social_account_id: string;
  source_format: RepurposeSourceFormat;
  publish_mode: RepurposePublishMode;
  destinations: RepurposeDestination[];
}

const send = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> => (await network.fetch<{data: T}, ZodType<unknown>>(method, path, body as never))?.data;

export const createRepurpose = (form: RepurposeForm) => send<RepurposeDto>('POST', repurposesKey, form);
export const updateRepurpose = (id: string, form: Partial<RepurposeForm>) => send<RepurposeDto>('PUT', `${repurposesKey}/${encodeURIComponent(id)}`, form);
export const deleteRepurpose = (id: string) => send<void>('DELETE', `${repurposesKey}/${encodeURIComponent(id)}`);
export const repurposeAction = (id: string, action: 'activate' | 'pause' | 'resume' | 'disable') => send<RepurposeDto>('POST', `${repurposesKey}/${encodeURIComponent(id)}/${action}`);

export type {RepurposeItemDto};
