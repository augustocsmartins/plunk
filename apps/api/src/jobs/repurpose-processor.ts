/** The `repurpose` queue: the sweep every 5 minutes, the read of one source account and the processing of one item. */
import {pollSource, pollSweep, runProcess} from '../services/repurpose/RepurposeJobs.js';
import {registerStage6Handler} from './stage6-processors.js';

let registered = false;

export function registerRepurposeHandlers(): void {
  if (registered) return;
  registered = true;
  registerStage6Handler('repurpose', 'poll-sweep', async () => void (await pollSweep()));
  registerStage6Handler('repurpose', 'poll-source', async job => pollSource((job.data as {socialAccountId: string}).socialAccountId));
  registerStage6Handler('repurpose', 'process-item', async job => runProcess(job));
}

export function resetRepurposeHandlers(): void {
  registered = false;
}
