import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {resetLinkCards} from '../../../lib/composer/linkCard';
import {composerSlots} from '../composer/composerSlots';
import {LinkCardPreview, ComposerLinkCard} from '../composer/media/LinkCardView';
import {account, image, renderComposer, setupDom} from './composerFixtures';

vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const card = {uri: 'https://example.com/post', domain: 'example.com', title: 'A great post', description: 'About things', image: 'https://example.com/og.jpg'};
const facebook = account('fb1', 'FACEBOOK', {display_name: 'Page', content_types: ['facebook_post']});

// Ported from TryPost: tests/Browser/LinkCardPreviewTest.php (the hook's timing rules are in lib/composer/__tests__/linkCard.test.tsx).
describe('the link card', () => {
  it('shows the image, title, domain and description, with a remove button', async () => {
    const onRemove = vi.fn();
    render(<ComposerLinkCard card={card} testIdPrefix="card" onRemove={onRemove} />);
    expect(screen.getByTestId('card-title').textContent).toBe('A great post');
    expect(screen.getByAltText('A great post').getAttribute('src')).toBe(card.image);
    expect(screen.getByText('example.com')).toBeTruthy();
    await userEvent.setup().click(screen.getByTestId('card-remove'));
    expect(onRemove).toHaveBeenCalled();
  });

  it('offers to replace the card with media only when it can', async () => {
    const onReplace = vi.fn();
    const {rerender} = render(<ComposerLinkCard card={card} testIdPrefix="card" />);
    expect(screen.queryByTestId('card-replace')).toBeNull();
    rerender(<ComposerLinkCard card={card} testIdPrefix="card" onReplace={onReplace} replacing />);
    expect((screen.getByTestId('card-replace') as HTMLButtonElement).disabled).toBe(true);
    rerender(<ComposerLinkCard card={card} testIdPrefix="card" onReplace={onReplace} />);
    await userEvent.setup().click(screen.getByTestId('card-replace'));
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('draws a card without an image as a blank block', () => {
    render(<ComposerLinkCard card={{...card, image: null}} testIdPrefix="card" />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('the preview version shows the domain and a title that can lead', () => {
    render(<LinkCardPreview card={card} titleFirst boldTitle />);
    expect(screen.getByTestId('link-card-title').className).toContain('font-semibold');
    expect(screen.getByTestId('link-card').textContent).toContain('example.com');
  });

  it('the shared step editor shows no link card and the network card does', async () => {
    resetLinkCards();
    const fetchLinkCard = vi.fn(async () => card);
    const other = account('ig1', 'INSTAGRAM');
    const {user} = renderComposer({slots: composerSlots({fetchLinkCard}), socialAccounts: [facebook, other]});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-fb1'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    fireEvent.change(screen.getByTestId('composer-base-content'), {target: {value: 'Read https://example.com/post'}});
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(screen.queryByTestId('composer-base-link-card')).toBeNull();
    expect(fetchLinkCard).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('composer-next'));
    expect(await screen.findByTestId('composer-fb1-link-card', {}, {timeout: 2000})).toBeTruthy();
  });

  it('a single Facebook card shows its link card and removing it keeps the text', async () => {
    resetLinkCards();
    const fetchLinkCard = vi.fn(async () => card);
    const {user, onSubmit} = renderComposer({slots: composerSlots({fetchLinkCard}), socialAccounts: [facebook]});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-fb1'));
    await user.keyboard('{Escape}');
    fireEvent.change(screen.getByTestId('composer-caption-fb1'), {target: {value: 'Read https://example.com/post'}});
    expect(await screen.findByTestId('composer-fb1-link-card', {}, {timeout: 2000})).toBeTruthy();
    await user.click(screen.getByTestId('composer-fb1-link-card-remove'));
    expect(screen.queryByTestId('composer-fb1-link-card')).toBeNull();
    expect((screen.getByTestId('composer-caption-fb1') as HTMLTextAreaElement).value).toBe('Read https://example.com/post');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta.link_preview).toBe(false);
  });

  it('attached media suppresses the card', async () => {
    resetLinkCards();
    const fetchLinkCard = vi.fn(async () => card);
    const {user} = renderComposer({slots: composerSlots({fetchLinkCard}), socialAccounts: [facebook], initialDraft: {content: 'Read https://example.com/post', media: [image('a')], scheduled_at: null, label_ids: []}});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-fb1'));
    await user.keyboard('{Escape}');
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(fetchLinkCard).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-fb1-link-card')).toBeNull();
  });

  it('Instagram publishes no link card, so none is fetched for it', async () => {
    resetLinkCards();
    const fetchLinkCard = vi.fn(async () => card);
    const {user} = renderComposer({slots: composerSlots({fetchLinkCard}), socialAccounts: [account('ig1', 'INSTAGRAM')]});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    fireEvent.change(screen.getByTestId('composer-caption-ig1'), {target: {value: 'Read https://example.com/post'}});
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(fetchLinkCard).not.toHaveBeenCalled();
  });
});
