import {randomUUID} from 'node:crypto';

import type {Workflow, WorkflowStep, WorkflowTransition, WorkflowVersion} from '@plunk/db';
import {Prisma} from '@plunk/db';
import {
  InstagramWorkflowSchemas,
  InstagramWorkflowStepConfigSchemas,
  type InstagramWorkflowDraft,
} from '@plunk/shared';
import {INSTAGRAM_WORKFLOW_STEP_TYPES} from '@plunk/types';

import {prisma} from '../database/prisma.js';
import {BadRequest, ConflictError, HttpException} from '../exceptions/index.js';

/** One step of the published version, next to the draft step it was copied from. */
export interface PublishedStepCopy {
  draftStepId: string;
  publishedStepId: string;
  type: WorkflowStep['type'];
  config: Prisma.JsonValue;
}

export interface WorkflowPublishContext {
  workspaceId: string;
  workflowId: string;
  versionId: string;
  versionNumber: number;
  /** The Instagram account named by the workflow trigger. */
  socialAccountId: string;
  steps: PublishedStepCopy[];
  /** Every link of the published DM steps, in step creation order, for createInstagramTrackedLinks. */
  links: Array<{publishedStepId: string; label: string; url: string}>;
}

/**
 * Runs inside the publish transaction, after the version, its step copies and transitions exist.
 * A throw rolls the whole publish back. Task 10 (tracked links) registers its function here to
 * bind the links referenced by the copied steps to the new version, e.g.
 *
 *   WorkflowVersionService.registerPublishHook((tx, c) =>
 *     createInstagramTrackedLinks(tx, {workspaceId: c.workspaceId, workflowId: c.workflowId,
 *       workflowVersionId: c.versionId, socialAccountId: c.socialAccountId, links: c.links}).then(() => undefined));
 *
 * (createInstagramTrackedLinks lives in services/social/InstagramTrackedLinkService.ts.)
 */
export type WorkflowPublishHook = (tx: Prisma.TransactionClient, context: WorkflowPublishContext) => Promise<void>;

/** Step types an Instagram workflow can hold: none of them needs a contact or an email/WhatsApp recipient. */
const SOCIAL_STEP_TYPES: ReadonlySet<string> = new Set([
  'TRIGGER',
  'DELAY',
  'WAIT_FOR_EVENT',
  'EXIT',
  ...INSTAGRAM_WORKFLOW_STEP_TYPES,
]);
const INSTAGRAM_STEP_TYPES: ReadonlySet<string> = new Set(INSTAGRAM_WORKFLOW_STEP_TYPES);

const publishHooks: WorkflowPublishHook[] = [];

type DraftStep = WorkflowStep & {outgoingTransitions: WorkflowTransition[]};

/**
 * Versions exist only for workflows with the INSTAGRAM trigger. Email, WhatsApp and manual
 * workflows keep running straight off the editable steps, with no version.
 */
export class WorkflowVersionService {
  /** Add a function to run inside every publish transaction (see {@link WorkflowPublishHook}). */
  public static registerPublishHook(hook: WorkflowPublishHook): void {
    if (!publishHooks.includes(hook)) publishHooks.push(hook);
  }

  /** Remove every registered hook (tests). */
  public static clearPublishHooks(): void {
    publishHooks.length = 0;
  }

  /** The generic step routes must not let an Instagram workflow hold a step that needs a contact. */
  public static assertStepType(workflow: Pick<Workflow, 'triggerType'>, type: string): void {
    if (workflow.triggerType === 'INSTAGRAM') {
      if (!SOCIAL_STEP_TYPES.has(type)) {
        throw new BadRequest(`Step type ${type} needs a contact and is not available in Instagram workflows`);
      }
    } else if (INSTAGRAM_STEP_TYPES.has(type)) {
      throw new BadRequest(`Step type ${type} is only available in Instagram workflows`);
    }
  }

  /** A workflow never changes between Instagram and the contact-based triggers. */
  public static assertTriggerChange(
    workflow: Pick<Workflow, 'triggerType'>,
    data: {triggerType?: Workflow['triggerType']; triggerConfig?: Prisma.JsonValue},
  ): void {
    const isInstagram = workflow.triggerType === 'INSTAGRAM';
    if (data.triggerType !== undefined && (data.triggerType === 'INSTAGRAM') !== isInstagram) {
      throw new BadRequest('A workflow cannot change between an Instagram trigger and another trigger');
    }
    if (isInstagram && data.triggerConfig !== undefined) {
      const result = InstagramWorkflowSchemas.trigger.safeParse(data.triggerConfig);
      if (!result.success) {
        throw new BadRequest(result.error.issues[0]?.message || 'Invalid Instagram trigger configuration');
      }
    }
  }

