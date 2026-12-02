import {describe, expect, it} from 'vitest';

import {cleanPublishHref, detailsHref, hrefForCopy, landingAfterDelete, landingAfterSave, readEditId, safeReturnPath, tabForStatus} from '../returnTo';

const uuid = '6f1f3c1e-5a3b-4a52-9c1c-0d1f0a2b3c4d';

// Ported from TryPost: tests/Feature/Posts/PublishPageRedirectsTest.php (17 cases). The composer opens over the page, so the redirects of the
// Laravel controllers become the address the page moves to (or null: stay as it was).
describe('where the Publish pages go after a save', () => {
  it('scheduling an edit from the channel page returns to that page queue tab without the edit param', () => {
    expect(landingAfterSave({pathname: '/publish/drafts', query: {channel: 'c1', edit: 'p1'}}, {status: 'scheduled'})).toBe('/publish/queue?channel=c1');
  });

  it('saving a draft from the all channels page keeps the tab and filters but drops the edit param', () => {
    expect(landingAfterSave({pathname: '/publish/drafts', query: {'labels[]': ['l1'], untagged: '1', edit: 'p1'}}, {status: 'draft'})).toBe('/publish/drafts?labels%5B%5D=l1&untagged=1');
  });

  it('a reconnect save that lost the edit opens the current post on its channel with the original filters', () => {
    expect(detailsHref({id: 'p1', status: 'draft', socialAccountId: 'c9'}, {pathname: '/publish/drafts', query: {'labels[]': ['l1'], channel: 'c1', edit: 'p1'}})).toBe('/publish/drafts?labels%5B%5D=l1&channel=c9&post=p1');
  });

  it('saving an edit from another page of the app returns to that page as it was', () => {
    expect(landingAfterSave({pathname: '/analytics', query: {range: '7d'}}, {status: 'scheduled'})).toBeNull();
  });

  it('returning to the publish page drops the post details deep link', () => {
    expect(cleanPublishHref({pathname: '/publish/sent', query: {post: 'p1', channel: 'c1'}})).toBe('/publish/sent?channel=c1');
  });

  it('creating from the channel page returns to that page', () => {
    expect(landingAfterSave({pathname: '/publish/queue', query: {channel: 'c1'}}, {status: 'scheduled'})).toBe('/publish/queue?channel=c1');
  });

  it('a post created from another page of the app returns to that page as it was', () => {
    expect(landingAfterSave({pathname: '/dashboard', query: {}}, {status: 'draft'})).toBeNull();
    expect(landingAfterSave({pathname: '/publish/calendar', query: {view: 'week'}}, {status: 'scheduled'})).toBeNull();
    expect(landingAfterSave({pathname: '/publish/board', query: {group: 'tag'}}, {status: 'draft'})).toBeNull();
  });

  it('a page named by a referer on another host is returned to on this app', () => {
    expect(safeReturnPath('https://elsewhere.example/publish/queue?channel=c1')).toBe('/publish/queue?channel=c1');
  });

  it('a page with a dotted query key is returned to with that key as it was', () => {
    expect(safeReturnPath('/publish/queue?filter.name=a.b&x=1')).toBe('/publish/queue?filter.name=a.b&x=1');
    expect(cleanPublishHref({pathname: '/publish/queue', query: {'filter.name': 'a.b', edit: 'p1'}})).toBe('/publish/queue?filter.name=a.b');
  });

  it('on an app served from a subfolder a page is returned to without doubling the base path', () => {
    expect(safeReturnPath('/app/publish/queue?channel=c1', {basePath: '/app'})).toBe('/publish/queue?channel=c1');
    expect(safeReturnPath('https://host.example/app/publish/queue', {basePath: '/app/'})).toBe('/publish/queue');
    expect(safeReturnPath('/application/x', {basePath: '/app'})).toBe('/application/x');
  });

  it('deleting from the channel page returns to that page', () => {
    expect(landingAfterDelete({pathname: '/publish/queue', query: {channel: 'c1', post: 'p1'}})).toBe('/publish/queue?channel=c1');
  });

  it('deleting from another page of the app returns to that page', () => {
    expect(landingAfterDelete({pathname: '/analytics', query: {range: '7d'}})).toBeNull();
  });

  it('deleting from a calendar returns to that calendar as it was', () => {
    expect(landingAfterDelete({pathname: '/publish/calendar', query: {view: 'month', day: '2030-01-07', 'channels[]': ['c1'], post: 'p1'}})).toBe('/publish/calendar?view=month&day=2030-01-07&channels%5B%5D=c1');
  });

  it('duplicating from the channel page opens the copy on that page', () => {
    expect(hrefForCopy({pathname: '/publish/queue', query: {channel: 'c1'}}, 'copy1')).toBe('/publish/queue?channel=c1&edit=copy1');
    expect(hrefForCopy({pathname: '/publish/board', query: {group: 'tag'}}, 'copy1')).toBe('/publish/board?group=tag&edit=copy1');
  });

  it('duplicating outside the publish page opens the copy through its edit route', () => {
    expect(hrefForCopy({pathname: '/analytics', query: {range: '7d'}}, 'copy1')).toBe('/publish/drafts?edit=copy1');
  });

  it('a referer on another host never becomes the redirect target', () => {
    for (const value of ['https://evil.example/steal', '//evil.example/steal', 'http://evil.example']) {
      const target = safeReturnPath(value);
      expect(target === null || (target.startsWith('/') && !target.startsWith('//'))).toBe(true);
    }
    expect(safeReturnPath('javascript:alert(1)')).toBeNull();
    expect(safeReturnPath('')).toBeNull();
    expect(safeReturnPath(null)).toBeNull();
  });

  it('a malformed edit id is ignored instead of failing the page', () => {
    expect(readEditId({edit: 'not-a-uuid'})).toBeNull();
    expect(readEditId({edit: ['x', uuid]})).toBeNull();
    expect(readEditId({})).toBeNull();
    expect(readEditId({edit: uuid})).toBe(uuid);
  });
});

describe('the tab a post lands on', () => {
  it.each([
    ['draft', 'drafts'],
    ['scheduled', 'queue'],
    ['publishing', 'queue'],
    ['published', 'sent'],
    ['failed', 'sent'],
  ] as const)('%s lands on %s', (status, tab) => expect(tabForStatus(status)).toBe(tab));

  it('every way of scheduling from the editor lands on the queue tab, and publishing now too', () => {
    for (const status of ['scheduled', 'publishing'] as const) expect(landingAfterSave({pathname: '/publish/drafts', query: {edit: 'p1'}}, {status})).toBe('/publish/queue');
  });

  it('destroying never leaves the address on the post that was deleted, and the query keeps its own keys', () => {
    expect(landingAfterDelete({pathname: '/publish/sent', query: {post: 'p1', tz: 'UTC'}})).toBe('/publish/sent?tz=UTC');
    expect(landingAfterDelete({pathname: '/publish/queue', query: {'a.b': '1', 'labels[]': ['x', 'y']}})).toBe('/publish/queue?a.b=1&labels%5B%5D=x&labels%5B%5D=y');
  });
});
