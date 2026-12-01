import {type NtfyNotification, NtfyPriority, NtfyTag} from '@plunk/types';
import signale from 'signale';

/**
 * Service for sending notifications via ntfy.sh
 * Supports configurable ntfy server URL via NTFY_URL environment variable
 */
export class NtfyService {
  private static ntfyUrl: string | null = null;
  private static isConfigured = false;

  /**
   * Send a notification to ntfy
   * @param notification - The notification details
   * @returns Promise<void>
   */
  public static async send(notification: NtfyNotification): Promise<void> {
    this.initialize();

    if (!this.ntfyUrl) {
      // Silently skip if not configured
      return;
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'text/plain',
        'Title': notification.title,
      };

      if (notification.priority) {
        headers.Priority = notification.priority.toString();
      }

      if (notification.tags && notification.tags.length > 0) {
        headers.Tags = notification.tags.join(',');
      }

      const response = await fetch(this.ntfyUrl, {
        method: 'POST',
        headers,
        body: notification.message,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      signale.success(`[NTFY] Sent notification: ${notification.title}`);
    } catch (error) {
      signale.error('[NTFY] Failed to send notification:', error);
      // Don't throw - notifications should not break the main flow
    }
  }

  /**
   * Send a high-priority notification
   */
  public static async sendHigh(title: string, message: string, tags?: NtfyTag[]): Promise<void> {
    await this.send({
      title,
      message,
      priority: NtfyPriority.HIGH,
      tags,
    });
  }

  /**
   * Send a max-priority urgent notification
   */
  public static async sendUrgent(title: string, message: string, tags?: NtfyTag[]): Promise<void> {
    await this.send({
      title,
      message,
      priority: NtfyPriority.MAX,
      tags,
    });
  }

  /**
   * Send a low-priority informational notification
   */
  public static async sendInfo(title: string, message: string, tags?: NtfyTag[]): Promise<void> {
    await this.send({
      title,
      message,
      priority: NtfyPriority.LOW,
      tags,
    });
  }

  /**
   * Send a default priority notification
   */
  public static async sendDefault(title: string, message: string, tags?: NtfyTag[]): Promise<void> {
    await this.send({
      title,
      message,
      priority: NtfyPriority.DEFAULT,
      tags,
    });
  }

  /**
   * Notify about a new workspace creation
   */
  public static async notifyWorkspaceCreated(workspaceName: string, workspaceId: string, userId: string): Promise<void> {
    await this.sendDefault(
      'New Workspace Created',
      `Workspace "${workspaceName}" (${workspaceId}) was created by user ${userId}`,
      [NtfyTag.ROCKET, NtfyTag.SUCCESS],
    );
  }

  // ===== Event-specific notification helpers =====

  /**
   * Notify about subscription started
   */
  public static async notifySubscriptionStarted(
    workspaceName: string,
    workspaceId: string,
    subscriptionId: string,
  ): Promise<void> {
    await this.sendHigh(
      'Subscription Started',
      `Workspace "${workspaceName}" (${workspaceId}) started a paid subscription (${subscriptionId})`,
      [NtfyTag.MONEY, NtfyTag.SUCCESS],
    );
  }

  /**
   * Notify about subscription cancelled
   */
  public static async notifySubscriptionCancelled(
    workspaceName: string,
    workspaceId: string,
    subscriptionId: string,
  ): Promise<void> {
    await this.sendHigh(
      'Subscription Cancelled',
      `Workspace "${workspaceName}" (${workspaceId}) cancelled their subscription (${subscriptionId})`,
      [NtfyTag.WARNING, NtfyTag.MONEY],
    );
  }

  /**
   * Notify about workspace disabled due to security risk
   */
  public static async notifyWorkspaceDisabledForSecurity(
    workspaceName: string,
    workspaceId: string,
    violations: string[],
  ): Promise<void> {
    const violationText = violations.join(', ');
    await this.sendUrgent(
      'Workspace Disabled - Security Risk',
      `Workspace "${workspaceName}" (${workspaceId}) was automatically disabled due to: ${violationText}`,
      [NtfyTag.SHIELD, NtfyTag.ERROR, NtfyTag.SKULL],
    );
  }

  /**
   * Notify about payment failure
   */
  public static async notifyPaymentFailed(workspaceName: string, workspaceId: string): Promise<void> {
    await this.sendHigh('Payment Failed', `Payment failed for workspace "${workspaceName}" (${workspaceId})`, [
      NtfyTag.WARNING,
      NtfyTag.MONEY,
    ]);
  }

  /**
   * Notify about workspace disabled due to payment failure
   */
  public static async notifyWorkspaceDisabledForPayment(workspaceName: string, workspaceId: string): Promise<void> {
    await this.sendUrgent(
      'Workspace Disabled - Payment Failed',
      `Workspace "${workspaceName}" (${workspaceId}) was automatically disabled due to a failed recurring payment`,
      [NtfyTag.WARNING, NtfyTag.MONEY, NtfyTag.ERROR],
    );
  }

  /**
   * Notify that a card refused the off-session verification charge - URGENT
   */
  public static async notifyCardVerificationFailed(
    workspaceName: string,
    workspaceId: string,
    declineCode: string,
  ): Promise<void> {
    await this.sendUrgent(
      'Workspace Disabled - Card Verification Failed',
      `Workspace "${workspaceName}" (${workspaceId}) was paused: the card refused an off-session charge (${declineCode}). Sending resumes if the customer adds a card that passes.`,
      [NtfyTag.SHIELD, NtfyTag.MONEY, NtfyTag.ERROR],
    );
  }

  /**
   * Notify that card verification needs the customer - LOW priority.
   *
   * Not a fraud signal on its own: an SCA challenge or a soft decline on an otherwise good
   * card. Sending is paused until the customer updates the card. Watch the volume here — if it
   * stops being rare, a hosted re-authentication flow is worth building.
   */
  public static async notifyCardVerificationRequiresAction(
    workspaceName: string,
    workspaceId: string,
    reason: string,
  ): Promise<void> {
    await this.send({
      title: 'Card Verification Needs Attention',
      message: `Workspace "${workspaceName}" (${workspaceId}) could not complete card verification: ${reason}. Sending paused until the customer updates the card.`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.WARNING, NtfyTag.MONEY],
    });
  }

