import {render, screen} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {describe, expect, it, vi} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {initialState} from '../../../../lib/composer/composition';
import {ComposerPreviews, previewFor} from '../previews/ComposerPreviews';
import '../network-settings/registerNetworks';
import {networkSettingsFor} from '../network-settings/registry';

vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

const NETWORKS = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'] as const;

// Stage 5, task A5: every network has its row in the preview registry and the four with option panels in the settings registry, so a
// network block only fills in its own files. Ported from TryPost: ComposerNetworkCardsTest and ComposerPreviewTest (the per network chrome).
describe('network registries', () => {
  it('has a preview for each network', () => {
    for (const platform of NETWORKS) expect(previewFor(platform), platform).not.toBeNull();
  });

  it('has an option panel for Instagram, Threads, TikTok, YouTube and Pinterest, and none for Facebook and Telegram', () => {
    for (const platform of ['INSTAGRAM', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST'] as const) expect(networkSettingsFor(platform), platform).not.toBeNull();
    for (const platform of ['FACEBOOK', 'TELEGRAM'] as const) expect(networkSettingsFor(platform), platform).toBeNull();
  });

  it('draws the preview of the network of each selected card with its own test id and label', () => {
    for (const platform of NETWORKS.filter(item => item !== 'INSTAGRAM')) {
      const channel = account(`${platform.toLowerCase()}1`, platform);
      const state = {...initialState(), content: 'Hello from the card', media: [image('a')], selectedAccountIds: [channel.id]};
      const props = {state, accounts: [channel], previewAccountId: channel.id} as unknown as ComponentProps<typeof ComposerPreviews>;
      const {unmount} = render(<ComposerPreviews {...props} />);
      expect(screen.getByTestId(`${platform.toLowerCase()}-preview`).textContent).toContain('Hello from the card');
      unmount();
    }
  });
});
