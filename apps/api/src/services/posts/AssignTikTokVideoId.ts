/**
 * Moves a TikTok post from its Content Posting `publish_id` to the public video id TikTok reported for it, with the url of the video
 * (TryPost `AssignTikTokVideoId`). TryPost also moves the analytics publication of the post; that is stage 6, so what is moved here is
 * the post. A video another post of the channel already holds is refused; a copy the importer made of this very video (an imported
 * post, `origin = network`) is dropped, since the post that published it takes it back.
 */
import {prisma} from '../../database/prisma.js';
import {tiktokPostUrl} from '../publishing/TikTokPublisher.js';
import {writePublication} from '../publishing/PublicationState.js';

/** TryPost's `LogicException`: TikTok reported a video that another post of the channel holds. */
export class VideoHeldByAnotherPostError extends Error {
  constructor(readonly videoId: string) {
    super(`The video ${videoId} is held by another post`);
    this.name = 'VideoHeldByAnotherPostError';
  }
}

export class AssignTikTokVideoId {
  async handle(postId: string, videoId: string): Promise<void> {
    await prisma.$transaction(async tx => {
      // The post is read under its lock, so a publication or a second check of it cannot interleave with the move.
      await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} FOR UPDATE`;
      const post = await tx.post.findUnique({where: {id: postId}, select: {id: true, socialAccountId: true, platformUrl: true, socialAccount: {select: {username: true}}}});
      if (post === null) return;

      const others = {id: {not: post.id}, socialAccountId: post.socialAccountId, platformPostId: videoId};
      if (post.socialAccountId !== null) {
        if ((await tx.post.count({where: {...others, origin: 'plunk'}})) > 0) throw new VideoHeldByAnotherPostError(videoId);
        await tx.post.deleteMany({where: {...others, origin: 'network'}});
      }

      const videoUrl = post.socialAccount === null ? null : tiktokPostUrl(post.socialAccount.username, videoId);
      await writePublication(post.id, {platformPostId: videoId, platformUrl: videoUrl ?? post.platformUrl}, tx);
    });
  }
}
