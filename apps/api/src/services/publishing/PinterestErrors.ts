/**
 * Pinterest publish failures, ported from TryPost `PinterestPublishException` (`fromApiResponse`, `refused`, `fromProcessingStatus`). The
 * status tells the failure: 401 is an expired token, 403 a permission the user lacks (their rejection), 429 a limit, 404 and a 400 that
 * names the board are a board that is gone, and a 5xx is Pinterest's own.
 */
import type {GraphResponse} from './GraphResponse.js';
import {networkLimitReset} from './NetworkLimitReset.js';
import {NetworkPublishError, type SocialPublishErrorInit, TokenExpiredError} from './PublishErrors.js';

/** Pinterest's lifecycle of a media upload (`GET /v5/media/{id}`, TryPost `MediaUploadStatus`). */
export const MEDIA_UPLOAD_STATUSES = ['registered', 'processing', 'succeeded', 'failed'] as const;
export type MediaUploadStatus = (typeof MEDIA_UPLOAD_STATUSES)[number];

/** `MediaUploadStatus::tryFrom`: a known status or null. */
export const mediaUploadStatusOf = (value: unknown): MediaUploadStatus | null => (MEDIA_UPLOAD_STATUSES as readonly unknown[]).includes(value) ? (value as MediaUploadStatus) : null;

/** A refusal of Pinterest's API. */
export class PinterestPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'pinterest');
  }
}

const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** The error a failed Pinterest call stands for (`fromApiResponse`). */
export function pinterestErrorFor(response: GraphResponse): PinterestPublishError | TokenExpiredError {
  const status = response.status;
  const code = String(status);
  const raw = response.body;
  if (status === 401) return new TokenExpiredError(filled(response.get('message')) ?? 'Access token has expired or been revoked', code);
  if (status === 403) return new PinterestPublishError({userMessage: 'Not authorized to create pins on this board.', category: 'permission', platformErrorCode: code, rawResponse: raw}).asNetworkRejectionIf(true);
  if (status === 429) {
    const error = new PinterestPublishError({userMessage: 'Rate limit exceeded. Please try again later.', category: 'rate_limit', platformErrorCode: code, rawResponse: raw});
    error.retryAt = networkLimitReset(response);
    return error;
  }
  // Documented for /pins, /media and /boards alike: the board (or, polling media status, the upload) the request names is gone or not this account's.
  if (status === 404) return new PinterestPublishError({userMessage: 'Pinterest could not find the selected board. It may have been deleted or you no longer have access to it.', category: 'content_policy', platformErrorCode: code, rawResponse: raw});
  if (status === 400 && raw.toLowerCase().includes('board')) return new PinterestPublishError({userMessage: 'Invalid board. Please select a valid board.', category: 'content_policy', platformErrorCode: code, rawResponse: raw});
  if (status >= 500) return new PinterestPublishError({userMessage: 'Pinterest server error. Please try again.', category: 'server_error', platformErrorCode: code, rawResponse: raw});
  return new PinterestPublishError({userMessage: raw, category: 'unknown', platformErrorCode: code, rawResponse: raw});
}

/** Pinterest sometimes refuses a pin with code 1 ("Sorry! This site doesn't allow you to save Pins.") and takes the same pin minutes later. */
export const isRefusedPin = (response: GraphResponse): boolean => response.status === 400 && Number(response.get('code')) === 1;

/** A pin Pinterest kept refusing with code 1 once the retries are spent: its own message, or its whole answer when it gave none (`refused`). */
export function refusedPinError(response: GraphResponse): PinterestPublishError {
  return new PinterestPublishError({userMessage: filled(response.get('message')) ?? response.body, category: 'refused', platformErrorCode: String(response.status), rawResponse: response.body});
}

/** A media upload Pinterest reports as not usable (`fromProcessingStatus`); only `failed` is the user's file. */
export function pinterestProcessingError(status: string, rawResponse: string | null = null): PinterestPublishError {
  if (status === 'failed') return new PinterestPublishError({userMessage: 'Media processing failed. Please try a different file.', category: 'media_format', rawResponse}).asNetworkRejectionIf(true);
  return new PinterestPublishError({userMessage: rawResponse ?? 'An unknown Pinterest error occurred.', category: 'unknown', rawResponse});
}
