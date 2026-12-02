import {describe, expect, it} from 'vitest';

import {
  addCollaborator,
  AI_GENERATED_ROWS,
  commitsCollaborator,
  instagramProfileUrl,
  isMissingTrackDetails,
  mergeRefreshedAudio,
  pickTrack,
  removeCollaborator,
  selectTrial,
  shareToFeedOf,
  soundtrackLabel,
  takesCollaborators,
  trackDetails,
  withoutRenewableAudio,
  withVolume,
} from '../instagramSettings';
import {toAutosaveMedia, toAutosaveOverride} from '../autosave';
import {commentUnavailableMessage, isBlankThreadReply, repliesEnabled, threadRepliesOf, withReplies} from '../threadReplies';

// Adapted from TryPost: ComposerChannelSettingsTest (collaborators, trial reel, music, share to feed, AI label) and InstagramFirstCommentTest.
describe('collaborators', () => {
  it('adds a username without its @ and clears the trial reel', () => {
    const {meta, added} = addCollaborator({trial_graduation: 'MANUAL'}, '  @@maria.lopes ');
    expect(added).toBe(true);
    expect(meta).toEqual({collaborators: ['maria.lopes'], trial_graduation: null});
  });

  it.each([[''], ['   '], ['@']])('ignores %j', draft => expect(addCollaborator({}, draft).added).toBe(false));

  it('refuses a repeated name in any case and anything past three', () => {
    expect(addCollaborator({collaborators: ['Ana']}, 'ana').added).toBe(false);
    expect(addCollaborator({collaborators: ['a', 'b', 'c']}, 'd').added).toBe(false);
    expect(addCollaborator({collaborators: ['a', 'b']}, 'c').added).toBe(true);
  });

  it('removes one collaborator and links to its profile', () => {
    expect(removeCollaborator({collaborators: ['a', 'b']}, 'a')).toEqual({collaborators: ['b']});
    expect(instagramProfileUrl('a.b_c')).toBe('https://www.instagram.com/a.b_c/');
  });

  it('commits on Enter, comma and space only', () => {
    expect(['Enter', ',', ' '].every(commitsCollaborator)).toBe(true);
    expect(commitsCollaborator('a')).toBe(false);
  });

  it('is offered on reels and feed posts, not stories', () => {
    expect([takesCollaborators('instagram_reel'), takesCollaborators('instagram_feed'), takesCollaborators('instagram_story')]).toEqual([true, true, false]);
  });
});

describe('trial reel', () => {
  it('asks whether trial reels exist before turning one on', () => {
    expect(selectTrial({}, 'MANUAL')).toEqual({pending: 'MANUAL'});
  });

  it('switches between modes and off without asking again', () => {
    expect(selectTrial({trial_graduation: 'MANUAL'}, 'SS_PERFORMANCE')).toEqual({meta: {trial_graduation: 'SS_PERFORMANCE'}});
    expect(selectTrial({trial_graduation: 'MANUAL'}, '')).toEqual({meta: {trial_graduation: null}});
  });
});

describe('music and share to feed', () => {
  const audio = {id: '1', title: 'Song', artist: 'Band', cover_url: 'c', preview_url: 'p', audio_volume: 40};

  it('shares to the feed unless told otherwise', () => {
    expect([shareToFeedOf({}), shareToFeedOf({share_to_feed: false})]).toEqual([true, false]);
  });

  it('stores only the fields of a picked track and changes one volume at a time', () => {
    expect(pickTrack({...audio, duration_ms: 1000, audio_volume: 5})).toEqual({id: '1', title: 'Song', artist: 'Band', cover_url: 'c', preview_url: 'p'});
    expect(withVolume({audio}, 'video_volume', 20)).toEqual({audio: {...audio, video_volume: 20}});
    expect(withVolume({}, 'video_volume', 20)).toEqual({});
  });

  it('refreshes a track that lost its cover or preview, keeping what it still has', () => {
    expect(isMissingTrackDetails({...audio, cover_url: null})).toBe(true);
    expect(isMissingTrackDetails(audio)).toBe(false);
    expect(isMissingTrackDetails({id: '', title: '', artist: null, cover_url: null, preview_url: null})).toBe(false);
    expect(mergeRefreshedAudio({...audio, cover_url: 'old', title: ''}, {title: 'New', cover_url: 'fresh'})).toMatchObject({title: 'New', cover_url: 'fresh', preview_url: 'p'});
  });

  it('names the track and its details', () => {
    expect(soundtrackLabel(audio)).toBe('Song · Band');
    expect(soundtrackLabel(null)).toBeNull();
    expect(trackDetails({...audio, duration_ms: 65000})).toBe('1:05 · Band');
  });

  it('has the AI label on every Instagram type, the TikTok video (`is_aigc`) and YouTube', () => {
    expect(Object.keys(AI_GENERATED_ROWS)).toEqual(expect.arrayContaining(['instagram_feed', 'instagram_reel', 'instagram_story', 'youtube_short', 'youtube_video']));
    expect(AI_GENERATED_ROWS.tiktok_video).toEqual({metaKey: 'is_aigc', testId: 'tiktok-ai-generated'});
    expect(AI_GENERATED_ROWS.tiktok_photo).toBeUndefined();
  });
});

