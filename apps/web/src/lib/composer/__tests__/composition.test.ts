import {describe, expect, it} from 'vitest';

import {account, image} from '../__fixtures__';
import {customize, discardCustomization, initialState, isCustomizing, isSharedStep, materialize, networkGroups, resolvedDestination, setGroupOverride, toggleAccount, type CompositionState} from '../composition';

const ig1 = account('ig1', 'INSTAGRAM');
const ig2 = account('ig2', 'INSTAGRAM');
const tt = account('tt', 'TIKTOK');
const accounts = [ig1, tt, ig2];

const pick = (state: CompositionState, ...ids: string[]) => ids.reduce((next, id) => toggleAccount(next, accounts, id), state);
const write = (state: CompositionState, key: string, content: string) => setGroupOverride(state, accounts, key, 'content', content);

// Ported from TryPost: tests/Browser/ComposerNetworkCardsTest.php (the state half: what each card holds) and ComposerSingleChannelTest.php.
describe('composition: network cards', () => {
  it('a second network keeps the shared step until customizing copies the text into every card', () => {
    let state = {...initialState(), content: 'Hello everyone'};
    state = pick(state, 'ig1');
    expect(isSharedStep(state, accounts)).toBe(false);
    state = pick(state, 'tt');
    expect(isSharedStep(state, accounts)).toBe(true);
    expect(isCustomizing(state, accounts)).toBe(false);
    expect(state.overrides.ig1?.content).toBeUndefined();

    state = customize(state, accounts);
    expect(isCustomizing(state, accounts)).toBe(true);
    expect(state.overrides.ig1?.content).toBe('Hello everyone');
    expect(state.overrides.tt?.content).toBe('Hello everyone');
    state = write(state, 'TIKTOK', 'Only for TikTok');
    expect(resolvedDestination(state, tt).content).toBe('Only for TikTok');
    expect(resolvedDestination(state, ig1).content).toBe('Hello everyone');
  });

  it('a network added while customizing starts from the shared text', () => {
    let state = pick({...initialState(), content: 'Shared text'}, 'ig1', 'tt');
    state = customize(state, accounts);
    state = write(state, 'INSTAGRAM', 'Instagram text');
    state = pick(state, 'ig2');
    expect(isCustomizing(state, accounts)).toBe(true);
    // The other page of Instagram takes the card's text; nothing is lost on the open cards.
    expect(resolvedDestination(state, ig2).content).toBe('Instagram text');
    expect(resolvedDestination(state, tt).content).toBe('Shared text');
  });

  it('two pages of one network share one card and still save one post each', () => {
    let state = pick({...initialState(), content: 'Same card'}, 'ig1', 'ig2');
    expect(networkGroups(state, accounts)).toHaveLength(1);
    expect(networkGroups(state, accounts)[0]!.accounts.map(page => page.id)).toEqual(['ig1', 'ig2']);
    const composition = materialize(state, accounts, 'draft');
    expect(composition.destinations.map(destination => destination.social_account_id)).toEqual(['ig1', 'ig2']);
    expect(composition.destinations.every(destination => destination.content === 'Same card')).toBe(true);
    // Editing the card writes to both pages.
    state = pick(state, 'tt');
    state = customize(state, accounts);
    state = write(state, 'INSTAGRAM', 'Both pages');
    expect(state.overrides.ig1?.content).toBe('Both pages');
    expect(state.overrides.ig2?.content).toBe('Both pages');
  });

  it('cards and step one previews follow the channel list order', () => {
    const state = pick(initialState(), 'ig2', 'tt', 'ig1');
    // The order of the channel list wins over the order of the clicks.
    expect(networkGroups(state, accounts).map(group => group.key)).toEqual(['INSTAGRAM', 'TIKTOK']);
    expect(state.selectedAccountIds).toEqual(['ig2', 'tt', 'ig1']);
    expect(networkGroups(state, accounts)[0]!.accounts.map(page => page.id)).toEqual(['ig1', 'ig2']);
  });

  it('dropping back to one network keeps that network text as the post text', () => {
    let state = pick({...initialState(), content: 'Shared'}, 'ig1', 'tt');
    state = customize(state, accounts);
    state = write(state, 'INSTAGRAM', 'Instagram wins');
    state = toggleAccount(state, accounts, 'tt');
    expect(networkGroups(state, accounts)).toHaveLength(1);
    expect(state.content).toBe('Instagram wins');
    expect(state.overrides.ig1?.content).toBeUndefined();
  });

  it('going back to the shared step discards the per-network edits', () => {
    let state = customize(pick({...initialState(), content: 'Shared'}, 'ig1', 'tt'), accounts);
    state = write(state, 'TIKTOK', 'Changed');
    state = discardCustomization(state);
    expect(isCustomizing(state, accounts)).toBe(false);
    expect(state.content).toBe('Shared');
    expect(resolvedDestination(state, tt).content).toBe('Shared');
  });

  it('a single channel keeps its text as the post text and takes the first content type', () => {
    let state = pick(initialState(), 'ig1');
    state = write(state, 'INSTAGRAM', 'One channel');
    expect(state.content).toBe('One channel');
    const destination = materialize(state, accounts, 'scheduled', 'next').destinations[0]!;
    expect(destination).toMatchObject({social_account_id: 'ig1', content: 'One channel', content_type: 'instagram_feed'});
  });

  it('keeps the media each network edited with that network and the shared media as it was added', () => {
    const original = image('a');
    const edited = {...image('a-edited'), original};
    let state = pick({...initialState(), media: [edited]}, 'ig1');
    state = pick(state, 'tt');
    expect(state.media[0]!.id).toBe('a');
    expect(state.overrides.ig1?.media_edits?.[0]?.id).toBe('a-edited');
    expect(resolvedDestination(state, ig1).media[0]!.id).toBe('a-edited');
    expect(resolvedDestination(state, tt).media[0]!.id).toBe('a');
  });

  it('only the scheduled status carries a custom time or a queue position', () => {
    const state = pick({...initialState(), scheduledAt: '2030-01-01T09:00:00.000Z', labelIds: ['l1']}, 'ig1');
    expect(materialize(state, accounts, 'scheduled')).toMatchObject({scheduled_at: '2030-01-01T09:00:00.000Z', queue: null, label_ids: ['l1']});
    expect(materialize(state, accounts, 'scheduled', 'top')).toMatchObject({scheduled_at: null, queue: 'top'});
    expect(materialize(state, accounts, 'draft')).toMatchObject({scheduled_at: null, queue: null});
    expect(materialize(state, accounts, 'publishing')).toMatchObject({scheduled_at: null, queue: null});
  });

  it('editing a saved post opens its own editor and never changes its channel', () => {
    const state = initialState({initialPost: {content: 'Saved', media: [], scheduled_at: null, label_ids: [], social_account_id: 'ig1', content_type: 'instagram_reel', meta: {share_to_feed: true}}});
    expect(toggleAccount(state, accounts, 'tt', true)).toBe(state);
    expect(resolvedDestination(state, ig1)).toMatchObject({content: 'Saved', content_type: 'instagram_reel', meta: {share_to_feed: true}});
  });
});

