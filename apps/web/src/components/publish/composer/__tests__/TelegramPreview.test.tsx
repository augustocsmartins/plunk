import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {installDomShims} from '../../__tests__/libraryFixtures';
import {TELEGRAM_MAX_MEDIA, TelegramPreview} from '../previews/TelegramPreview';

installDomShims();

const channel = account('tg1', 'TELEGRAM', {display_name: 'Acme News', display_label: 'Acme News', username: 'acmenews', handle_label: '@acmenews'});
const draw = (props: Partial<Parameters<typeof TelegramPreview>[0]> = {}) => render(<TelegramPreview socialAccount={channel} content="Hello channel" media={[]} contentType="telegram_post" {...props} />);

// Ported from TryPost: resources/js/components/posts/previews/TelegramPreview.vue (stacked text post) and the "max 10 files" rule of TelegramPublisher.
describe('the Telegram preview', () => {
  it('shows the channel, its handle and the text', () => {
    draw();
    const preview = screen.getByTestId('telegram-preview');
    expect(preview.textContent).toContain('Acme News');
    expect(preview.textContent).toContain('@acmenews');
    expect(screen.getByTestId('telegram-preview-text').textContent).toBe('Hello channel');
  });

  it('shows no media block and no text line when there is neither', () => {
    draw({content: '  '});
    expect(screen.queryByTestId('telegram-preview-media')).toBeNull();
    expect(screen.queryByTestId('telegram-preview-text')).toBeNull();
  });

  it('shows the media of the album without a note up to ten files', () => {
    draw({media: Array.from({length: TELEGRAM_MAX_MEDIA}, (_, index) => image(`m${index}`))});
    expect(screen.getByTestId('telegram-preview-media')).toBeTruthy();
    expect(screen.queryByTestId('telegram-preview-media-cap')).toBeNull();
  });

  it('says the files after the tenth are not sent', () => {
    draw({media: Array.from({length: 13}, (_, index) => image(`m${index}`))});
    expect(screen.getByTestId('telegram-preview-media-cap').textContent).toBe('Telegram sends up to 10 files. The last 3 will not be sent.');
  });
});
