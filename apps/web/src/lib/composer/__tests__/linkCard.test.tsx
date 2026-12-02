import {act, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {firstHttpUrl, type LinkCard, resetLinkCards, useLinkCard} from '../linkCard';
import type {MediaItem} from '../types';

const card = (uri: string): LinkCard => ({uri, domain: new URL(uri).host, title: `Title of ${uri}`, description: '', image: null});
const photo: MediaItem = {id: 'm1', url: 'https://m.test/m1.jpg', type: 'image'};

beforeEach(() => {
  vi.useFakeTimers();
  resetLinkCards();
});
afterEach(() => vi.useRealTimers());

const settle = async (ms = 450) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

// Adapted from TryPost: LinkCardPreviewTest.php (the card hook; the visual card is in LinkCardPreview.test.tsx).
describe('useLinkCard', () => {
  it('finds the first http link of the text', () => {
    expect(firstHttpUrl('see https://a.test/x and https://b.test')).toBe('https://a.test/x');
    expect(firstHttpUrl('no link')).toBeNull();
  });

  it('fetches the card of the first link once typing stops', async () => {
    const fetchCard = vi.fn(async (url: string) => card(url));
    const {result} = renderHook(() => useLinkCard('read https://a.test/post', [], fetchCard));
    expect(result.current.loading).toBe(true);
    expect(fetchCard).not.toHaveBeenCalled();
    await settle();
    expect(fetchCard).toHaveBeenCalledTimes(1);
    expect(result.current.card?.title).toBe('Title of https://a.test/post');
    expect(result.current.loading).toBe(false);
  });

  it('removing the url removes its visible card', async () => {
    const fetchCard = async (url: string) => card(url);
    const {result, rerender} = renderHook(({text}) => useLinkCard(text, [], fetchCard), {initialProps: {text: 'https://a.test/post'}});
    await settle();
    expect(result.current.card).not.toBeNull();
    rerender({text: 'no link anymore'});
    expect(result.current.card).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('a failed fetch clears the previous card and a later url can recover', async () => {
    const fetchCard = vi.fn(async (url: string) => {
      if (url.includes('bad')) throw new Error('boom');
      return card(url);
    });
    const {result, rerender} = renderHook(({text}) => useLinkCard(text, [], fetchCard), {initialProps: {text: 'https://a.test/good'}});
    await settle();
    expect(result.current.card).not.toBeNull();
    rerender({text: 'https://a.test/bad'});
    expect(result.current.card).toBeNull();
    await settle();
    expect(result.current.card).toBeNull();
    rerender({text: 'https://a.test/good2'});
    await settle();
    expect(result.current.card?.uri).toBe('https://a.test/good2');
  });

  it('a pending response cannot overwrite a newer card or revive a removed url', async () => {
    let release: (value: LinkCard) => void = () => undefined;
    const fetchCard = vi.fn((url: string) => (url.endsWith('slow') ? new Promise<LinkCard>(resolve => (release = resolve)) : Promise.resolve(card(url))));
    const {result, rerender} = renderHook(({text}) => useLinkCard(text, [], fetchCard), {initialProps: {text: 'https://a.test/slow'}});
    await settle();
    rerender({text: 'https://a.test/fast'});
    await settle();
    expect(result.current.card?.uri).toBe('https://a.test/fast');
    await act(async () => release(card('https://a.test/slow')));
    expect(result.current.card?.uri).toBe('https://a.test/fast');
    rerender({text: ''});
    await act(async () => release(card('https://a.test/slow')));
    expect(result.current.card).toBeNull();
  });

  it('attached media suppresses fetching until it is removed', async () => {
    const fetchCard = vi.fn(async (url: string) => card(url));
    const {result, rerender} = renderHook(({media}) => useLinkCard('https://a.test/post', media, fetchCard), {initialProps: {media: [photo]}});
    await settle();
    expect(fetchCard).not.toHaveBeenCalled();
    expect(result.current.card).toBeNull();
    rerender({media: []});
    await settle();
    expect(result.current.card).not.toBeNull();
  });

  it('asks once for a link that is typed again within ten minutes', async () => {
    const fetchCard = vi.fn(async (url: string) => card(url));
    const {rerender} = renderHook(({text}) => useLinkCard(text, [], fetchCard), {initialProps: {text: 'https://a.test/post'}});
    await settle();
    rerender({text: ''});
    rerender({text: 'https://a.test/post'});
    await settle();
    expect(fetchCard).toHaveBeenCalledTimes(1);
  });

  it('without a way to fetch there is no card', async () => {
    const {result} = renderHook(() => useLinkCard('https://a.test/post', [], undefined));
    await settle();
    expect(result.current).toEqual({card: null, loading: false});
  });
});
