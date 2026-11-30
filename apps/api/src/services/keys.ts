export const Keys = {
  User: {
    id(id: string): string {
      return `account:id:${id}`;
    },
    email(email: string): string {
      return `account:${email}`;
    },
    emailVerificationToken(token: string): string {
      return `auth:email_verification:${token}`;
    },
    passwordResetToken(token: string): string {
      return `auth:password_reset:${token}`;
    },
    emailVerificationRateLimit(userId: string): string {
      return `auth:email_verification_rate:${userId}`;
    },
    passwordResetRateLimit(email: string): string {
      return `auth:password_reset_rate:${email}`;
    },
    passwordChangeRateLimit(userId: string): string {
      return `auth:password_change_rate:${userId}`;
    },
    loginFailuresByEmail(email: string): string {
      return `auth:login_failures:email:${email.toLowerCase()}`;
    },
    loginFailuresByIp(ip: string): string {
      return `auth:login_failures:ip:${ip}`;
    },
  },
  RateLimit: {
    /** Per-workspace token bucket for an API endpoint group. See middleware/rateLimit.ts. */
    bucket(name: string, workspaceId: string): string {
      return `ratelimit:${name}:${workspaceId}`;
    },
  },
  Domain: {
    id(id: string): string {
      return `domain:id:${id}`;
    },
    workspace(workspaceId: string): string {
      return `domain:workspace:${workspaceId}`;
    },
    verifiedEmail(domainId: string): string {
      return `domain:verified_email:${domainId}`;
    },
    unverifiedEmail(domainId: string, year: number, month: string): string {
      return `domain:unverified_email:${domainId}:${year}-${month}`;
    },
  },
  Billing: {
    usage(workspaceId: string, sourceType: string, year: number, month: string): string {
      return `billing:usage:${workspaceId}:${sourceType}:${year}-${month}`;
    },
    warningEmail(workspaceId: string, sourceType: string, year: number, month: string): string {
      return `billing:warning_email:${workspaceId}:${sourceType}:${year}-${month}`;
    },
    limitEmail(workspaceId: string, sourceType: string, year: number, month: string): string {
      return `billing:limit_email:${workspaceId}:${sourceType}:${year}-${month}`;
    },
    /**
     * Emails actually sent this month, incremented at send and never decremented. The usage
     * count above is recomputed from Email rows, which deleting contacts or resetting the
     * workspace removes; this is the floor that deletion cannot lower.
     */
    sent(workspaceId: string, sourceType: string, year: number, month: string): string {
      return `billing:sent:${workspaceId}:${sourceType}:${year}-${month}`;
    },
  },
  Security: {
    rates(workspaceId: string): string {
      return `security:${workspaceId}:rates`;
    },
    /**
     * Hash of `sent`, `bounces` and `complaints` for one workspace in one clock hour (`hour` is
     * epoch hours). Survives deletion of the Email rows the rates are otherwise counted from.
     */
    counters(workspaceId: string, hour: number): string {
      return `security:${workspaceId}:counters:${hour}`;
    },
    /** Set once a bounce or complaint for this SES message has been counted, so SNS redeliveries are not. */
    suppressionCounted(messageId: string, metric: string): string {
      return `security:counted:${metric}:${messageId}`;
    },
  },
  Activity: {
    stats(workspaceId: string, startTime: number | string, endTime: number | string): string {
      return `activity:stats:${workspaceId}:${startTime}:${endTime}`;
    },
    recentCount(workspaceId: string, minutes: number): string {
      return `activity:recent-count:${workspaceId}:${minutes}`;
    },
  },
  Analytics: {
    query(workspaceId: string, kind: string, params: string): string {
      return `analytics:${kind}:${workspaceId}:${params}`;
    },
    global(userId: string, kind: string, params: string): string {
      return `analytics:global:${kind}:${userId}:${params}`;
    },
  },
  Workflow: {
    enabled(workspaceId: string): string {
      return `workflows:enabled:${workspaceId}`;
    },
  },
  Invitation: {
    lookupByIp(ip: string): string {
      return `invitation:lookup:ip:${ip}`;
    },
  },
  Membership: {
    access(userId: string, workspaceId: string): string {
      return `membership:access:${userId}:${workspaceId}`;
    },
    admin(userId: string, workspaceId: string): string {
      return `membership:admin:${userId}:${workspaceId}`;
    },
    full(userId: string, workspaceId: string): string {
      return `membership:full:${userId}:${workspaceId}`;
    },
    owner(workspaceId: string): string {
      return `membership:owner:${workspaceId}`;
    },
  },
  Campaign: {
    /**
     * Emails sent so far in an in-flight campaign.
     *
     * Held in Redis rather than incremented on the campaign row: the send path runs
     * once per recipient at a concurrency derived from the SES quota, and every one
     * of those writes would contend for the same row and leave a dead tuple behind.
     * `Campaign.sentCount` is written once, when the send finalizes.
     */
    sentProgress(campaignId: string): string {
      return `campaign:sent_progress:${campaignId}`;
    },

    /**
     * Set while a SENDING campaign is known to be unable to finalize on its own -- nothing
     * in flight, fewer emails than recipients -- so the stalled-campaign sweep recounts it
     * once an hour rather than on every run. Expires on its own.
     */
    finalizeBackoff(campaignId: string): string {
      return `campaign:finalize_backoff:${campaignId}`;
    },

    /**
     * Set of campaigns whose materialized counters are behind their email rows.
     *
     * One set for the whole install rather than a key per campaign: the sweep needs to
     * find the campaigns that changed without scanning the keyspace, and SADD of an id
     * that is already a member is free. Membership is the only state -- what changed and
     * how much is re-derived by counting the emails, so a duplicate add costs nothing and
     * a lost one is corrected by the next event on that campaign.
     */
    statsDirty(): string {
      return 'campaign:stats_dirty';
    },
  },
  Contact: {
    /**
     * Sorted set of the `Contact.data` keys a workspace uses, scored by when each was first
     * seen. Contact writes add to it, so a new field is offered immediately; the background
     * scan prunes keys no contact carries any more. See ContactFieldService.
     */
    fieldKeys(workspaceId: string): string {
      return `contact:field_keys:${workspaceId}`;
    },

    /** Coverage and type per data key, as measured by the last background scan. */
    fieldStats(workspaceId: string): string {
      return `contact:field_stats:${workspaceId}`;
    },
  },
  Workspace: {
    id(id: string): string {
      return `workspace:id:${id}`;
    },
    secret(key: string): string {
      return `workspace:secret:${key}`;
    },
    public(key: string): string {
      return `workspace:public:${key}`;
    },
  },
} as const;
