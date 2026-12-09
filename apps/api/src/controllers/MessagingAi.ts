import {Controller, Middleware, Post} from '@overnightjs/core';
import type {NextFunction, Request, Response} from 'express';

import {BadRequest, NotAllowed} from '../exceptions/index.js';
import {isAuthenticated} from '../middleware/auth.js';
import {aiInboxRateLimit, aiMessagingRateLimit} from '../middleware/rateLimit.js';
import {requireWorkspaceMember} from '../middleware/workspaceMember.js';
import {AI_MESSAGES, failWith, fieldError, requireAiAllowed, requireAiConfigured} from '../services/ai/AiErrors.js';
import {parseAutomationRequest, suggestAutomationVariations} from '../services/ai/AutomationVariations.js';
import {suggestInboxReply} from '../services/ai/InboxReply.js';
import {parseMessageRequest, suggestMessage} from '../services/ai/MessageAssistant.js';
import {InstagramInboxService} from '../services/social/InstagramInboxService.js';
import {CatchAsync} from '../utils/asyncHandler.js';
import {conversationSchema} from './InstagramInbox.js';
import {requestLocale} from './PostAi.js';

export const bodyOf = (req: Request): Record<string, unknown> => (req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

/** Suggestions for an e-mail or a WhatsApp message (`POST ai/email`, `ai/whatsapp`); shared with the key-only routes. */
export async function respondMessage(channel: 'email' | 'whatsapp', workspaceId: string, req: Request, res: Response) {
  requireAiConfigured();
  const request = parseMessageRequest(bodyOf(req));
  await requireAiAllowed(workspaceId);
  return res.json({success: true, data: {suggestions: await suggestMessage(channel, request, requestLocale(req))}});
}

/** Variations of an automation DM or public reply (`POST ai/automations/variations`); shared with the key-only route. */
export async function respondAutomation(workspaceId: string, req: Request, res: Response) {
  requireAiConfigured();
  const request = parseAutomationRequest(bodyOf(req));
  await requireAiAllowed(workspaceId);
  return res.json({success: true, data: {suggestions: await suggestAutomationVariations(request, requestLocale(req))}});
}

/**
 * AI suggestions for e-mail, WhatsApp, automations and the inbox (stage 6, H1; design 5.2). They only suggest: nothing is
 * saved or sent here, the person applies a suggestion in the editor. Contact data is stripped from every prompt; the inbox
 * reply is the one exception and needs `confirm_share: true` on every request. The e-mail, WhatsApp and automation routes are also reachable by API key (stage 6, J1); the inbox route is reachable by key for reading, but suggesting a reply is refused (403) for a user API key,
 * because design 5.2 has the person attending trigger it each time. Every member may use them.
 */
@Controller('workspaces')
export class MessagingAi {
  @Post(':workspaceId/ai/email')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiMessagingRateLimit])
  @CatchAsync
  public async email(req: Request, res: Response, _next: NextFunction) {
    return this.message('email', req, res);
  }

  @Post(':workspaceId/ai/whatsapp')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiMessagingRateLimit])
  @CatchAsync
  public async whatsapp(req: Request, res: Response, _next: NextFunction) {
    return this.message('whatsapp', req, res);
  }

  @Post(':workspaceId/ai/automations/variations')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiMessagingRateLimit])
  @CatchAsync
  public async automations(req: Request, res: Response, _next: NextFunction) {
    return respondAutomation(req.params.workspaceId as string, req, res);
  }

  @Post(':workspaceId/social-channels/:accountId/inbox/:conversationId/ai/suggest-reply')
  @Middleware([isAuthenticated, requireWorkspaceMember, aiInboxRateLimit])
  @CatchAsync
  public async inboxReply(req: Request, res: Response, _next: NextFunction) {
    if (res.locals.auth?.apiKeyId) throw new NotAllowed('The inbox reply suggestion needs a signed-in person; an API key cannot trigger it.');
    requireAiConfigured();
    if (bodyOf(req).confirm_share !== true) failWith([fieldError('confirm_share', AI_MESSAGES.confirmShare, 'validation.accepted')]);
    const id = conversationSchema.safeParse(req.params.conversationId);
    if (!id.success) throw new BadRequest('Invalid Instagram conversation ID');
    const workspaceId = req.params.workspaceId as string;
    await requireAiAllowed(workspaceId);
    const thread = await InstagramInboxService.detail({workspaceId, socialAccountId: req.params.accountId as string}, id.data);
    return res.json({success: true, data: {suggestions: await suggestInboxReply(thread.messages, requestLocale(req))}});
  }

  private async message(channel: 'email' | 'whatsapp', req: Request, res: Response) {
    return respondMessage(channel, req.params.workspaceId as string, req, res);
  }
}