describe('first comment', () => {
  it('reads and stores the replies a meta carries', () => {
    expect(threadRepliesOf({thread_replies: ['Link in bio', {text: 'More', media: []}]}).map(reply => reply.text)).toEqual(['Link in bio', 'More']);
    expect(withReplies({share_to_feed: true}, [{text: 'Hi', media: []}])).toEqual({share_to_feed: true, thread_replies: [{text: 'Hi', media: []}]});
    expect(withReplies({thread_replies: [{text: 'x', media: []}]}, [])).toEqual({});
  });

  it('counts invisible characters as empty, like the server', () => {
    expect(isBlankThreadReply({text: '​ ⁠', media: []})).toBe(true);
    expect(isBlankThreadReply({text: 'a', media: []})).toBe(false);
  });

  it('says why a card offers no comment', () => {
    expect(commentUnavailableMessage('instagram_story', true)).toMatch(/Stories don't support a first comment/);
    expect(commentUnavailableMessage('instagram_feed', false)).toBe('Comments are not available on this network.');
    expect(commentUnavailableMessage('instagram_feed', true)).toBeNull();
    expect(repliesEnabled({missing_permissions: {thread_replies: {}}})).toBe(false);
    expect(repliesEnabled({missing_permissions: {}})).toBe(true);
  });
});

describe('the unsaved-changes guard and music', () => {
  const saved = {id: '9', title: 'Song', artist: 'Band', cover_url: 'old', preview_url: 'old', audio_volume: 40};

  it('a cover or preview renewed after the post opened is not a change', () => {
    expect(withoutRenewableAudio({audio: saved})).toEqual(withoutRenewableAudio({audio: {...saved, cover_url: 'new', preview_url: 'new', title: 'Song (2)'}}));
  });

  it('a changed volume or another track still is', () => {
    expect(withoutRenewableAudio({audio: saved})).not.toEqual(withoutRenewableAudio({audio: {...saved, audio_volume: 10}}));
    expect(withoutRenewableAudio({audio: saved})).not.toEqual(withoutRenewableAudio({audio: {...saved, id: '10'}}));
    expect(withoutRenewableAudio({share_to_feed: true})).toEqual({share_to_feed: true});
  });
});

// Adapted from TryPost: ComposerAutosaveTest.php (an unfinished post keeps what the Instagram options added to it).
describe('the unfinished post keeps the Instagram options', () => {
  it('resuming an unfinished post keeps its first comment, collaborators and music', () => {
    const meta = {thread_replies: [{text: 'Link in bio', media: []}], collaborators: ['ana'], audio: {id: '9', title: 'Song', artist: null, cover_url: null, preview_url: null}};
    expect(toAutosaveOverride({content_type: 'instagram_reel', meta}).meta).toEqual(meta);
  });

  it('alt text that came with the media is kept for every network', () => {
    const item = {id: 'a', url: 'https://m.test/a.jpg', type: 'image' as const, meta: {alt_text: 'A red door', user_tags: [{username: 'ana', x: 0.1, y: 0.2}]}};
    expect(toAutosaveMedia(item).meta).toEqual(item.meta);
  });
});
