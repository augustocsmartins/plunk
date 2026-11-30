/**
 * Workflow queue job data types
 */

/**
 * Job data for executing a workflow step
 * Used by: workflowQueue worker
 */
export interface WorkflowStepJobData {
  executionId: string;
  stepId: string;
  type?: 'process-step' | 'timeout' | 'delay-end' | 'instagram-read-fallback' | 'instagram-follow-recheck'; // Job type for different handling
  stepExecutionId?: string; // For timeout jobs, reference to the step execution
  attempt?: number; // Instagram follow rechecks: which recheck this job is
}
