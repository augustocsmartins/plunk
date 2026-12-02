/**
 * The checkpoint context a publisher receives (decision D5, stage 5). It writes into `Post.errorContext` through the same
 * `writePublication` the job uses, and keeps the in-memory copy on the post the publisher holds, so a step saved in this run is seen
 * by the next call of the same run and, after a crash or a delayed retry, by the next run.
 */
import {writePublication} from './PublicationState.js';
import type {JsonValue, PublishContext} from './NetworkPublisher.js';
import {type PostContext, PUBLISH_STEPS, publishSteps} from './PublishCheckpoint.js';

type Holder = {id: string; errorContext: PostContext | null};

export function createPublishContext(post: Holder, write: (postId: string, context: PostContext) => Promise<void> = (postId, context) => writePublication(postId, {errorContext: context})): PublishContext {
  const remember = async (patch: PostContext): Promise<void> => {
    post.errorContext = {...(post.errorContext ?? {}), ...patch};
    await write(post.id, post.errorContext);
  };
  return {
    done: <T extends JsonValue = JsonValue>(step: string) => publishSteps(post.errorContext)[step] as T | undefined,
    async once<T extends JsonValue>(step: string, run: () => Promise<T>): Promise<T> {
      const steps = publishSteps(post.errorContext);
      if (step in steps) return steps[step] as T;
      const result = await run();
      // Stored before the caller continues: any wait, second call or crash that follows resumes from this answer.
      await remember({[PUBLISH_STEPS]: {...publishSteps(post.errorContext), [step]: result}});
      return result;
    },
    remember,
  };
}
