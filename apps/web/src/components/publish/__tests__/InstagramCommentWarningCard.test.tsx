import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {commentWasSkipped, INSTAGRAM_COMMENT_SKIPPED, InstagramCommentWarningCard} from '../InstagramCommentWarningCard';
import {installDomShims} from './libraryFixtures';

installDomShims();

const withComment = {thread_replies: [{text: 'Link in bio', media: []}]};

// Ported from TryPost: tests/Browser/InstagramCommentWarningCardTest.php.
describe('the first comment warning on a sent Instagram post', () => {
  it('says so on the card, with what to do in a popover', async () => {
    render(<InstagramCommentWarningCard postId="p1" post={{meta: withComment, errorContext: {[INSTAGRAM_COMMENT_SKIPPED]: true}}} />);
    expect(screen.getByTestId('post-comment-warning-p1').textContent).toBe('Warning');
    await userEvent.setup().click(screen.getByTestId('post-comment-warning-p1'));
    const popover = await screen.findByTestId('post-comment-warning-popover-p1');
    expect(popover.textContent).toContain('First comment not added');
    expect(popover.textContent).toContain("Instagram didn't return this post's ID, so Plunk couldn't add your first comment. Add it on Instagram.");
  });

  it('shows nothing for a post whose comment went out', () => {
    render(<InstagramCommentWarningCard postId="p2" post={{meta: withComment, errorContext: null}} />);
    expect(screen.queryByTestId('post-comment-warning-p2')).toBeNull();
  });

  it('shows nothing when there was no comment to skip', () => {
    expect(commentWasSkipped({meta: {}, errorContext: {[INSTAGRAM_COMMENT_SKIPPED]: true}})).toBe(false);
    expect(commentWasSkipped({meta: withComment, errorContext: {[INSTAGRAM_COMMENT_SKIPPED]: true}})).toBe(true);
  });
});
