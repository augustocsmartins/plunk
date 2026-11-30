import {beforeEach, afterEach, describe, expect, it, vi} from 'vitest';
import {WorkflowExecutionStatus} from '@plunk/db';
import {WorkflowVersionService} from '../WorkflowVersionService';
import {WorkflowService} from '../WorkflowService';
import {WorkflowEntryService} from '../WorkflowEntryService';
import {WorkflowExecutionService} from '../WorkflowExecutionService';
import {factories, getPrismaClient} from '../../../../../test/helpers';

vi.mock('../../database/redis', () => ({
  redis: {defineCommand: vi.fn(), get: vi.fn(async () => null), set: vi.fn(async () => 'OK'), del: vi.fn(async () => 1)},
}));

describe('WorkflowVersionService', () => {
  const prisma = getPrismaClient();
  let workspaceId: string;
  let accountId: string;

  const dm = (text: string) => ({text});

  async function instagramWorkflow() {
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId,
        name: 'ig',
        triggerType: 'INSTAGRAM',
        triggerConfig: {socialAccountId: accountId, sources: ['DM'], match: {mode: 'ANY_TEXT'}},
      },
    });
    const trigger = await prisma.workflowStep.create({
      data: {workflowId: workflow.id, type: 'TRIGGER', name: 'Trigger', position: {x: 0, y: 0}, config: {}},
    });
    return {workflow, trigger};
  }

  /** TRIGGER -> DM one -> DM two */
  async function chain() {
    const {workflow, trigger} = await instagramWorkflow();
    const one = await WorkflowService.addStep(workspaceId, workflow.id, {
      type: 'INSTAGRAM_DM',
      name: 'one',
      position: {x: 0, y: 1},
      config: dm('first'),
    });
    const two = await WorkflowService.addStep(workspaceId, workflow.id, {
      type: 'INSTAGRAM_DM',
      name: 'two',
      position: {x: 0, y: 2},
      config: dm('second'),
    });
    return {workflow, trigger, one, two};
  }

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    const account = await prisma.socialAccount.create({
      data: {workspaceId, platform: 'instagram', platformUserId: `ig${Math.random()}`.slice(0, 18)},
    });
    accountId = account.id;
  });

  afterEach(() => {
    WorkflowVersionService.clearPublishHooks();
    WorkflowExecutionService.contactlessStepRunner = null;
  });

  describe('guided Instagram drafts', () => {
    const draft = (socialAccountId: string, text: string) => ({
      name: 'Comment LINK',
      triggerConfig: {
        socialAccountId,
        sources: ['COMMENT' as const],
        commentScope: {type: 'NEXT_REEL' as const},
        match: {mode: 'WHOLE_WORD' as const, keywords: ['LINK']},
      },
      steps: [{type: 'INSTAGRAM_DM' as const, name: 'Link message', config: {text}}],
    });

    it('stores one graph, edits the draft and keeps the published version unchanged', async () => {
      const workflow = await WorkflowVersionService.saveInstagramDraft(workspaceId, draft(accountId, 'Original'));
      const first = await WorkflowService.get(workspaceId, workflow.id);
      expect(first.enabled).toBe(false);
      const trigger = first.steps.find(step => step.type === 'TRIGGER');
      expect(trigger?.outgoingTransitions).toHaveLength(1);
      const version = await WorkflowVersionService.publish(workspaceId, workflow.id);

      await WorkflowVersionService.saveInstagramDraft(workspaceId, draft(accountId, 'Edited'), workflow.id);
      const edited = await WorkflowService.get(workspaceId, workflow.id);
      expect(edited.publishedVersionId).toBe(version.id);
      expect(edited.steps.find(step => step.type === 'INSTAGRAM_DM')?.config).toEqual({text: 'Edited'});
      expect(await prisma.workflowStep.findFirst({where: {workflowVersionId: version.id, type: 'INSTAGRAM_DM'}}))
        .toMatchObject({config: {text: 'Original'}});

      const copy = await WorkflowService.duplicate(workspaceId, workflow.id);
      expect(copy).toMatchObject({triggerType: 'INSTAGRAM', enabled: false, publishedVersionId: null});
    });

    it('rejects another Workspace’s account and leaves an existing draft intact', async () => {
      const other = await factories.createUserWithWorkspace();
      const workflow = await WorkflowVersionService.saveInstagramDraft(workspaceId, draft(accountId, 'Original'));
      await expect(WorkflowVersionService.saveInstagramDraft(other.workspace.id, draft(accountId, 'Invalid')))
        .rejects.toThrow();
      await expect(WorkflowVersionService.saveInstagramDraft(workspaceId, draft(other.workspace.id, 'Invalid'), workflow.id))
        .rejects.toThrow();
      const saved = await WorkflowService.get(workspaceId, workflow.id);
      expect(saved.steps.find(step => step.type === 'INSTAGRAM_DM')?.config).toEqual({text: 'Original'});
    });
  });

  describe('publish', () => {
    it('snapshots steps and transitions into immutable copies and moves the pointer', async () => {
      const {workflow, trigger, one, two} = await chain();

      const v1 = await WorkflowVersionService.publish(workspaceId, workflow.id);

      expect(v1.number).toBe(1);
      const stored = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      expect(stored.publishedVersionId).toBe(v1.id);
      expect(v1.entryConfig).toMatchObject({triggerType: 'INSTAGRAM', allowReentry: false});

      const copies = await prisma.workflowStep.findMany({
        where: {workflowVersionId: v1.id},
        include: {outgoingTransitions: true},
      });
      expect(copies.map(c => c.name).sort()).toEqual(['Trigger', 'one', 'two']);
      const drafts = [trigger.id, one.id, two.id];
      for (const copy of copies) {
        expect(drafts).not.toContain(copy.id);
        for (const t of copy.outgoingTransitions) {
          expect(copies.map(c => c.id)).toContain(t.toStepId);
        }
      }
      expect(copies.flatMap(c => c.outgoingTransitions)).toHaveLength(2);
    });

    it('numbers the next version and leaves the first untouched after the draft is edited or deleted', async () => {
      const {workflow, one, two} = await chain();
      const v1 = await WorkflowVersionService.publish(workspaceId, workflow.id);

      await WorkflowService.updateStep(workspaceId, workflow.id, one.id, {config: dm('changed')});
      await WorkflowService.deleteStep(workspaceId, workflow.id, two.id);
      const v2 = await WorkflowVersionService.publish(workspaceId, workflow.id);

      expect(v2.number).toBe(2);
      const v1Steps = await prisma.workflowStep.findMany({where: {workflowVersionId: v1.id}, });
      expect(Object.fromEntries(v1Steps.map(s => [s.name, s.config]))).toEqual({
        one: dm('first'),
        two: dm('second'),
        Trigger: {},
      });
      expect(await prisma.workflowStep.count({where: {workflowVersionId: v2.id}})).toBe(2);
    });

    it('resumes a suspended run on version 1 with its original text and transitions', async () => {
      const {workflow} = await chain();
      const v1 = await WorkflowVersionService.publish(workspaceId, workflow.id);
      const published = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      const entry = await WorkflowEntryService.enterSocial(published, {
        socialAccountId: accountId,
        networkUserId: 'u1',
        sourceEventKey: 'message:1',
      });
      expect(entry.entered).toBe(true);
      if (!entry.entered) return;
      expect(entry.execution.workflowVersionId).toBe(v1.id);

      // The draft changes and version 2 is published while the run is still to start
      const draft = await WorkflowService.get(workspaceId, workflow.id);
      const draftOne = draft.steps.find(s => s.name === 'one')!;
      await WorkflowService.updateStep(workspaceId, workflow.id, draftOne.id, {config: dm('v2 text')});
      await WorkflowService.deleteStep(workspaceId, workflow.id, draft.steps.find(s => s.name === 'two')!.id);
      await WorkflowVersionService.publish(workspaceId, workflow.id);

      const seen: unknown[] = [];
      WorkflowExecutionService.contactlessStepRunner = async step => {
        seen.push(step.config);
        return {};
      };
      await WorkflowExecutionService.processStepExecution(entry.execution.id, entry.triggerStepId);

      expect(seen).toEqual([dm('first'), dm('second')]);
      const done = await prisma.workflowExecution.findUniqueOrThrow({where: {id: entry.execution.id}});
      expect(done.status).toBe(WorkflowExecutionStatus.COMPLETED);
    });

    it('rejects a step of another version for the execution', async () => {
      const {workflow, trigger} = await chain();
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      const published = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      const entry = await WorkflowEntryService.enterSocial(published, {
        socialAccountId: accountId,
        networkUserId: 'u1',
        sourceEventKey: 'message:2',
      });
      if (!entry.entered) throw new Error('not entered');

      await expect(WorkflowExecutionService.processStepExecution(entry.execution.id, trigger.id)).rejects.toMatchObject({
        code: 404,
      });
    });

    it('serializes concurrent publishes into distinct numbers', async () => {
      const {workflow} = await chain();
      const results = await Promise.allSettled([
        WorkflowVersionService.publish(workspaceId, workflow.id),
        WorkflowVersionService.publish(workspaceId, workflow.id),
      ]);
      const ok = results.filter(r => r.status === 'fulfilled');
      expect(ok.length).toBeGreaterThanOrEqual(1);
      const numbers = (await prisma.workflowVersion.findMany({where: {workflowId: workflow.id}})).map(v => v.number);
      expect(new Set(numbers).size).toBe(numbers.length);
      expect(numbers).toHaveLength(ok.length);
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason).toMatchObject({code: 409});
      }
    });

    it('runs registered hooks in the transaction and rolls back when one throws', async () => {
      const {workflow} = await chain();
      const calls: number[] = [];
      WorkflowVersionService.registerPublishHook(async (tx, ctx) => {
        calls.push(ctx.steps.length);
        expect(await tx.workflowStep.count({where: {workflowVersionId: ctx.versionId}})).toBe(3);
      });
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      expect(calls).toEqual([3]);

      WorkflowVersionService.registerPublishHook(async () => {
        throw new Error('link hook failed');
      });
      await expect(WorkflowVersionService.publish(workspaceId, workflow.id)).rejects.toThrow('link hook failed');
      expect(await prisma.workflowVersion.count({where: {workflowId: workflow.id}})).toBe(1);
      const stored = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      expect(stored.publishedVersionId).not.toBeNull();
    });

    it('refuses non-Instagram workflows, foreign workspaces and invalid graphs', async () => {
      const email = await factories.createWorkflow({workspaceId});
      await expect(WorkflowVersionService.publish(workspaceId, email.id)).rejects.toMatchObject({code: 400});

      const {workflow} = await chain();
      const other = await factories.createUserWithWorkspace();
      await expect(WorkflowVersionService.publish(other.workspace.id, workflow.id)).rejects.toMatchObject({code: 404});

      const broken = await instagramWorkflow();
      await WorkflowService.addStep(workspaceId, broken.workflow.id, {
        type: 'INSTAGRAM_DM',
        name: 'empty',
        position: {x: 0, y: 1},
        config: {text: ''},
      });
      await expect(WorkflowVersionService.publish(workspaceId, broken.workflow.id)).rejects.toMatchObject({code: 400});
      expect(await prisma.workflowVersion.count({where: {workflowId: broken.workflow.id}})).toBe(0);
    });
  });

  describe('draft isolation', () => {
    it('reads, counts, sorts and duplicates only the draft', async () => {
      const {workflow} = await chain();
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      const email = await factories.createWorkflowWithSteps(workspaceId, Array.from({length: 4}, () => ({type: 'DELAY' as const})));

      const detail = await WorkflowService.get(workspaceId, workflow.id);
      expect(detail.steps).toHaveLength(3);
      expect(detail.steps.every(s => s.workflowVersionId === null)).toBe(true);

      const listed = await WorkflowService.list(workspaceId);
      const row = listed.data.find(w => w.id === workflow.id) as unknown as {_count: {steps: number}};
      expect(row._count.steps).toBe(3);

      // 3 draft steps sort below the 5-step email workflow, though 9 copies exist
      const asc = await WorkflowService.list(workspaceId, 1, 20, undefined, {field: 'steps', direction: 'asc'});
      expect(asc.data.map(w => w.id)).toEqual([workflow.id, email.workflow.id]);

      const copy = await WorkflowService.duplicate(workspaceId, workflow.id);
      expect(await prisma.workflowStep.count({where: {workflowId: copy.id}})).toBe(3);
      expect(await prisma.workflowTransition.count({where: {fromStep: {workflowId: copy.id}}})).toBe(2);
      expect(copy.publishedVersionId).toBeNull();
    });

    it('does not let the editing routes touch a published copy', async () => {
      const {workflow} = await chain();
      const v1 = await WorkflowVersionService.publish(workspaceId, workflow.id);
      const [copy] = await prisma.workflowStep.findMany({where: {workflowVersionId: v1.id, name: 'one'}});

      await expect(WorkflowService.updateStep(workspaceId, workflow.id, copy!.id, {name: 'x'})).rejects.toMatchObject({code: 404});
      await expect(WorkflowService.deleteStep(workspaceId, workflow.id, copy!.id)).rejects.toMatchObject({code: 404});
      await expect(WorkflowService.spliceStep(workspaceId, workflow.id, copy!.id)).rejects.toMatchObject({code: 404});
      const [transition] = await prisma.workflowTransition.findMany({where: {fromStep: {workflowVersionId: v1.id}}});
      await expect(WorkflowService.deleteTransition(workspaceId, workflow.id, transition!.id)).rejects.toMatchObject({code: 404});
    });

    it('allows draft edits while the workflow is enabled with running executions', async () => {
      const {workflow, one} = await chain();
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      await WorkflowService.update(workspaceId, workflow.id, {enabled: true});
      const published = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      await WorkflowEntryService.enterSocial(published, {socialAccountId: accountId, networkUserId: 'u', sourceEventKey: 'k'});

      await expect(
        WorkflowService.updateStep(workspaceId, workflow.id, one.id, {config: dm('edited')}),
      ).resolves.toMatchObject({config: dm('edited')});
    });
  });

  describe('generic routes', () => {
    it('bars steps that need a contact and manual starts in an Instagram workflow', async () => {
      const {workflow} = await instagramWorkflow();
      for (const type of ['SEND_EMAIL', 'SEND_WHATSAPP', 'UPDATE_CONTACT', 'CONDITION', 'WEBHOOK'] as const) {
        await expect(
          WorkflowService.addStep(workspaceId, workflow.id, {type, name: type, position: {x: 0, y: 0}, config: {}}),
        ).rejects.toMatchObject({code: 400});
      }
      await expect(
        WorkflowService.addStep(workspaceId, workflow.id, {type: 'EXIT', name: 'out', position: {x: 0, y: 0}, config: {}}),
      ).resolves.toBeDefined();

      await WorkflowVersionService.publish(workspaceId, workflow.id);
      await WorkflowService.update(workspaceId, workflow.id, {enabled: true});
      const contact = await factories.createContact({workspaceId});
      await expect(WorkflowService.startExecution(workspaceId, workflow.id, contact.id)).rejects.toMatchObject({code: 400});
    });

    it('keeps Instagram steps out of email workflows and the trigger type fixed', async () => {
      const email = await factories.createWorkflow({workspaceId});
      await expect(
        WorkflowService.addStep(workspaceId, email.id, {type: 'INSTAGRAM_DM', name: 'dm', position: {x: 0, y: 0}, config: dm('x')}),
      ).rejects.toMatchObject({code: 400});
      await expect(WorkflowService.update(workspaceId, email.id, {triggerType: 'INSTAGRAM'})).rejects.toMatchObject({code: 400});

      const {workflow} = await instagramWorkflow();
      await expect(WorkflowService.update(workspaceId, workflow.id, {triggerType: 'EVENT'})).rejects.toMatchObject({code: 400});
      await expect(WorkflowService.update(workspaceId, workflow.id, {enabled: true})).rejects.toMatchObject({code: 400});
    });
  });

  describe('executions without a contact', () => {
    async function enter(key: string) {
      const {workflow} = await chain();
      await WorkflowVersionService.publish(workspaceId, workflow.id);
      const published = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
      const entry = await WorkflowEntryService.enterSocial(published, {
        socialAccountId: accountId,
        networkUserId: 'u1',
        networkUsername: 'maria',
        sourceEventKey: key,
      });
      if (!entry.entered) throw new Error('not entered');
      return {workflow, published, execution: entry.execution};
    }

    it('reserves one run per event key but lets distinct events of one person start runs', async () => {
      const {published} = await enter('comment:1');
      const input = {socialAccountId: accountId, networkUserId: 'u1', sourceEventKey: 'comment:1'};
      expect(await WorkflowEntryService.enterSocial(published, input)).toEqual({entered: false, reason: 'duplicate-event'});
      expect((await WorkflowEntryService.enterSocial(published, {...input, sourceEventKey: 'comment:2'})).entered).toBe(true);
      const [a, b] = await Promise.all([
        WorkflowEntryService.enterSocial(published, {...input, sourceEventKey: 'message:9'}),
        WorkflowEntryService.enterSocial(published, {...input, sourceEventKey: 'message:9'}),
      ]);
      expect([a.entered, b.entered].sort()).toEqual([false, true]);
    });

    it('does not start before the first publication', async () => {
      const {workflow} = await instagramWorkflow();
      const result = await WorkflowEntryService.enterSocial(workflow, {
        socialAccountId: accountId,
        networkUserId: 'u',
        sourceEventKey: 'k',
      });
      expect(result).toEqual({entered: false, reason: 'not-published'});
    });

    it('fails an Instagram step cleanly while no runner is registered', async () => {
      const {execution} = await enter('comment:5');
      const trigger = await prisma.workflowStep.findFirstOrThrow({
        where: {workflowVersionId: execution.workflowVersionId, type: 'TRIGGER'},
      });
      await expect(WorkflowExecutionService.processStepExecution(execution.id, trigger.id)).rejects.toThrow(
        'cannot run without a contact',
      );
      const failed = await prisma.workflowExecution.findUniqueOrThrow({where: {id: execution.id}});
      expect(failed.status).toBe(WorkflowExecutionStatus.FAILED);
    });

    it('shows a null contact with the social identity and version, and cancels', async () => {
      const {workflow, execution} = await enter('comment:6');

      const detail = await WorkflowService.getExecution(workspaceId, workflow.id, execution.id);
      expect(detail.contact).toBeNull();
      expect(detail).toMatchObject({networkUsername: 'maria', networkUserId: 'u1', workflowVersionId: execution.workflowVersionId});
      const listed = await WorkflowService.listExecutions(workspaceId, workflow.id);
      expect(listed.executions[0]!.contact).toBeNull();

      await WorkflowService.cancelExecution(workspaceId, workflow.id, execution.id);
      const cancelled = await prisma.workflowExecution.findUniqueOrThrow({where: {id: execution.id}});
      expect(cancelled.status).toBe(WorkflowExecutionStatus.CANCELLED);
    });

    it('is not resumed by tracked events', async () => {
      const {execution} = await enter('comment:7');
      const wait = await prisma.workflowStep.create({
        data: {
          workflowId: execution.workflowId,
          workflowVersionId: execution.workflowVersionId,
          type: 'WAIT_FOR_EVENT',
          name: 'wait',
          position: {x: 0, y: 0},
          config: {eventName: 'user.signup'},
        },
      });
      await prisma.workflowExecution.update({where: {id: execution.id}, data: {status: 'WAITING', currentStepId: wait.id}});
      const stepExecution = await prisma.workflowStepExecution.create({
        data: {executionId: execution.id, stepId: wait.id, status: 'WAITING'},
      });

      await WorkflowExecutionService.handleEvent(workspaceId, 'user.signup');

      const after = await prisma.workflowStepExecution.findUniqueOrThrow({where: {id: stepExecution.id}});
      expect(after.status).toBe('WAITING');
    });
  });
});
