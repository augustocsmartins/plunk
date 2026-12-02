/**
 * The seam between scheduling and publishing. B1/B2 stop at `scheduled` / `publishing`; the publisher (B4) registers
 * how a post that must go out now is handed to its queue. Until then nothing is dispatched.
 *
 * A post written with status `publishing` is dispatched once its transaction commits (TryPost `PublishPost::dispatch()
 * ->afterCommit()`); a `scheduled` post is picked up by the scheduler's minute sweep (B4), never dispatched here.
 */
export type PublishDispatcher = (post: {id: string; workspaceId: string; socialAccountId: string | null}) => Promise<void> | void;

let dispatcher: PublishDispatcher = () => undefined;

export function setPublishDispatcher(next: PublishDispatcher): void {
  dispatcher = next;
}

export async function dispatchPublish(post: {id: string; workspaceId: string; socialAccountId: string | null}): Promise<void> {
  await dispatcher(post);
}