  /**
   * Notify that a workspace paused for its card passed verification on a new one - LOW priority.
   */
  public static async notifyCardVerificationRecovered(workspaceName: string, workspaceId: string): Promise<void> {
    await this.send({
      title: 'Card Verification Recovered',
      message: `Workspace "${workspaceName}" (${workspaceId}) passed card verification on a new card. Sending resumed.`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.MONEY],
    });
  }

  /**
   * Notify that a workspace never reached a verification verdict.
   *
   * Urgent past the escalation window, because by then the workspace has been sending for a day
   * on a card nothing has confirmed — the exact state verification exists to prevent.
   */
  public static async notifyCardVerificationStalled(
    workspaceName: string,
    workspaceId: string,
    status: string,
    stalledForMinutes: number,
    beyondEscalation: boolean,
  ): Promise<void> {
    const message = `Workspace "${workspaceName}" (${workspaceId}) has been ${status} for ${stalledForMinutes} minute(s) and is still able to send. Verify the card manually or disable the workspace.`;

    if (beyondEscalation) {
      await this.sendUrgent('Card Verification Stalled', message, [
        NtfyTag.SHIELD,
        NtfyTag.WARNING,
        NtfyTag.ERROR,
      ]);
      return;
    }

    await this.send({
      title: 'Card Verification Stalled',
      message,
      priority: NtfyPriority.DEFAULT,
      tags: [NtfyTag.WARNING, NtfyTag.MONEY],
    });
  }

  /**
   * Notify about successful invoice payment - MIN priority (routine)
   */
  public static async notifyInvoicePaid(workspaceName: string, workspaceId: string): Promise<void> {
    await this.send({
      title: 'Invoice Paid',
      message: `Invoice paid for workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.MIN,
      tags: [NtfyTag.MONEY, NtfyTag.SUCCESS],
    });
  }

  /**
   * Notify about subscription update - LOW priority (minor changes)
   */
  public static async notifySubscriptionUpdated(workspaceName: string, workspaceId: string): Promise<void> {
    await this.send({
      title: 'Subscription Updated',
      message: `Subscription updated for workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.MONEY, NtfyTag.INFO],
    });
  }

  /**
   * Notify about workspace deletion - DEFAULT priority
   */
  public static async notifyWorkspaceDeleted(workspaceName: string, workspaceId: string, userId: string): Promise<void> {
    await this.sendDefault('Workspace Deleted', `Workspace "${workspaceName}" (${workspaceId}) was deleted by user ${userId}`, [
      NtfyTag.WARNING,
    ]);
  }

  /**
   * Notify about security warning (non-critical)
   */
  public static async notifySecurityWarning(workspaceName: string, workspaceId: string, warnings: string[]): Promise<void> {
    // Import redis at runtime to avoid circular dependencies
    const {redis} = await import('../database/redis.js');

    const cacheKey = `ntfy:security:warning:${workspaceId}`;
    const ttl = 3600; // 1 hour

    // Use SETNX to atomically check and set the flag (prevents race conditions)
    const wasSet = await redis.set(cacheKey, '1', 'EX', ttl, 'NX');
    if (!wasSet) {
      return;
    }

    const warningText = warnings.join(', ');
    await this.sendDefault(
      'Security Warning',
      `Workspace "${workspaceName}" (${workspaceId}) has security warnings: ${warningText}`,
      [NtfyTag.WARNING, NtfyTag.SHIELD],
    );
  }

  /**
   * Notify about email bounce - LOW priority (high volume)
   * Rate-limited to only send notification every 20 bounces with latest 20 bounce details
   */
  public static async notifyEmailBounce(
    workspaceName: string,
    workspaceId: string,
    recipientEmail: string,
    bounceType?: string,
  ): Promise<void> {
    // Import redis at runtime to avoid circular dependencies
    const {redis} = await import('../database/redis.js');

    // Use Redis counters to track bounce count globally
    const globalCountKey = `ntfy:bounce:count`;
    const bounceListKey = `ntfy:bounce:latest`;

    // Increment global counter
    const globalCount = await redis.incr(globalCountKey);

    // Store this bounce event in a list (keep latest 20)
    const bounceEvent = JSON.stringify({
      workspaceName,
      workspaceId,
      recipientEmail,
      bounceType: bounceType || 'Unknown',
      timestamp: new Date().toISOString(),
    });
    await redis.lpush(bounceListKey, bounceEvent);
    await redis.ltrim(bounceListKey, 0, 19); // Keep only latest 20

    // Set expiry on first increment (24 hour rolling window)
    if (globalCount === 1) {
      await redis.expire(globalCountKey, 86400);
      await redis.expire(bounceListKey, 86400);
    }

    // Only send notification every 20 bounces
    if (globalCount % 20 === 0) {
      // Get the latest 20 bounces
      const latestBounces = await redis.lrange(bounceListKey, 0, 19);

      // Parse and format the bounce events
      const bounceDetails = latestBounces
        .map(bounce => {
          try {
            const parsed = JSON.parse(bounce);
            return `  • ${parsed.recipientEmail} (${parsed.bounceType}) - ${parsed.workspaceName}`;
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .join('\n');

      await this.send({
        title: 'Email Bounces',
        message: `20 email bounces detected (total: ${globalCount})\n\nLatest 20 bounces:\n${bounceDetails}`,
        priority: NtfyPriority.LOW,
        tags: [NtfyTag.WARNING],
      });
    }
  }

  /**
   * Notify about email complaint - HIGH priority (reputation risk)
   */
  public static async notifyEmailComplaint(
    workspaceName: string,
    workspaceId: string,
    recipientEmail: string,
  ): Promise<void> {
    await this.sendHigh(
      'Email Complaint',
      `Email complaint received from ${recipientEmail} in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.WARNING, NtfyTag.ERROR],
    );
  }

  /**
   * Notify about new user account created via signup - LOW priority
   */
  public static async notifyUserSignup(userEmail: string, userId: string): Promise<void> {
    await this.send({
      title: 'New User Signup',
      message: `New user registered: ${userEmail} (${userId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.ROCKET, NtfyTag.SUCCESS],
    });
  }

  /**
   * Notify about a user deleting their own account - DEFAULT priority
   */
  public static async notifyUserDeleted(userEmail: string, userId: string): Promise<void> {
    await this.sendDefault('Account Deleted', `User deleted their account: ${userEmail} (${userId})`, [
      NtfyTag.WARNING,
    ]);
  }

  /**
   * Notify about failed signup attempt with invalid email - LOW priority
   */
  public static async notifyFailedSignupAttempt(email: string, reasons: string[]): Promise<void> {
    const reasonText = reasons.join(', ');
    await this.send({
      title: 'Failed Signup - Invalid Email',
      message: `Signup attempt blocked for email: ${email}\nReasons: ${reasonText}`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.WARNING, NtfyTag.SHIELD],
    });
  }

  /**
   * Notify about new user account created via OAuth - LOW priority
   */
  public static async notifyUserOAuthSignup(
    userEmail: string,
    userId: string,
    provider: 'GitHub' | 'Google',
  ): Promise<void> {
    await this.send({
      title: `New User - ${provider} OAuth`,
      message: `New user registered via ${provider}: ${userEmail} (${userId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.ROCKET, NtfyTag.SUCCESS],
    });
  }

  /**
   * Notify about campaign created (draft) - LOW priority
   */
  public static async notifyCampaignCreated(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.send({
      title: 'Campaign Created',
      message: `Campaign "${campaignName}" created in workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.ROCKET],
    });
  }

  // ===== Campaign event notifications =====

  /**
   * Notify about campaign scheduled - DEFAULT priority
   */
  public static async notifyCampaignScheduled(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
    scheduledFor: Date,
    recipientCount: number,
  ): Promise<void> {
    await this.sendDefault(
      'Campaign Scheduled',
      `Campaign "${campaignName}" scheduled to send to ${recipientCount} recipients at ${scheduledFor.toISOString()} in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.ROCKET, NtfyTag.INFO],
    );
  }

  /**
   * Notify about campaign sending started - LOW priority (informational)
   */
  public static async notifyCampaignSendingStarted(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
    recipientCount: number,
  ): Promise<void> {
    await this.send({
      title: 'Campaign Sending Started',
      message: `Campaign "${campaignName}" started sending to ${recipientCount} recipients in workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.ROCKET, NtfyTag.CHART],
    });
  }

  /**
   * Notify about campaign send completed - DEFAULT priority
   */
  public static async notifyCampaignSendCompleted(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
    recipientCount: number,
  ): Promise<void> {
    await this.sendDefault(
      'Campaign Send Completed',
      `Campaign "${campaignName}" successfully sent to ${recipientCount} recipients in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.ROCKET, NtfyTag.SUCCESS],
    );
  }

  /**
   * Notify about campaign cancelled - LOW priority
   */
  public static async notifyCampaignCancelled(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.send({
      title: 'Campaign Cancelled',
      message: `Campaign "${campaignName}" was cancelled in workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.WARNING],
    });
  }

  /**
   * Notify about campaign deleted - LOW priority
   */
  public static async notifyCampaignDeleted(
    campaignName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.send({
      title: 'Campaign Deleted',
      message: `Campaign "${campaignName}" was deleted from workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.INFO],
    });
  }

  /**
   * Notify about workflow created - LOW priority
   */
  public static async notifyWorkflowCreated(
    workflowName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.send({
      title: 'Workflow Created',
      message: `Workflow "${workflowName}" created in workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.ROCKET],
    });
  }

  // ===== Workflow event notifications =====

  /**
   * Notify about workflow enabled
   */
  public static async notifyWorkflowEnabled(
    workflowName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.sendDefault(
      'Workflow Enabled',
      `Workflow "${workflowName}" is now active in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.SUCCESS],
    );
  }

  /**
   * Notify about workflow disabled
   */
  public static async notifyWorkflowDisabled(
    workflowName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.sendDefault(
      'Workflow Disabled',
      `Workflow "${workflowName}" has been disabled in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.WARNING],
    );
  }

  /**
   * Notify about workflow deleted - LOW priority
   */
  public static async notifyWorkflowDeleted(
    workflowName: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.send({
      title: 'Workflow Deleted',
      message: `Workflow "${workflowName}" was deleted from workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.INFO],
    });
  }

  /**
   * Notify about workflow execution failed
   */
  public static async notifyWorkflowExecutionFailed(
    workflowName: string,
    workspaceName: string,
    workspaceId: string,
    contactEmail: string,
    error: string,
  ): Promise<void> {
    await this.sendHigh(
      'Workflow Execution Failed',
      `Workflow "${workflowName}" failed for contact ${contactEmail} in workspace "${workspaceName}" (${workspaceId}). Error: ${error}`,
      [NtfyTag.ERROR, NtfyTag.WARNING],
    );
  }

  /**
   * Notify about domain added
   */
  public static async notifyDomainAdded(domain: string, workspaceName: string, workspaceId: string): Promise<void> {
    await this.sendDefault(
      'Domain Added',
      `Domain "${domain}" added for verification in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.INFO],
    );
  }

  // ===== Domain verification notifications =====

  /**
   * Notify about domain verified
   */
  public static async notifyDomainVerified(domain: string, workspaceName: string, workspaceId: string): Promise<void> {
    await this.sendDefault(
      'Domain Verified',
      `Domain "${domain}" is now verified and ready for use in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.SUCCESS, NtfyTag.SHIELD],
    );
  }

  /**
   * Notify about domain verification failed
   */
  public static async notifyDomainVerificationFailed(
    domain: string,
    workspaceName: string,
    workspaceId: string,
  ): Promise<void> {
    await this.sendHigh(
      'Domain Verification Failed',
      `Domain "${domain}" failed verification in workspace "${workspaceName}" (${workspaceId}). Email sending may be affected.`,
      [NtfyTag.WARNING, NtfyTag.SHIELD],
    );
  }

  /**
   * Notify about domain removed
   */
  public static async notifyDomainRemoved(domain: string, workspaceName: string, workspaceId: string): Promise<void> {
    await this.sendInfo(
      'Domain Removed',
      `Domain "${domain}" was removed from workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.INFO],
    );
  }

  /**
   * Notify about billing limit approaching (80% threshold)
   */
  public static async notifyBillingLimitApproaching(
    workspaceName: string,
    workspaceId: string,
    usage: number,
    limit: number,
    percentage: number,
    sourceType: string,
  ): Promise<void> {
    // Import redis at runtime to avoid circular dependencies
    const {redis} = await import('../database/redis.js');

    const cacheKey = `ntfy:billing:warning:${workspaceId}:${sourceType}`;
    const ttl = 86400; // 24 hours

    // Use SETNX to atomically check and set the flag (prevents race conditions)
    const wasSet = await redis.set(cacheKey, '1', 'EX', ttl, 'NX');
    if (!wasSet) {
      return;
    }

    await this.sendDefault(
      'Billing Limit Warning',
      `Email usage at ${Math.round(percentage)}% (${usage}/${limit}) for ${sourceType} in workspace "${workspaceName}" (${workspaceId})`,
      [NtfyTag.WARNING, NtfyTag.MONEY, NtfyTag.CHART],
    );
  }

  // ===== Billing and usage limit notifications =====

  /**
   * Notify about billing limit exceeded - MAX priority (blocks operations)
   */
  public static async notifyBillingLimitExceeded(
    workspaceName: string,
    workspaceId: string,
    usage: number,
    limit: number,
    sourceType: string,
  ): Promise<void> {
    // Import redis at runtime to avoid circular dependencies
    const {redis} = await import('../database/redis.js');

    const cacheKey = `ntfy:billing:exceeded:${workspaceId}:${sourceType}`;
    const ttl = 86400; // 24 hours

    // Use SETNX to atomically check and set the flag (prevents race conditions)
    const wasSet = await redis.set(cacheKey, '1', 'EX', ttl, 'NX');
    if (!wasSet) {
      return;
    }

    await this.sendUrgent(
      'Billing Limit Exceeded',
      `Email usage limit reached (${usage}/${limit}) for ${sourceType} in workspace "${workspaceName}" (${workspaceId}). Further emails are blocked.`,
      [NtfyTag.ERROR, NtfyTag.MONEY, NtfyTag.SKULL],
    );
  }

  /**
   * Notify about API keys regenerated
   */
  public static async notifyApiKeysRegenerated(workspaceName: string, workspaceId: string, userId: string): Promise<void> {
    await this.sendHigh(
      'API Keys Regenerated',
      `API keys for workspace "${workspaceName}" (${workspaceId}) were regenerated by user ${userId}`,
      [NtfyTag.SHIELD, NtfyTag.WARNING],
    );
  }

  // ===== API key notifications =====

  /**
   * Notify about contact import started - MIN priority (routine, high volume)
   */
  public static async notifyContactImportStarted(
    workspaceName: string,
    workspaceId: string,
    filename: string,
    totalRows: number,
  ): Promise<void> {
    await this.send({
      title: 'Contact Import Started',
      message: `Importing ${totalRows} contacts from "${filename}" into workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.MIN,
      tags: [NtfyTag.ROCKET],
    });
  }

  // ===== Contact import notifications =====

  /**
   * Notify about contact import completed
   */
  public static async notifyContactImportCompleted(
    workspaceName: string,
    workspaceId: string,
    filename: string,
    successCount: number,
    createdCount: number,
    updatedCount: number,
    failureCount: number,
  ): Promise<void> {
    await this.sendDefault(
      'Contact Import Completed',
      `Import "${filename}" completed for workspace "${workspaceName}" (${workspaceId}). Success: ${successCount} (${createdCount} new, ${updatedCount} updated), Errors: ${failureCount}`,
      [NtfyTag.SUCCESS, NtfyTag.CHART],
    );
  }

  /**
   * Notify about contact import failed
   */
  public static async notifyContactImportFailed(
    workspaceName: string,
    workspaceId: string,
    filename: string,
    error: string,
  ): Promise<void> {
    await this.sendHigh(
      'Contact Import Failed',
      `Contact import "${filename}" failed for workspace "${workspaceName}" (${workspaceId}). Error: ${error}`,
      [NtfyTag.ERROR],
    );
  }

  /**
   * Notify about segment created - MIN priority
   */
  public static async notifySegmentCreated(segmentName: string, workspaceName: string, workspaceId: string): Promise<void> {
    await this.send({
      title: 'Segment Created',
      message: `Segment "${segmentName}" created in workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.MIN,
      tags: [NtfyTag.INFO],
    });
  }

  // ===== Segment notifications =====

  /**
   * Notify about segment membership computed - LOW priority
   */
  public static async notifySegmentMembershipComputed(
    segmentName: string,
    workspaceName: string,
    workspaceId: string,
    memberCount: number,
    added?: number,
    removed?: number,
  ): Promise<void> {
    let message = `Segment "${segmentName}" in workspace "${workspaceName}" (${workspaceId}) now has ${memberCount} members`;

    if (added !== undefined && removed !== undefined) {
      const changes: string[] = [];
      if (added > 0) changes.push(`+${added} added`);
      if (removed > 0) changes.push(`-${removed} removed`);
      if (changes.length > 0) {
        message += ` (${changes.join(', ')})`;
      }
    }

    await this.send({
      title: 'Segment Membership Updated',
      message,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.CHART],
    });
  }

  /**
   * Notify about bundled segment membership updates - LOW priority
   * Used when multiple segments are updated in a single processing cycle
   */
  public static async notifySegmentMembershipBundled(
    workspaceName: string,
    workspaceId: string,
    segmentCount: number,
    totalAdded: number,
    totalRemoved: number,
  ): Promise<void> {
    const changes: string[] = [];
    if (totalAdded > 0) changes.push(`+${totalAdded} added`);
    if (totalRemoved > 0) changes.push(`-${totalRemoved} removed`);

    const changesText = changes.length > 0 ? ` (${changes.join(', ')})` : '';
    const message = `${segmentCount} segment${segmentCount > 1 ? 's' : ''} updated in workspace "${workspaceName}" (${workspaceId})${changesText}`;

    await this.send({
      title: 'Segment Memberships Updated',
      message,
      priority: NtfyPriority.LOW,
      tags: [NtfyTag.CHART],
    });
  }

  /**
   * Notify about segment deleted - MIN priority
   */
  public static async notifySegmentDeleted(segmentName: string, workspaceName: string, workspaceId: string): Promise<void> {
    await this.send({
      title: 'Segment Deleted',
      message: `Segment "${segmentName}" was deleted from workspace "${workspaceName}" (${workspaceId})`,
      priority: NtfyPriority.MIN,
      tags: [NtfyTag.INFO],
    });
  }

  public static async notifyEarlyFraudWarning(
    chargeId: string,
    fraudType: string,
    cardFingerprint: string | null,
    customerEmail: string | null,
  ): Promise<void> {
    const details = [
      `Charge: ${chargeId}`,
      `Fraud type: ${fraudType}`,
      cardFingerprint ? `Card fingerprint: ${cardFingerprint}` : null,
      customerEmail ? `Customer: ${customerEmail}` : null,
    ]
      .filter(Boolean)
      .join(' | ');

    await this.sendUrgent('Stripe Early Fraud Warning', `Refunded and blocklisted. ${details}`, [
      NtfyTag.SHIELD,
      NtfyTag.MONEY,
      NtfyTag.SKULL,
    ]);
  }

  /**
   * Initialize the ntfy service with the configured URL
   */
  private static initialize(): void {
    if (this.isConfigured) {
      return;
    }

    this.ntfyUrl = process.env.NTFY_URL || null;
    this.isConfigured = true;

    if (!this.ntfyUrl) {
      signale.warn('[NTFY] NTFY_URL not configured - notifications will be skipped');
    } else {
      signale.info(`[NTFY] Initialized with URL: ${this.ntfyUrl}`);
    }
  }
}
