import {CampaignStatus, WorkflowExecutionStatus} from '@plunk/db';
import {beforeEach, describe, expect, it} from 'vitest';

import {QueueService, scheduledQueue} from '../QueueService';
import {factories, getPrismaClient} from '../../../../../test/helpers';

/**
 * Disabling a workspace stops everything it had planned, for good: re-enabling it must not resume a
 * workflow or send a scheduled campaign, since the reason it was disabled (usually its bounce rate)
 * would just disable it again. Only removing the queued jobs used to leave executions WAITING forever.
 */
describe('QueueService - cancelAllWorkspaceJobs', () => {
  const prisma = getPrismaClient();
  let workspaceId: string;
  let otherWorkspaceId: string;

  beforeEach(async () => {
    workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
    otherWorkspaceId = (await factories.createUserWithWorkspace()).workspace.id;
  });

  async function createExecution(forWorkspaceId: string, status: WorkflowExecutionStatus) {
    const workflow = await factories.createWorkflow({workspaceId: forWorkspaceId});
    const contact = await factories.createContact({workspaceId: forWorkspaceId});
    return prisma.workflowExecution.create({data: {workflowId: workflow.id, contactId: contact.id, status}});
  }

  const statusOf = async (executionId: string) =>
    prisma.workflowExecution.findUniqueOrThrow({where: {id: executionId}});

  it('cancels every workflow execution still in progress', async () => {
    const waiting = await createExecution(workspaceId, WorkflowExecutionStatus.WAITING);
    const running = await createExecution(workspaceId, WorkflowExecutionStatus.RUNNING);

    await QueueService.cancelAllWorkspaceJobs(workspaceId);

    for (const execution of [waiting, running]) {
      const after = await statusOf(execution.id);
      expect(after.status).toBe(WorkflowExecutionStatus.CANCELLED);
      expect(after.exitReason).toBe('Workspace disabled');
      expect(after.completedAt).not.toBeNull();
    }
  });

  it('leaves finished executions and other workspaces alone', async () => {
    const completed = await createExecution(workspaceId, WorkflowExecutionStatus.COMPLETED);
    const elsewhere = await createExecution(otherWorkspaceId, WorkflowExecutionStatus.WAITING);

    await QueueService.cancelAllWorkspaceJobs(workspaceId);

    expect((await statusOf(completed.id)).status).toBe(WorkflowExecutionStatus.COMPLETED);
    expect((await statusOf(elsewhere.id)).status).toBe(WorkflowExecutionStatus.WAITING);
  });

  it('cancels scheduled campaigns and removes their jobs', async () => {
    const scheduledFor = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const scheduled = await factories.createScheduledCampaign(workspaceId, scheduledFor, {status: CampaignStatus.SCHEDULED});
    await QueueService.scheduleCampaign(scheduled.id, scheduledFor);
    const draft = await factories.createCampaign({workspaceId});
    const elsewhere = await factories.createScheduledCampaign(otherWorkspaceId, scheduledFor, {
      status: CampaignStatus.SCHEDULED,
    });

    await QueueService.cancelAllWorkspaceJobs(workspaceId);

    const statusOfCampaign = async (id: string) => (await prisma.campaign.findUniqueOrThrow({where: {id}})).status;
    expect(await statusOfCampaign(scheduled.id)).toBe(CampaignStatus.CANCELLED);
    expect(await scheduledQueue.getJob(`scheduled-campaign-${scheduled.id}`)).toBeUndefined();
    expect(await statusOfCampaign(draft.id)).toBe(CampaignStatus.DRAFT);
    expect(await statusOfCampaign(elsewhere.id)).toBe(CampaignStatus.SCHEDULED);
  });
});
