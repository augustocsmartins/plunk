import {randomUUID} from 'node:crypto';

import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {loadCards} from '../PostCards.js';

const prisma = getPrismaClient();
let workspaceId: string;

beforeEach(async () => {
  workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
});

async function sentShort(errorContext: object | null) {
  const account = await prisma.socialAccount.create({data: {workspaceId, platform: 'YOUTUBE', platformUserId: `UC-${randomUUID()}`, username: 'channel', accessToken: 'enc'} as never});
  return prisma.post.create({
    data: {workspaceId, socialAccountId: account.id, platform: 'YOUTUBE', contentType: 'youtube_short', content: 'Hello', status: 'publishing', publishStatus: 'published', platformUrl: 'https://www.youtube.com/shorts/abc', errorContext: errorContext as never, media: [], meta: {}} as never,
  });
}

// Ported from TryPost: tests/Feature/Jobs/SetYouTubeCoverTest.php ("the post card shows the cover warning without a failure").
describe('the card of a YouTube video whose cover YouTube refused', () => {
  it('shows the warning, without a failure', async () => {
    const post = await sentShort({youtube_thumbnail_warning: 'forbidden'});
    const [card] = await loadCards(workspaceId, [post.id]);
    expect(card).toMatchObject({youtubeThumbnailWarning: 'forbidden', failure: null});
  });

  it('shows no warning for a video whose cover went on', async () => {
    const post = await sentShort(null);
    const [card] = await loadCards(workspaceId, [post.id]);
    expect(card!.youtubeThumbnailWarning).toBeNull();
  });
});
