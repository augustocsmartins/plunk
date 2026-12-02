/**
 * The publishing error taxonomy, ported from TryPost `Exceptions/Social/*` and `PlatformUnavailableException`. A
 * `SocialPublishError` carries what the user is shown, the category the job decides on and the raw (redacted) response.
 */
import {redactSecrets} from './TokenRedactor.js';

export type ErrorCategory =
  | 'media_format'
  | 'rate_limit'
  | 'permission'
  | 'content_policy'
  | 'server_error'
  | 'unknown'
  | 'platform_unavailable'
  | 'timeout'
  | 'token_expired'
  | 'job_failed'
  | 'refused';

/** Categories only the user can fix (TryPost `ErrorCategory::needsUserAction`). */
export const needsUserAction = (category: ErrorCategory): boolean =>
  category === 'media_format' || category === 'rate_limit' || category === 'permission' || category === 'content_policy';

export interface SocialPublishErrorInit {
  userMessage: string;
  category: ErrorCategory;
  platformErrorCode?: string | null;
  rawResponse?: string | null;
}

export class SocialPublishError extends Error {
  readonly userMessage: string;
  readonly category: ErrorCategory;
  readonly platformErrorCode: string | null;
  readonly rawResponse: string | null;
  /** When the network says the limit lifts (TryPost `NetworkLimitReset`). */
  retryAt: Date | null = null;
  private rejectedByNetwork = false;

  constructor(init: SocialPublishErrorInit, readonly platform: string = 'instagram') {
    super(init.userMessage);
    this.name = new.target.name;
    this.userMessage = init.userMessage;
    this.category = init.category;
    this.platformErrorCode = init.platformErrorCode ?? null;
    this.rawResponse = init.rawResponse ?? null;
  }

  context(): Record<string, unknown> {
    return {
      platform: this.platform,
      category: this.category,
      platform_error_code: this.platformErrorCode,
      user_message: this.userMessage,
      raw_response: this.rawResponse === null ? null : redactSecrets(this.rawResponse),
    };
  }

  isLimit(): boolean {
    return this.category === 'rate_limit';
  }

  asNetworkRejectionIf(causedByUser: boolean): this {
    this.rejectedByNetwork = causedByUser && needsUserAction(this.category);
    return this;
  }

  isNetworkRejection(): boolean {
    return this.rejectedByNetwork;
  }
}

/**
 * A refusal or failure of one network's publisher (TryPost `Exceptions/Social/<Network>PublishException`): the network is named by
 * `platform` (lower case, as the logs and the error context carry it), so the job never branches on it.
 */
export class NetworkPublishError extends SocialPublishError {
  constructor(init: SocialPublishErrorInit, platform: string) {
    super(init, platform);
  }
}

export class InstagramPublishError extends NetworkPublishError {
  constructor(init: SocialPublishErrorInit) {
    super(init, 'instagram');
  }
}

/** The Graph token was refused (TryPost `TokenExpiredException`). */
export class TokenExpiredError extends Error {
  constructor(message: string, readonly platformErrorCode: string | null = null) {
    super(message);
    this.name = 'TokenExpiredError';
  }
}

/** A required grant is missing (TryPost `MissingPermissionException`: permission category, `missing_permission`). */
export class MissingPermissionError extends SocialPublishError {
  constructor(message: string, readonly feature: string, platform = 'instagram') {
    super({userMessage: message, category: 'permission', platformErrorCode: 'missing_permission'}, platform);
  }
}

/** The caption or first comment does not fit (TryPost `ContentLimitException`: content policy, `content_too_long`). */
export class ContentLimitError extends SocialPublishError {
  constructor(message: string, platform = 'instagram') {
    super({userMessage: message, category: 'content_policy', platformErrorCode: 'content_too_long'}, platform);
  }
}

export interface PlatformUnavailableInit {
  httpStatus?: number | null;
  /** The checkpoint the next attempt resumes from (Instagram container workflow), merged into `errorContext`. */
  context?: Record<string, unknown>;
  retryDelaySeconds?: number | null;
  maxRetries?: number | null;
  /** The failure to finish with when the retries are spent. */
  failure?: SocialPublishError | null;
}

/** The network could not take the call now: retry later (TryPost `PlatformUnavailableException`). */
export class PlatformUnavailableError extends Error {
  readonly httpStatus: number | null;
  readonly context: Record<string, unknown>;
  readonly retryDelaySeconds: number | null;
  readonly maxRetries: number | null;
  readonly failure: SocialPublishError | null;

  constructor(message = 'Platform API is unavailable', init: PlatformUnavailableInit = {}) {
    super(message);
    this.name = 'PlatformUnavailableError';
    this.httpStatus = init.httpStatus ?? null;
    this.context = init.context ?? {};
    this.retryDelaySeconds = init.retryDelaySeconds ?? null;
    this.maxRetries = init.maxRetries ?? null;
    this.failure = init.failure ?? null;
  }
}

/** The caller asked to leave the first comment out: the post is published without it (TryPost `InstagramCommentSkippedException`). */
export class InstagramCommentSkipped extends Error {
  constructor(readonly root: {id: string; url?: string | null}) {
    super('Instagram first comment skipped');
    this.name = 'InstagramCommentSkipped';
  }
}
