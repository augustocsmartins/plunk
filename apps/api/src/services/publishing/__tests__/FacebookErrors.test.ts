import {describe, expect, it} from 'vitest';

import {facebookErrorFor, FacebookPublishError, isRetryableUpload} from '../FacebookErrors.js';
import {GraphResponse} from '../GraphResponse.js';
import {TokenExpiredError} from '../PublishErrors.js';

const answer = (body: unknown, status = 400, headers: Record<string, string> = {}) => new GraphResponse(status, JSON.stringify(body), new Headers(headers));
const graphError = (error: Record<string, unknown>, status = 400, headers: Record<string, string> = {}) => answer({error}, status, headers);
const mapped = (response: GraphResponse): FacebookPublishError => {
  const error = facebookErrorFor(response);
  expect(error).toBeInstanceOf(FacebookPublishError);
  return error as FacebookPublishError;
};

// Ported from TryPost: tests/Unit/Exceptions/Social/FacebookPublishExceptionTest.php.
describe('the Graph error of a Facebook call', () => {
  it('maps code 1363031 to a media format error', () => {
    const error = mapped(graphError({message: 'x', type: 'FacebookApiException', code: 1363031}));
    expect(error).toMatchObject({userMessage: 'Unsupported file format.', category: 'media_format', platform: 'facebook'});
  });

  it('turns code 190 into an expired token', () => {
    const error = facebookErrorFor(graphError({message: 'Invalid OAuth access token.', type: 'FacebookApiException', code: 190}));
    expect(error).toBeInstanceOf(TokenExpiredError);
    expect(error).toMatchObject({message: 'Invalid OAuth access token.', platformErrorCode: '190'});
  });

  it.each([458, 459, 460, 463, 464, 467])('turns the session subcode %i into an expired token, whatever the code', subcode => {
    expect(facebookErrorFor(graphError({message: 'Session expired.', code: 102, error_subcode: subcode}))).toBeInstanceOf(TokenExpiredError);
  });

  it('does not expire the token for an OAuthException with another code', () => {
    const error = mapped(graphError({message: 'There was a problem uploading your video file.', type: 'OAuthException', code: 6000}));
    expect(error.category).toBe('media_format');
  });

  it('maps code 4 to a rate limit', () => {
    expect(mapped(graphError({message: 'Too many API calls.', code: 4}))).toMatchObject({category: 'rate_limit', userMessage: 'Too many API calls. Please try again later.'});
  });

  it('maps code 1363042 to a permission error', () => {
    expect(mapped(graphError({message: 'x', code: 1363042}))).toMatchObject({category: 'permission', userMessage: 'No permission to upload video here.'});
  });

  it('maps code 506 to a content policy error', () => {
    expect(mapped(graphError({message: 'Duplicate post.', code: 506}))).toMatchObject({category: 'content_policy', userMessage: 'Duplicate post detected. Please modify content.'});
  });

  it('keeps the message and an unknown category for a code nobody documented', () => {
    expect(mapped(graphError({message: 'An unexpected error occurred.', code: 9999999}))).toMatchObject({category: 'unknown', userMessage: 'An unexpected error occurred.'});
  });

  it('keeps the facebook-url subcode under code 200', () => {
    const error = mapped(graphError({message: 'Permissions error', type: 'OAuthException', code: 200, error_subcode: 1609008}));
    expect(error).toMatchObject({platformErrorCode: '200', platformErrorSubcode: '1609008', userMessage: 'Permissions error'});
  });

  it.each([
    ['scrape failed', {message: 'There was a problem scraping the URL.', code: 1609005}, true],
    ['invalid url', {message: 'The url you supplied is invalid', code: 1500}, true],
    ['facebook.com link', {message: 'Permissions error', code: 200, error_subcode: 1609008}, true],
    ['permissions error without the subcode', {message: 'Permissions error', code: 200}, false],
    ['duplicate post', {message: 'Duplicate post', code: 506}, false],
  ])('tells a link rejection (%s) from a failed post', (_name, error, rejectsLink) => {
    expect(mapped(graphError(error)).rejectsLink()).toBe(rejectsLink);
  });

  it('tells a refused parameter (code 100) from another refusal', () => {
    expect(mapped(graphError({message: 'Invalid parameter', code: 100})).rejectsParameter()).toBe(true);
    expect(mapped(graphError({message: 'Refused', code: 1363031})).rejectsParameter()).toBe(false);
  });

  it.each([
    ['unsupported video format', 1363024, true],
    ['video above the maximum size', 1363023, true],
    ['video below the minimum size', 1363022, true],
    ['file is not a valid video', 1363032, true],
    ['video too short', 1363025, true],
    ['video too long', 1363026, true],
    ['duplicate post', 506, true],
    ['user request limit', 17, true],
    ['Page BUC limit', 80001, true],
    ['Page BUC limit (80002, which TryPost leaves unmapped)', 80002, false],
    ['app request limit', 4, false],
    ['user or app Page limit', 32, false],
    ['application limit', 341, false],
    ['custom limit', 613, false],
    ['no video file in our request', 1363020, false],
    ['upload problem to retry and report', 6000, false],
    ['no permission to upload, fixed with a valid token', 1363042, false],
    ['undocumented reel encoding code', 1363047, false],
    ['undocumented caption code', 1390008, false],
    ['undocumented rate limit', 1349125, false],
  ])('marks only a Graph code caused by the Page as a network rejection (%s)', (_name, code, marked) => {
    expect(mapped(graphError({code, message: 'Rejected'})).isNetworkRejection()).toBe(marked);
  });

  it('carries the reset time a rate limit gives', () => {
    const usage = JSON.stringify({page_123: [{type: 'pages', estimated_time_to_regain_access: 30}]});
    const error = mapped(graphError({code: 80001, message: 'Limit'}, 400, {'X-Business-Use-Case-Usage': usage}));
    expect(error.isLimit()).toBe(true);
    expect(error.retryAt!.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
  });
});

describe('the answer of the resumable upload host (rupload)', () => {
  it.each([
    ['ProcessingFailedError', 'Facebook could not process this video. Make sure it meets the Reels requirements and try again.', 'media_format'],
    ['FileUrlProcessingError', 'We could not fetch the media to send to Facebook. Please try again.', 'media_format'],
    ['PartialRequestError', 'Facebook did not receive the whole video. Please try again.', 'server_error'],
    ['OffsetInvalidError', 'Facebook did not receive the whole video. Please try again.', 'server_error'],
    ['InvalidFileError', 'Facebook returned an error we could not identify. Please try again.', 'unknown'],
  ])('maps the documented type %s', (type, message, category) => {
    expect(mapped(answer({debug_info: {type, retriable: false, message: 'Failed'}}))).toMatchObject({userMessage: message, category, platformErrorCode: type});
  });

  it.each([['ProcessingFailedError'], ['PartialRequestError'], ['OffsetInvalidError']])('never marks %s as a network rejection', type => {
    expect(mapped(answer({debug_info: {type, message: 'Failed'}})).isNetworkRejection()).toBe(false);
  });

  it.each([[''], [['ProcessingFailedError']], [42]])('has no platform error code for the unusable type %j', type => {
    const error = mapped(answer({debug_info: {type, message: 'Failed'}}));
    expect(error).toMatchObject({platformErrorCode: null, category: 'unknown', userMessage: 'Facebook returned an error we could not identify. Please try again.'});
  });

  it('asks for a retry on a 5xx or a failure flagged retriable, and on nothing else', () => {
    expect(isRetryableUpload(answer({}, 503))).toBe(true);
    expect(isRetryableUpload(answer({debug_info: {retriable: true}}, 400))).toBe(true);
    expect(isRetryableUpload(answer({debug_info: {retriable: false}}, 400))).toBe(false);
  });
});
