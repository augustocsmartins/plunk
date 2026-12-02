/**
 * Workers of the stage 6 queues. A block registers the handler of each job kind with {@link registerStage6Handler};
 * until then a job of that kind fails loudly instead of being dropped.
 */
import {type Job, Worker} from 'bullmq';
import signale from 'signale';

import {analyticsQueue, notificationsQueue, repurposeQueue, rssQueue, webhooksQueue} from '../services/Stage6Queues.js';

type Handler = (job: Job) => Promise<unknown>;
const handlers = new Map<string, Handler>();

const key = (queue: string, kind: string) => `${queue}:${kind}`;

export function registerStage6Handler(queue: string, kind: string, handler: Handler): void {
  handlers.set(key(queue, kind), handler);
}

export function clearStage6Handlers(): void {
  handlers.clear();
}

export async function processStage6Job(queue: string, job: Pick<Job, 'data' | 'id'> & Job): Promise<unknown> {
  const kind = (job.data as {kind?: string} | undefined)?.kind ?? job.name;
  const handler = handlers.get(key(queue, kind));
  if (!handler) throw new Error(`No handler for ${queue} job "${kind}"`);
  return handler(job);
}

export function createStage6Workers(): Array<{name: string; worker: Worker}> {
  return [analyticsQueue, rssQueue, repurposeQueue, webhooksQueue, notificationsQueue].map(queue => {
    const worker = new Worker(queue.name, job => processStage6Job(queue.name, job), {connection: queue.opts.connection, concurrency: queue === analyticsQueue ? 2 : 1});
    worker.on('failed', (job, error) => signale.error(`[${queue.name.toUpperCase()}] Job ${job?.id} failed:`, error.message));
    worker.on('error', error => signale.error(`[${queue.name.toUpperCase()}] Worker error:`, error));
    return {name: queue.name, worker};
  });
}