  /** Every rule the published graph must satisfy. Draft saves stay free-form; publishing is strict. */
  public static validateSocialGraph(
    workflow: Pick<Workflow, 'triggerType' | 'triggerConfig'>,
    steps: Array<Pick<WorkflowStep, 'type' | 'name' | 'config' | 'templateId'> & {outgoingTransitions?: WorkflowTransition[]}>,
  ): void {
    const trigger = InstagramWorkflowSchemas.trigger.safeParse(workflow.triggerConfig);
    if (!trigger.success) {
      throw new BadRequest(trigger.error.issues[0]?.message || 'Invalid Instagram trigger configuration');
    }
    if (steps.filter(step => step.type === 'TRIGGER').length !== 1) {
      throw new BadRequest('An Instagram workflow needs exactly one trigger step');
    }

    for (const step of steps) {
      if (!SOCIAL_STEP_TYPES.has(step.type) || step.templateId) {
        throw new BadRequest(`Step "${step.name}" needs a contact and is not available in Instagram workflows`);
      }

      const schema =
        step.type === 'INSTAGRAM_DM' || step.type === 'INSTAGRAM_PUBLIC_REPLY' || step.type === 'INSTAGRAM_FOLLOW_GATE'
          ? InstagramWorkflowStepConfigSchemas[step.type]
          : step.type === 'WAIT_FOR_EVENT'
            ? InstagramWorkflowSchemas.waitForEvent
            : step.type === 'DELAY'
              ? InstagramWorkflowSchemas.followUpDelay
              : null;
      const result = schema?.safeParse(step.config);
      if (result && !result.success) {
        throw new BadRequest(`Step "${step.name}": ${result.error.issues[0]?.message ?? 'invalid configuration'}`);
      }
      if (step.type === 'WAIT_FOR_EVENT') {
        const wait = InstagramWorkflowSchemas.waitForEvent.parse(step.config);
        const branches = new Set<string>();
        for (const {condition} of step.outgoingTransitions ?? []) {
          const branch = condition === null ? 'event'
            : (condition as {branch?: string; fallback?: boolean})?.fallback === true ? 'timeout'
            : (condition as {branch?: string})?.branch;
          if ((branch !== 'event' && branch !== 'timeout') || branches.has(branch) || (branch === 'timeout' && !wait.timeout)) {
            throw new BadRequest('Each Instagram wait can have one event branch and one timeout branch with a time limit.');
          }
          branches.add(branch);
        }
      }
    }
  }

  /** Saves the guided linear graph as a single create or edit of the Instagram draft. */
  public static async saveInstagramDraft(
    workspaceId: string,
    input: InstagramWorkflowDraft,
    workflowId?: string,
  ): Promise<Workflow> {
    const draft = InstagramWorkflowSchemas.draft.parse(input);
    return prisma.$transaction(async tx => {
      const account = await tx.socialAccount.findFirst({
        where: {
          id: draft.triggerConfig.socialAccountId,
          workspaceId,
          platform: {equals: 'INSTAGRAM', mode: 'insensitive'},
        },
        select: {id: true},
      });
      if (!account) throw new BadRequest('Select an Instagram account in this workspace');

      if (workflowId) {
        const locked = await tx.$queryRaw<{id: string}[]>`
          SELECT "id" FROM "workflows"
          WHERE "id" = ${workflowId} AND "workspaceId" = ${workspaceId} AND "triggerType" = 'INSTAGRAM'
          FOR UPDATE
        `;
        if (!locked.length) throw new HttpException(404, 'Workflow not found');
      }

      const data = {name: draft.name, triggerConfig: draft.triggerConfig};
      const workflow = workflowId
        ? await tx.workflow.update({where: {id: workflowId}, data})
        : await tx.workflow.create({data: {...data, workspaceId, triggerType: 'INSTAGRAM', enabled: false}});
      if (workflowId) {
        await tx.workflowStep.deleteMany({where: {workflowId, workflowVersionId: null}});
      }

      const steps = [
        {type: 'TRIGGER' as const, name: 'Instagram', config: draft.triggerConfig},
        ...draft.steps,
      ].map((step, index) => ({
        ...step,
        id: randomUUID(),
        workflowId: workflow.id,
        position: {x: 100, y: 100 + index * 160},
      }));
      await tx.workflowStep.createMany({data: steps});
      await tx.workflowTransition.createMany({
        data: steps.slice(1).map((step, index) => ({
          fromStepId: steps[index]!.id,
          toStepId: step.id,
        })),
      });
      return workflow;
    });
  }