// Ported from TryPost: tests/Browser/MediaEditorTest.php (what an edit made for one network does to the others).
describe('composition: media edits stay with their network', () => {
  const photo = image('a');
  const edited = {...photo, meta: {alt_text: 'for Instagram'}, original: photo};
  const editFor = (state: CompositionState) => setGroupOverride(state, accounts, 'INSTAGRAM', 'media', [edited]);
  const altOf = (state: CompositionState, id: string) => resolvedDestination(state, accounts.find(candidate => candidate.id === id)!).media[0]?.meta?.alt_text;

  it('an alt text written for one network stays with it, and a network added later starts without one', () => {
    let state = editFor(pick({...initialState(), media: [photo]}, 'ig1'));
    expect(altOf(state, 'ig1')).toBe('for Instagram');
    state = pick(state, 'tt');
    expect(altOf(state, 'ig1')).toBe('for Instagram');
    expect(altOf(state, 'tt')).toBeUndefined();
  });

  it('removing the network added later gives the first one back its edits', () => {
    let state = pick(editFor(pick({...initialState(), media: [photo]}, 'ig1')), 'tt');
    state = pick(state, 'tt');
    expect(state.media[0]!.meta?.alt_text).toBe('for Instagram');
  });

  it('a second channel of the edited network gets its edits, and another network does not', () => {
    const state = pick(editFor(pick({...initialState(), media: [photo]}, 'ig1')), 'tt', 'ig2');
    expect(altOf(state, 'ig2')).toBe('for Instagram');
    expect(altOf(state, 'tt')).toBeUndefined();
  });

  it('a network picked after the edited one was removed starts without its edits', () => {
    let state = pick(editFor(pick({...initialState(), media: [photo]}, 'ig1')), 'tt');
    state = pick(state, 'ig1');
    state = pick(state, 'ig2');
    expect(altOf(state, 'ig2')).toBeUndefined();
  });

  it('what the server receives is the item without its composer-only original', () => {
    const state = editFor(pick({...initialState(), media: [photo]}, 'ig1'));
    expect(materialize(state, accounts, 'draft').destinations[0]!.media![0]!).not.toHaveProperty('original');
  });

  it('going back from customizing drops every network edit', () => {
    let state = pick(editFor(pick({...initialState(), media: [photo]}, 'ig1')), 'tt');
    state = discardCustomization(customize(state, accounts));
    expect(altOf(state, 'ig1')).toBeUndefined();
  });
});
