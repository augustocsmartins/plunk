/**
 * In-process bus for post events (stage 6, plan §4.6). The post services emit after their transaction commits; webhooks,
 * notifications and tracking subscribe. A listener that throws never affects the post write or the other listeners.
 * `post.deleted_on_network` and `post.restored` are emitted by the reconciliation (task D5).
 */
import type {PostEventPayload, PostEventType} from '@plunk/types';
import signale from 'signale';

export type PostEventListener = (event: PostEventPayload) => Promise<void> | void;

const listeners = new Set<PostEventListener>();

export interface EventPost {
  id: string;
  workspaceId: string;
  socialAccountId: string | null;
}

export const PostEvents = {
  subscribe(listener: PostEventListener): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },

  async emit(type: PostEventType, post: EventPost, now = new Date()): Promise<void> {
    const event: PostEventPayload = {type, workspaceId: post.workspaceId, postId: post.id, socialAccountId: post.socialAccountId, occurredAt: now.toISOString()};
    for (const listener of [...listeners]) {
      try {
        await listener(event);
      } catch (error) {
        signale.error(`[POST-EVENTS] A listener failed on ${type}`, error instanceof Error ? error.name : error);
      }
    }
  },

  clear(): void {
    listeners.clear();
  },
};
