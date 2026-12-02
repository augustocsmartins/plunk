import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {FacebookCoverWarningCard} from '../FacebookCoverWarningCard';
import {installDomShims} from './libraryFixtures';

installDomShims();

// Ported from TryPost: tests/Browser/FacebookCoverWarningCardTest.php.
describe('the cover warning on a sent Facebook Reel', () => {
  it('shows it under the time, with what to do in a popover', async () => {
    render(<FacebookCoverWarningCard postId="p1" />);
    expect(screen.getByTestId('post-facebook-cover-warning-p1').textContent).toBe('Warning');
    await userEvent.setup().click(screen.getByTestId('post-facebook-cover-warning-p1'));
    const popover = await screen.findByTestId('post-facebook-cover-warning-popover-p1');
    expect(popover.textContent).toContain('Cover not applied');
    expect(popover.textContent).toContain("Your cover image wasn't applied to this video. You can set it on Facebook.");
  });
});
