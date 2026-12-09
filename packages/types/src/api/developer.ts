/** API keys, outgoing webhooks and the notification inbox (stage 6, blocks E and F): the shapes the REST API answers and the Developer tab reads. */

export type ApiKeyStatus = 'active' | 'expiring_soon' | 'expired';

export interface ApiKeyDto {
  id: string;
  name: string;
  /** First characters of the key, to recognize it. */
  prefix: string;
  status: ApiKeyStatus;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/** The answer of create and regenerate: the key text appears here and never again. */
export type CreatedApiKeyDto = ApiKeyDto & {token: string};

export type WebhookStatus = 'enabled' | 'disabled' | 'paused';

export interface WebhookDto {
  id: string;
  endpoint: string;
  events: string[];
  status: WebhookStatus;
  last_sent_at: string | null;
  paused_at: string | null;
  consecutive_failures: number;
  /** Only on create, show and rotate. */
  signing_secret?: string;
  created_at: string;
  updated_at: string;
}

export interface WebhookLogDto {
  id: string;
  event_type: string;
  payload: unknown;
  response_status: number | null;
  response_body: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  attempts: number;
  created_at: string;
}

export interface InAppNotificationDto {
  id: string;
  type: string;
  title: string;
  body: string | null;
  url: string | null;
  workspace_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface CursorPageDto<T> {
  success: true;
  data: T[];
  nextCursor: string | null;
}
