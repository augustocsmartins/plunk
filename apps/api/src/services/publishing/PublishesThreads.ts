/**
 * The thread loop every network that chains replies shares (TryPost `PublishesThreads::publishThread`): the root, then each reply under
 * the segment before it, checkpointing every live segment right after it goes out so a retry resumes after the last one instead of
 * posting it again. A failure propagates untouched; the job names the live part (`threadFailureMessage`).
 */
import {type PostContext, resumableSegments, THREAD_PROGRESS, type ThreadSegment} from './PublishCheckpoint.js';
import type {PublishContext} from './NetworkPublisher.js';

export interface SegmentResult {
  id: string;
  url?: string | null;
}

export interface ThreadReplySegment<M> {
  text: string;
  media: M[];
  poll: Record<string, unknown> | null;
  /** `segmentHash` of the reply's text, media ids and poll. */
  hash: string;
}

export interface ThreadRun<M, R extends SegmentResult> {
  post: {errorContext: PostContext | null};
  ctx: PublishContext;
  rootHash: string;
  replies: Array<ThreadReplySegment<M>>;
  postRoot: () => Promise<R>;
  /** Posts reply number `position` (1 for the first) under `parent`; `root` is the first segment. */
  postReply: (reply: ThreadReplySegment<M>, parent: ThreadSegment & SegmentResult, root: ThreadSegment & SegmentResult, position: number) => Promise<R>;
  afterThread?: (root: ThreadSegment & SegmentResult) => Promise<void>;
}

const segmentOf = <R extends SegmentResult>(hash: string, result: R): ThreadSegment & R => ({hash, ...result, id: String(result.id)});

export async function publishThread<M, R extends SegmentResult>(run: ThreadRun<M, R>): Promise<{id: string; url: string | null; thread_reply_ids?: string[]}> {
  const {replies, ctx} = run;
  const posted = resumableSegments(run.post.errorContext, replies.map(reply => reply.hash)) as Array<ThreadSegment & SegmentResult>;

  if (posted.length === 0) {
    posted.push(segmentOf(run.rootHash, await run.postRoot()));
    if (replies.length > 0) await ctx.remember({[THREAD_PROGRESS]: [...posted]});
  }

  for (const [index, reply] of replies.entries()) {
    const position = index + 1;
    if (posted[position] !== undefined) continue;
    posted.push(segmentOf(reply.hash, await run.postReply(reply, posted[position - 1]!, posted[0]!, position)));
    await ctx.remember({[THREAD_PROGRESS]: [...posted]});
  }

  if (run.afterThread) await run.afterThread(posted[0]!);

  const root = {id: String(posted[0]!.id), url: posted[0]!.url ?? null};
  return replies.length === 0 ? root : {...root, thread_reply_ids: posted.slice(1).map(segment => segment.id)};
}