  /**
   * Publish the draft of an Instagram workflow as the next version. In one transaction: a
   * consistent snapshot of the draft (a concurrent edit lands wholly before or wholly after it),
   * immutable copies of the steps with their transitions between the copies, the new published
   * pointer, and the registered hooks. Executions already running keep the version they started on.
   */
  public static async publish(workspaceId: string, workflowId: string): Promise<WorkflowVersion> {
    try {
      return await prisma.$transaction(
        async tx => {
          // Serializes concurrent publishes; the snapshot below is taken with the lock held
          const locked = await tx.$queryRaw<Array<{id: string}>>`
            SELECT "id" FROM "workflows" WHERE "id" = ${workflowId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
          if (locked.length === 0) throw new HttpException(404, 'Workflow not found');

          const workflow = await tx.workflow.findUniqueOrThrow({where: {id: workflowId}});
          if (workflow.triggerType !== 'INSTAGRAM') {
            throw new BadRequest('Only Instagram workflows have versions');
          }

          const steps: DraftStep[] = await tx.workflowStep.findMany({
            where: {workflowId, workflowVersionId: null},
            include: {outgoingTransitions: true},
            orderBy: {createdAt: 'asc'},
          });
          this.validateSocialGraph(workflow, steps);

          const last = await tx.workflowVersion.aggregate({where: {workflowId}, _max: {number: true}});
          const number = (last._max.number ?? 0) + 1;

          const version = await tx.workflowVersion.create({
            data: {
              workflowId,
              number,
              entryConfig: {
                triggerType: workflow.triggerType,
                triggerConfig: workflow.triggerConfig ?? Prisma.JsonNull,
                allowReentry: workflow.allowReentry,
                throttleWindowSeconds: workflow.throttleWindowSeconds,
                throttleKey: workflow.throttleKey,
              } as Prisma.InputJsonObject,
            },
          });

          const trigger = InstagramWorkflowSchemas.trigger.parse(workflow.triggerConfig);
          if (trigger.commentScope?.type === 'NEXT_REEL') {
            const account = await tx.socialAccount.findFirst({
              where: {id: trigger.socialAccountId, workspaceId, platform: {equals: 'INSTAGRAM', mode: 'insensitive'}},
              select: {id: true},
            });
            if (!account) throw new BadRequest('Select an Instagram account in this workspace');
            await tx.instagramNextReelBinding.create({data: {
              workflowId,
              workflowVersionId: version.id,
              socialAccountId: trigger.socialAccountId,
              armedAt: version.publishedAt,
            }});
          }

          const copies = new Map<string, PublishedStepCopy>();
          for (const step of steps) {
            const created = await tx.workflowStep.create({
              data: {
                workflowId,
                workflowVersionId: version.id,
                type: step.type,
                name: step.name,
                position: step.position as Prisma.InputJsonValue,
                config: step.config as Prisma.InputJsonValue,
                templateId: step.templateId,
              },
            });
            copies.set(step.id, {
              draftStepId: step.id,
              publishedStepId: created.id,
              type: step.type,
              config: step.config,
            });
          }

          for (const step of steps) {
            for (const transition of step.outgoingTransitions) {
              const from = copies.get(transition.fromStepId);
              const to = copies.get(transition.toStepId);
              if (!from || !to) continue; // a transition always joins two draft steps of this workflow
              await tx.workflowTransition.create({
                data: {
                  fromStepId: from.publishedStepId,
                  toStepId: to.publishedStepId,
                  condition:
                    transition.condition === null ? Prisma.JsonNull : (transition.condition as Prisma.InputJsonValue),
                  priority: transition.priority,
                },
              });
            }
          }

          await tx.workflow.update({where: {id: workflowId}, data: {publishedVersionId: version.id}});

          const context: WorkflowPublishContext = {
            workspaceId,
            workflowId,
            versionId: version.id,
            versionNumber: number,
            socialAccountId: trigger.socialAccountId,
            steps: [...copies.values()],
            links: [...copies.values()].flatMap(copy => {
              const links = (copy.config as {links?: Array<{label: string; url: string}>} | null)?.links;
              return copy.type === 'INSTAGRAM_DM' && Array.isArray(links)
                ? links.map(({label, url}) => ({publishedStepId: copy.publishedStepId, label, url}))
                : [];
            }),
          };
          for (const hook of publishHooks) await hook(tx, context);

          return version;
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000},
      );
    } catch (error) {
      // 40001 under RepeatableRead: the draft or the pointer changed while this publish was waiting
      const serialization =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (['P2034', 'P2002'].includes(error.code) || /40001|could not serialize/i.test(`${error.message} ${JSON.stringify(error.meta ?? {})}`));
      if (serialization) {
        throw new ConflictError('The workflow changed while publishing. Try again.');
      }
      throw error;
    }
  }
}
