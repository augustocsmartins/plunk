import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {account} from '../../../lib/composer/__fixtures__';
import {ComposerNetworkSettings} from '../composer/network-settings/ComposerNetworkSettings';
import {networkSettingsFor, registerNetworkSettings} from '../composer/network-settings/registry';
import {registerNetworkPreview, ComposerPreviews} from '../composer/previews/ComposerPreviews';
import {installDomShims} from './libraryFixtures';

installDomShims();

// The contract stage 5 plugs into (plan section 5): a network is registered once, with no `if (platform)` in the composer.
describe('the network settings registry', () => {
  const props = {account: account('x1', 'FACEBOOK'), contentType: 'facebook_post', meta: {}, issues: [], onMeta: () => undefined};

  it('has Instagram registered and no panel for a network that has none (Facebook, like TryPost)', () => {
    expect(networkSettingsFor('INSTAGRAM')).not.toBeNull();
    expect(networkSettingsFor('FACEBOOK')).toBeNull();
    render(<ComposerNetworkSettings {...props} />);
    expect(screen.getByTestId('composer-network-settings').children).toHaveLength(0);
  });

  it('draws the panel a network registers', () => {
    registerNetworkSettings('FACEBOOK', ({account: channel}) => <p data-testid="threads-panel">{channel.id}</p>);
    render(<ComposerNetworkSettings {...props} />);
    expect(screen.getByTestId('threads-panel').textContent).toBe('x1');
  });

  it('draws the preview a network registers and a plain card for one without', () => {
    const context: Parameters<typeof ComposerPreviews>[0] = {state: {content: 'Hello', media: [], scheduledAt: '', labelIds: [], selectedAccountIds: ['x1', 'x2'], overrides: {}}, accounts: [account('x1', 'THREADS'), account('x2', 'MASTODON' as never)], previewAccountId: 'x1'} as unknown as Parameters<typeof ComposerPreviews>[0];
    registerNetworkPreview('THREADS', () => <div data-testid="threads-preview" />);
    const {rerender} = render(<ComposerPreviews {...context} />);
    expect(screen.getByTestId('threads-preview')).toBeTruthy();
    rerender(<ComposerPreviews {...context} previewAccountId="x2" />);
    expect(screen.getByTestId('composer-preview-card').textContent).toBe('Hello');
  });
});
