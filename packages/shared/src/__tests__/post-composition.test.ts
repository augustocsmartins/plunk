import {describe, expect, it} from 'vitest';

import {type ChannelInfo, type Composition, validateComposition} from '../post-composition.js';

const now = new Date('2026-12-01T12:00:00Z');
const future = '2026-12-05T12:00:00Z';
const channels = new Map<string, ChannelInfo>([
  ['ig1', {id: 'ig1', network: 'INSTAGRAM', metaLogin: 'INSTAGRAM', hasPostingSchedule: true}],
  ['ig2', {id: 'ig2', network: 'INSTAGRAM', metaLogin: 'FACEBOOK', hasPostingSchedule: false}],
  ['tg1', {id: 'tg1', network: 'TELEGRAM', hasPostingSchedule: true}],
]);
const photo = {id: 'm1', path: 'p', url: 'https://cdn/p.jpg', type: 'image', mime_type: 'image/jpeg', size: 1000, meta: {width: 1080, height: 1350}};
const compose = (over: Partial<Composition> = {}): Composition => ({status: 'scheduled', scheduled_at: future, content: 'Hello', media: [photo], destinations: [{social_account_id: 'ig1'}], ...over});
const fields = (composition: Composition) => validateComposition(composition, channels, now).errors.map(e => e.field);
const codes = (composition: Composition) => validateComposition(composition, channels, now).errors.map(e => e.code);

// Ported from TryPost: NetworkRulesParityTest, ComposerFlowTest (validation), PostCompositionValidatorTest.
describe('validateComposition', () => {
  it('accepts a valid scheduled Instagram post and resolves the content type from the channel', () => {
    const result = validateComposition(compose(), channels, now);
    expect(result.ok).toBe(true);
    expect(result.destinations[0]).toMatchObject({network: 'INSTAGRAM', content_type: 'instagram_feed', content: 'Hello'});
  });

  it('inherits shared fields unless the destination override is explicitly empty', () => {
    const inherited = validateComposition(compose({destinations: [{social_account_id: 'ig1'}]}), channels, now);
    expect(inherited.destinations[0]!.content).toBe('Hello');
    const emptied = validateComposition(compose({media: [], destinations: [{social_account_id: 'ig1', content: '', media: [photo]}]}), channels, now);
    expect(emptied.destinations[0]!.content).toBe('');
    expect(emptied.ok).toBe(true);
    const noText = validateComposition(compose({destinations: [{social_account_id: 'ig1', content: '', media: []}]}), channels, now);
    expect(noText.errors.map(e => e.code)).toEqual(expect.arrayContaining(['posts.edit.compliance.requires_content_or_media', 'posts.form.warnings.requires_media']));
  });

  it('rejects duplicate and unknown channels', () => {
    expect(codes(compose({destinations: [{social_account_id: 'ig1'}, {social_account_id: 'ig1'}]}))).toContain('validation.distinct');
    expect(codes(compose({destinations: [{social_account_id: 'foreign'}]}))).toContain('validation.exists');
  });

  it('rejects a content type from another network', () => {
    expect(fields(compose({destinations: [{social_account_id: 'ig1', content_type: 'facebook_post'}]}))).toContain('destinations.0.content_type');
    expect(fields(compose({destinations: [{social_account_id: 'ig1', content_type: 'nope'}]}))).toEqual(['destinations.0.content_type']);
  });

  it('refuses scheduling a media-required format without media but keeps it as a draft', () => {
    expect(codes(compose({media: []}))).toContain('posts.form.warnings.requires_media');
    expect(validateComposition(compose({status: 'draft', scheduled_at: null, media: [], content: ''}), channels, now).ok).toBe(true);
  });

  it('lets a story carry more than five hashtags while a feed post does not, and drafts keep six', () => {
    const tags = '#a #b #c #d #e #f';
    expect(validateComposition(compose({content: tags, destinations: [{social_account_id: 'ig1', content_type: 'instagram_story'}]}), channels, now).ok).toBe(true);
    expect(codes(compose({content: tags}))).toContain('posts.errors.too_many_hashtags');
    expect(validateComposition(compose({status: 'draft', scheduled_at: null, content: tags}), channels, now).ok).toBe(true);
  });

  it('applies the Instagram ratio rule to scheduled feed posts', () => {
    const wide = {...photo, meta: {width: 1920, height: 900}};
    expect(codes(compose({media: [wide]}))).toContain('posts.form.warnings.aspect_ratio_too_wide');
  });

  it('refuses scheduling on a network that is not live yet, but allows a draft', () => {
    expect(codes(compose({media: [], destinations: [{social_account_id: 'tg1'}]}))).toContain('posts.errors.network_not_supported');
    expect(validateComposition(compose({status: 'draft', scheduled_at: null, destinations: [{social_account_id: 'tg1'}]}), channels, now).ok).toBe(true);
  });

  it('refuses a queue position on a channel without posting times', () => {
    expect(codes(compose({scheduled_at: null, queue: 'next', destinations: [{social_account_id: 'ig2'}]}))).toContain('posts.errors.queue_requires_schedule');
    expect(validateComposition(compose({scheduled_at: null, queue: 'next'}), channels, now).ok).toBe(true);
  });

  it('checks the status, the destination list and the schedule', () => {
    expect(fields(compose({status: 'published'}))).toContain('status');
    expect(validateComposition(compose({destinations: []}), channels, now).errors[0]!.field).toBe('destinations');
    expect(fields(compose({scheduled_at: '2026-11-01T00:00:00Z'}))).toContain('scheduled_at');
  });

  it('checks per-destination Instagram meta with a field path and the reel rules when scheduling', () => {
    const reel = {...photo, id: 'v', type: 'video', mime_type: 'video/mp4', meta: {width: 1080, height: 1920, duration: 10}};
    const base = {media: [reel], destinations: [{social_account_id: 'ig1', content_type: 'instagram_reel', meta: {audio: {id: '1234567890'}}}]};
    expect(fields(compose({...base, status: 'draft', scheduled_at: null}))).toEqual([]);
    expect(fields(compose(base))).toEqual(['destinations.0.meta.audio']);
    expect(fields(compose({media: [reel], destinations: [{social_account_id: 'ig1', content_type: 'instagram_reel', meta: {collaborators: ['a', 'b', 'c', 'd']}}]}))).toContain('destinations.0.meta.collaborators');
  });

  it('validates hosted media items with their destination path', () => {
    const result = validateComposition(compose({media: [{...photo, id: ''}]}), channels, now);
    expect(result.errors.map(e => e.field)).toContain('media.0.id');
  });
});
