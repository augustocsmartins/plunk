import {AI_CONTENT_MAX_LENGTH, characterCount, maxContentLength, type SocialNetwork} from '@plunk/shared';

import type {FieldError} from '../../exceptions/index.js';
import {AI_MESSAGES, failWith, fieldError, maxMessage} from './AiErrors.js';
import {adaptCaption} from './CaptionAdapter.js';
import {NETWORKS} from './PostAssistant.js';

export interface CaptionRequest {
  caption: string;
  network: SocialNetwork;
  limit: number | undefined;
}

/**
 * The request to fit a caption to a network (stage 6, H2): `caption` and `platform` are required; `limit` is optional and may only be
 * tighter than the network's own cap (the cap of the card being served). Every problem is reported at once.
 */
export function parseCaptionRequest(body: Record<string, unknown>): CaptionRequest {
  const errors: FieldError[] = [];
  const raw = body.caption;
  let caption = '';
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) errors.push(fieldError('caption', AI_MESSAGES.captionRequired, 'validation.required'));
  else if (typeof raw !== 'string') errors.push(fieldError('caption', AI_MESSAGES.string, 'validation.string'));
  else if (characterCount(raw) > AI_CONTENT_MAX_LENGTH) errors.push(fieldError('caption', maxMessage(AI_CONTENT_MAX_LENGTH), 'validation.max.string'));
  else caption = raw;

  const platform = typeof body.platform === 'string' ? body.platform.trim().toUpperCase() : body.platform;
  const network = NETWORKS.find(candidate => candidate === platform);
  if (platform === undefined || platform === null || platform === '') errors.push(fieldError('platform', AI_MESSAGES.required, 'validation.required'));
  else if (!network) errors.push(fieldError('platform', AI_MESSAGES.invalid, 'validation.in'));

  let limit: number | undefined;
  if (body.limit !== undefined && body.limit !== null) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || (network && body.limit > maxContentLength(network))) errors.push(fieldError('limit', AI_MESSAGES.invalid, 'validation.integer'));
    else limit = body.limit;
  }
  if (errors.length > 0 || !network) return failWith(errors);
  return {caption, network, limit};
}

/** The caption fitted to the network: untouched when it fits, else shortened by the model, else cut at a word. Nothing is saved. */
export const fitCaption = (request: CaptionRequest): Promise<string> => adaptCaption(request.caption, request.network, request.limit);
