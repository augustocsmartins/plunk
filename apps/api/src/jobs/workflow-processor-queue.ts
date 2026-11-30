/**
 * Background Job: Workflow Queue Processor
 * Processes workflow steps from the queue (for delayed steps)
 */

import type {WorkflowStepJobData} from '@plunk/types';
import {type Job, Worker} from 'bullmq';
import signale from 'signale';

import {workflowQueue} from '../services/QueueService.js';
import {WorkflowExecutionService} from '../services/WorkflowExecutionService.js';
import {processInstagramWorkflowJob} from '../services/social/InstagramWorkflowSignals.js';
import {registerInstagramWorkflowSteps} from '../services/social/InstagramWorkflowSteps.js';

export function createWorkflowWorker() {
  // Runs without a contact (Instagram) execute their steps through this runner
  registerInstagramWorkflowSteps();

  const worker = new Worker<WorkflowStepJobData>(
    workflowQueue.name,
    async (job: Job<WorkflowStepJobData>) => {
      const {executionId, stepId, type, stepExecutionId} = job.data;

      if (type === 'timeout') {
        // Handle timeout for WAIT_FOR_EVENT steps
        if (!stepExecutionId) {
          throw new Error('stepExecutionId is required for timeout jobs');
        }

        await WorkflowExecutionService.processTimeout(executionId, stepId, stepExecutionId);
      } else if (type === 'instagram-read-fallback' || type === 'instagram-follow-recheck') {
        if (!stepExecutionId) {
          throw new Error('stepExecutionId is required for Instagram workflow jobs');
        }

        await processInstagramWorkflowJob({type, executionId, stepId, stepExecutionId, attempt: job.data.attempt});
      } else if (type === 'delay-end') {
        // Complete an execution whose DELAY step was the last step
        await WorkflowExecutionService.processDelayEnd(executionId, stepId);
      } else {
        // Handle regular step execution
        await WorkflowExecutionService.processStepExecution(executionId, stepId);
      }
    },
    {
      connection: workflowQueue.opts.connection,
      concurrency: 10, // Process up to 10 workflow steps concurrently
    },
  );

  worker.on('completed', job => {
    signale.info(`[WORKFLOW-PROCESSOR] Job ${job.id} completed`);
  });

  worker.on('failed', (job, err) => {
    signale.error(`[WORKFLOW-PROCESSOR] Job ${job?.id} failed:`, err.message);
  });

  worker.on('error', err => {
    signale.error('[WORKFLOW-PROCESSOR] Worker error:', err);
  });

  return worker;
}
