import {
  INSTAGRAM_TRIGGER_SOURCES,
  INSTAGRAM_WORKFLOW_WAIT_EVENTS,
  type InstagramDmStepConfig,
  type InstagramFollowGateStepConfig,
  type InstagramFollowUpDelayStepConfig,
  type InstagramMessageTrigger,
  type InstagramMessageTriggerMetadata,
  type InstagramPublicReplyStepConfig,
  type InstagramWaitForEventStepConfig,
  type InstagramWorkflowStepType,
  type InstagramWorkflowTriggerConfig,
} from '@plunk/types';
import {z} from 'zod';

const MAX_MESSAGE_LENGTH = 1000;
const MAX_TEMPLATE_TEXT_LENGTH = 640;
const MAX_BUTTON_LABEL_LENGTH = 20;

const keywords = z.array(z.string().trim().min(1).max(50)).min(1).max(10);
const keywordMatch = z.discriminatedUnion('mode', [
  z.object({mode: z.literal('WHOLE_WORD'), keywords}).strict(),
  z.object({mode: z.literal('PARTIAL'), keywords}).strict(),
  z.object({mode: z.literal('ANY_TEXT')}).strict(),
]);

const commentScope = z.discriminatedUnion('type', [
  z.object({type: z.literal('POST'), mediaId: z.string().regex(/^[1-9]\d*$/)}).strict(),
  z.object({type: z.literal('ANY')}).strict(),
  z.object({type: z.literal('NEXT_REEL')}).strict(),
]);

const trigger = z
  .object({
    socialAccountId: z.string().uuid(),
    sources: z.array(z.enum(INSTAGRAM_TRIGGER_SOURCES)).min(1).max(INSTAGRAM_TRIGGER_SOURCES.length),
    commentScope: commentScope.optional(),
    match: keywordMatch,
  })
  .strict()
  .superRefine(({sources, commentScope}, ctx) => {
    if (new Set(sources).size !== sources.length) {
      ctx.addIssue({code: z.ZodIssueCode.custom, path: ['sources'], message: 'Select each source only once'});
    }
    if (sources.includes('COMMENT') !== (commentScope !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commentScope'],
        message: 'Select a comment scope when comments are enabled',
      });
    }
  }) satisfies z.ZodType<InstagramWorkflowTriggerConfig>;

const label = z.string().trim().min(1).max(MAX_BUTTON_LABEL_LENGTH);
const button = z.object({label}).strict();
const link = z
  .object({
    label,
    url: z
      .string()
      .trim()
      .url()
      .regex(/^https?:\/\//i, 'Use an HTTP or HTTPS URL'),
  })
  .strict();
function messageText(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine(value => value.trim().length > 0, 'Enter message text');
}

const text = messageText(MAX_MESSAGE_LENGTH);

const dm = z
  .object({text, button: button.optional(), links: z.array(link).max(2).optional()})
  .strict()
  .superRefine(({text, button, links}, ctx) => {
    if (button && links?.length) {
      ctx.addIssue({code: z.ZodIssueCode.custom, path: ['links'], message: 'Choose a postback button or link buttons'});
    }
    if ((button || links?.length) && text.length > MAX_TEMPLATE_TEXT_LENGTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: `Button template text cannot exceed ${MAX_TEMPLATE_TEXT_LENGTH} characters`,
      });
    }
  }) satisfies z.ZodType<InstagramDmStepConfig>;

const publicReply = z
  .object({variations: z.array(text).min(1).max(10)})
  .strict() satisfies z.ZodType<InstagramPublicReplyStepConfig>;

const followGate = z
  .object({
    text: messageText(MAX_TEMPLATE_TEXT_LENGTH),
    button,
  })
  .strict() satisfies z.ZodType<InstagramFollowGateStepConfig>;

const waitForEvent = z
  .object({
    scope: z.literal('instagram'),
    eventName: z.enum(INSTAGRAM_WORKFLOW_WAIT_EVENTS),
    timeout: z.number().nonnegative().max(31_536_000).optional(),
  })
  .strict() satisfies z.ZodType<InstagramWaitForEventStepConfig>;

const followUpDelay = z
  .object({
    mode: z.literal('duration'),
    amount: z.number().int().min(0).max(1440),
    unit: z.literal('minutes'),
  })
  .strict() satisfies z.ZodType<InstagramFollowUpDelayStepConfig>;

const stepName = z.string().trim().min(1).max(100);
const draftStep = z.discriminatedUnion('type', [
  z.object({type: z.literal('INSTAGRAM_DM'), name: stepName, config: dm}),
  z.object({type: z.literal('INSTAGRAM_PUBLIC_REPLY'), name: stepName, config: publicReply}),
  z.object({type: z.literal('INSTAGRAM_FOLLOW_GATE'), name: stepName, config: followGate}),
  z.object({type: z.literal('WAIT_FOR_EVENT'), name: stepName, config: waitForEvent}),
  z.object({type: z.literal('DELAY'), name: stepName, config: followUpDelay}),
]);
const draft = z.object({
  name: z.string().trim().min(1).max(100),
  triggerConfig: trigger,
  // The guided builder submits steps in transition order, after the trigger.
  steps: z.array(draftStep).min(1).max(7),
}).strict();

export type InstagramWorkflowDraft = z.infer<typeof draft>;

export const InstagramWorkflowSchemas = {trigger, dm, publicReply, followGate, waitForEvent, followUpDelay, draft} as const;

export const InstagramWorkflowStepConfigSchemas = {
  INSTAGRAM_DM: dm,
  INSTAGRAM_PUBLIC_REPLY: publicReply,
  INSTAGRAM_FOLLOW_GATE: followGate,
} satisfies Record<InstagramWorkflowStepType, z.ZodType>;

/** Keep the entry key stable if the same mid is received with and without Story metadata. */
export function getInstagramMessageTrigger(message: InstagramMessageTriggerMetadata): InstagramMessageTrigger {
  const story = message.reply_to?.story;
  return {
    source: story?.id || story?.url ? 'STORY_REPLY' : 'DM',
    sourceEventKey: `message:${message.mid}`,
  };
}
