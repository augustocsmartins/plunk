import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {YouTubeCoverWarningCard, type YouTubeThumbnailWarning} from '../YouTubeCoverWarningCard';
import {installDomShims} from './libraryFixtures';

installDomShims();

// Ported from TryPost: tests/Browser/YouTubeCoverWarningCardTest.php.
describe('the cover warning on a sent YouTube Short', () => {
  it('shows it under the time, with the reason and the way to verify the channel in a popover', async () => {
    render(<YouTubeCoverWarningCard postId="p1" warning="forbidden" />);
    expect(screen.getByTestId('post-cover-warning-p1').textContent).toBe('Warning');
    await userEvent.setup().click(screen.getByTestId('post-cover-warning-p1'));
    const popover = await screen.findByTestId('post-cover-warning-popover-p1');
    expect(popover.textContent).toContain('Cover not applied');
    expect(screen.getByTestId('post-cover-warning-reason-p1').textContent).toBe("Your YouTube channel isn't verified yet. To publish with your own cover, verify it at youtube.com/verify");
    const link = screen.getByTestId('post-cover-warning-verify-p1');
    expect(link.getAttribute('href')).toBe('https://www.youtube.com/verify');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it.each([
    ['daily_limit', "Your channel reached YouTube's daily limit"],
    ['invalid_image', "YouTube couldn't read your cover image."],
    ['failed', "YouTube didn't apply your cover image."],
  ] satisfies Array<[YouTubeThumbnailWarning, string]>)('says what happened for %s', async (warning, text) => {
    render(<YouTubeCoverWarningCard postId="p2" warning={warning} />);
    await userEvent.setup().click(screen.getByTestId('post-cover-warning-p2'));
    expect((await screen.findByTestId('post-cover-warning-reason-p2')).textContent).toContain(text);
    expect(screen.queryByTestId('post-cover-warning-verify-p2')).toBeNull();
  });
});
