import {describe, expect, it} from 'vitest';

import {notificationLabel, type NamedPost, postDisplayName, postDisplayUsername} from '../PostPublication.js';

const named = (post: Partial<NamedPost> = {}): NamedPost => ({platform: 'FACEBOOK', platformName: null, platformUsername: null, socialAccount: {displayName: null, username: null}, ...post});

// Ported from TryPost: tests/Unit/PostPublicationTest.php (the channel names a post carries).
describe('how a post names its channel', () => {
  it('display_name falls back to the account username when display_name is not set', () => {
    expect(postDisplayName(named({platform: 'INSTAGRAM', socialAccount: {displayName: null, username: 'acme_handle'}}))).toBe('acme_handle');
  });

  it('display_name falls back to the platform label when the live account has neither name set', () => {
    expect(postDisplayName(named({platform: 'INSTAGRAM'}))).toBe('Instagram');
  });

  it('display_name falls back to the platform_name snapshot when the account has been deleted', () => {
    expect(postDisplayName(named({socialAccount: null, platformName: 'Snapshot Name'}))).toBe('Snapshot Name');
  });

  it('display_username falls back to the platform_username snapshot when the account has been deleted', () => {
    expect(postDisplayUsername(named({socialAccount: null, platformUsername: 'snapshot_handle'}))).toBe('snapshot_handle');
  });

  it('notificationLabel prefers username over display name', () => {
    expect(notificationLabel(named({socialAccount: {username: 'myfbpage', displayName: 'InboxPlacement.io'}}))).toBe('Facebook Page (@myfbpage)');
  });

  it('notificationLabel falls back to display name when username is empty', () => {
    expect(notificationLabel(named({socialAccount: {username: null, displayName: 'InboxPlacement.io'}}))).toBe('Facebook Page (@InboxPlacement.io)');
  });

  it('notificationLabel uses username when display name is empty', () => {
    expect(notificationLabel(named({platform: 'THREADS', socialAccount: {username: 'inboxplacementio', displayName: ''}}))).toBe('Threads (@inboxplacementio)');
  });

  it('notificationLabel omits empty parentheses when both identifiers are missing', () => {
    expect(notificationLabel(named({socialAccount: {username: null, displayName: ''}}))).toBe('Facebook Page');
  });

  it('notificationLabel uses the snapshot when the account has been deleted', () => {
    expect(notificationLabel(named({socialAccount: null, platformName: 'InboxPlacement.io'}))).toBe('Facebook Page (@InboxPlacement.io)');
  });

  it('notificationLabel is empty for a draft without a channel', () => {
    expect(notificationLabel(named({platform: null, socialAccount: null}))).toBe('');
  });
});
