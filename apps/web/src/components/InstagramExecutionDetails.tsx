import type {WorkflowExecution, WorkflowStep, WorkflowStepExecution, WorkflowTransition} from '@plunk/db';
import {Badge, Button, Dialog, DialogContent, DialogHeader, DialogTitle, IconSpinner} from '@plunk/ui';
import useSWR from 'swr';

import {useTranslation} from '../lib/i18n';
import {WorkflowVisualizer} from './WorkflowVisualizer';

type VersionStep = WorkflowStep & {incomingTransitions: WorkflowTransition[]; outgoingTransitions: WorkflowTransition[]};
type Send = {id: string; status: string; reason: string | null};
interface ExecutionDetails extends WorkflowExecution {
  version: {number: number; steps: VersionStep[]} | null;
  socialAccount: {username: string | null} | null;
  sends: Send[];
  stepExecutions: Array<WorkflowStepExecution & {step: Pick<WorkflowStep, 'id' | 'name' | 'type'>}>;
}

const STATUS: Record<string, string> = {
  RUNNING: 'Running', WAITING: 'Waiting', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Canceled',
  PENDING: 'Pending', SCHEDULED: 'Scheduled', RESERVED: 'Sending', SENT: 'Sent', UNCERTAIN: 'Unconfirmed',
};

const REASONS: Record<string, string> = {
  PAUSED: 'Account paused', HOURLY_CAP: 'Hourly send limit reached', PACED: 'Waiting for the next send slot',
  RATE_LIMITED: 'Rate limited', HOLD_EXPIRED: 'Hold expired',
  WINDOW_EXPIRED: 'Messaging window expired', WINDOW_CLOSED: 'Messaging window closed',
  THREAD_REFUSED: 'Thread refused', REQUEST_REJECTED: 'Request refused', TOKEN_REJECTED: 'Instagram rejected the account token',
  DELIVERY_UNCONFIRMED: 'Unconfirmed', RESERVATION_EXPIRED: 'Unconfirmed', OWNERSHIP_DRAIN_TIMEOUT: 'Unconfirmed',
  NOT_OWNER: 'Instagram account ownership unavailable', OWNERSHIP_LOST: 'Instagram account ownership unavailable',
  ATTEMPTS_EXHAUSTED: 'Send attempts exhausted', RETRIES_EXHAUSTED: 'Send attempts exhausted',
  TEMPLATE_REJECTED: 'Instagram refused the message template', TEMPLATE_REJECTED_TEXT_FALLBACK: 'Retrying as plain text',
  DELIVERY_ALREADY_CLAIMED: 'Private reply already attempted', PRIVATE_REPLY_NOT_ELIGIBLE: 'Private reply unavailable',
  IDENTITY_MISMATCH: 'Instagram account could not be verified', EXECUTION_CANCELLED: 'Execution canceled',
  PUBLIC_REPLY_ALREADY_OBSERVED: 'Public reply already observed',
  NOT_A_COMMENT: 'Skipped for this event', DM_HANDLED_BY_ANOTHER_WORKFLOW: 'DM handled by another workflow',
  OPENING_ONLY_FOR_COMMENTS: 'Opening message only applies to comments', NOTHING_TO_WAIT_FOR: 'No matching message to wait for',
  FOLLOW_NOT_CONFIRMED: 'Follow could not be confirmed',
};

export function InstagramExecutionDetails({workflowId, executionId, onClose}: {
  workflowId: string; executionId: string; onClose: () => void;
}) {
  const {t} = useTranslation();
  const {data, error, mutate} = useSWR<ExecutionDetails>(`/workflows/${workflowId}/executions/${executionId}`, {keepPreviousData: false});
  const account = data?.socialAccount?.username ? `@${data.socialAccount.username}` : data?.socialAccountId;
  const sends = new Map(data?.sends?.map(send => [send.id, send]));
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>{t('Execution details')}</DialogTitle></DialogHeader>
        {error ? (
          <div role="alert" className="text-sm">{t('Could not load this execution.')} <Button variant="ghost" onClick={() => void mutate()}>{t('Try again')}</Button></div>
        ) : !data ? <IconSpinner /> : (
          <div className="space-y-4">
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-neutral-500">{t('Instagram account')}</dt><dd>{account ?? '—'}</dd></div>
              <div><dt className="text-neutral-500">{t('Instagram user')}</dt><dd>{data.networkUsername ? `@${data.networkUsername}` : data.networkUserId ?? '—'}</dd>
                {data.networkUsername && data.networkUserId && <dd className="break-all text-xs text-neutral-500">{data.networkUserId}</dd>}
              </div>
              <div><dt className="text-neutral-500">{t('Version')}</dt><dd>{data.version ? t('Version {number}', {number: data.version.number}) : '—'}</dd></div>
            </dl>
            {data.exitReason && <p className="text-sm text-neutral-600">{t(REASONS[data.exitReason] ?? data.exitReason)}</p>}
            <ol className="divide-y rounded-lg border">
              {data.stepExecutions.map(result => {
                const output = result.output as {operationId?: string; reason?: string; timedOut?: boolean; pending?: boolean} | null;
                const send = output?.operationId ? sends.get(output.operationId) : undefined;
                const status = send?.status ?? result.status;
                const reason = send?.reason ?? output?.reason;
                return (
                  <li key={result.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div>
                      <p className="font-medium">{result.step.name}</p>
                      {(reason || output?.timedOut || result.error) && <p className="text-xs text-neutral-500">
                        {reason ? t(REASONS[reason] ?? reason) : output?.timedOut ? t('Timed out') : result.error}
                      </p>}
                    </div>
                    <Badge variant={status === 'SENT' || status === 'COMPLETED' ? 'success' : status === 'FAILED' ? 'destructive' : 'neutral'}>
                      {t(status === 'SCHEDULED' && reason ? 'Held' : STATUS[status] ?? status)}
                    </Badge>
                  </li>
                );
              })}
            </ol>
            {data.version?.steps.length ? <WorkflowVisualizer steps={data.version.steps} /> : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
