import {randomUUID} from 'node:crypto';

import {PostPublishedEmail, PostPublishFailedEmail, postMailText} from '@plunk/email';
import {render} from '@react-email/components';
import React from 'react';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {buildAtRiskEmail} from '../../../jobs/upcoming-post-connections.js';
import {postPreview} from '../PostNotifications.js';

const prisma = getPrismaClient();
const published = (props: Record<string, unknown> = {}) =>
  render(React.createElement(PostPublishedEmail, {workspaceName: 'Acme Co', channelName: 'InboxPlacement.io', networkLabel: 'Facebook Page', preview: {text: 'Hello', image: null, attachment: null}, publishedUrl: 'https://example.com/p/1', ...props} as never));
const failed = (props: Record<string, unknown> = {}) =>
  render(React.createElement(PostPublishFailedEmail, {workspaceName: 'Acme Co', channelName: 'InboxPlacement.io', networkLabel: 'Facebook Page', preview: {text: 'Hello', image: null, attachment: null}, error: null, url: 'https://app.example.com/publish/sent?post=1', ...props} as never));

// Ported from TryPost: tests/Unit/Mail/PostPublishedTest.php, PostPublishFailedTest.php, Feature/Mail/PostPublicationPreviewTest.php and PostAtRiskTest.php.
describe('the post-published e-mail', () => {
  it('names the workspace, the channel and the network, and links to the post on the network', async () => {
    const html = await published();
    expect(html).toContain('Your post was published');
    expect(html).toContain('Your post in the Acme Co workspace has been published successfully.');
    expect(html).toContain('InboxPlacement.io');
    expect(html).toContain('Facebook Page');
    expect(html).toContain('href="https://example.com/p/1"');
    expect(html).toContain('View on social network');
  });

  it('leaves the network line out when the channel name is the network label, and the button out without a public link', async () => {
    const html = await published({channelName: 'Facebook Page', publishedUrl: null});
    expect(html.match(/Facebook Page/g)).toHaveLength(1);
    expect(html).not.toContain('View on social network');
  });

  it('speaks Portuguese when asked, with the TryPost wording', async () => {
    const html = await published({locale: 'pt-BR'});
    expect(html).toContain('Sua publicação foi ao ar');
    expect(html).toContain('Sua publicação na área de trabalho Acme Co foi publicada com sucesso.');
    expect(html).toContain('Ver na rede social');
  });

  it('shows the channel and the escaped post content separately', async () => {
    const html = await published({preview: {text: '<script>alert(1)</script> & more', image: null, attachment: null}});
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('shows a placeholder for a post with no text, or the attachment name when there is one', async () => {
    expect(await published({preview: {text: '', image: null, attachment: null}})).toContain('Post without text');
    expect(await published({preview: {text: '', image: null, attachment: 'brief.pdf'}})).toContain('brief.pdf');
    expect(await published({locale: 'pt-BR', preview: {text: '', image: null, attachment: null}})).toContain('Publicação sem texto');
  });

  it('shows the first image with its proportions and its escaped alternative text, even without a caption', async () => {
    const html = await published({preview: {text: '', image: {url: 'https://cdn.example.com/a.jpg', alt: 'A "cat"', width: 440}, attachment: null}});
    expect(html).toContain('src="https://cdn.example.com/a.jpg"');
    expect(html).toContain('width="440"');
    expect(html).toContain('alt="A &quot;cat&quot;"');
  });
});

describe('the post-failed e-mail', () => {
  it('shows the reason in its own card and links to the post in the dashboard', async () => {
    const html = await failed({error: 'Image is too large (max 8MB).'});
    expect(html).toContain('We could not publish your post in Acme Co.');
    expect(html).toContain('What went wrong');
    expect(html).toContain('Image is too large (max 8MB).');
    expect(html).toContain('href="https://app.example.com/publish/sent?post=1"');
    expect(html).toContain('View Post');
  });

  it('leaves the reason card out when there is none, and speaks Portuguese when asked', async () => {
    expect(await failed()).not.toContain('What went wrong');
    const html = await failed({locale: 'pt-BR', error: 'Falhou'});
    expect(html).toContain('Sua publicação falhou');
    expect(html).toContain('O que aconteceu');
    expect(html).toContain('Ver publicação');
  });
});

describe('the post preview of an e-mail', () => {
  it('scales the first image to fit 440 x 280 and keeps small ones as they are', () => {
    const base = {content: 'Hi', media: [{type: 'image', url: 'https://cdn.example.com/a.jpg', mime_type: 'image/jpeg', meta: {width: 880, height: 1200, alt_text: 'Alt'}}]};
    expect(postPreview(base).image).toEqual({url: 'https://cdn.example.com/a.jpg', alt: 'Alt', width: 205});
    expect(postPreview({...base, media: [{...base.media[0]!, meta: {width: 100, height: 100}}]}).image?.width).toBe(100);
    expect(postPreview({...base, media: [{...base.media[0]!, meta: {}}]}).image?.width).toBe(240);
  });

  it('does not render a video as an image and keeps its file name', () => {
    const preview = postPreview({content: '', media: [{type: 'video', url: 'https://cdn.example.com/v.mp4', mime_type: 'video/mp4', original_filename: 'clip.mp4'}]});
    expect(preview).toEqual({text: '', image: null, attachment: 'clip.mp4'});
  });

  it('reads the text the way the networks do and limits it to 500 characters', () => {
    expect(postPreview({content: 'a<br>b', media: []}).text).toBe('a\nb');
    const long = postPreview({content: 'x'.repeat(600), media: []}).text;
    expect(long).toBe(`${'x'.repeat(500)}...`);
  });
});

describe('the posts-at-risk e-mail', () => {
  async function setup() {
    const {workspace, user} = await factories.createUserWithWorkspace({}, {name: 'Acme Co'});
    const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: `ig-${randomUUID()}`, accessToken: 'enc', displayName: 'Acme IG', timezone: 'Asia/Tokyo'}});
    const at = (hour: number, minute: number) => new Date(Date.UTC(2037, 0, 5, hour, minute));
    const post = (when: Date) => prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, platform: 'INSTAGRAM', contentType: 'instagram_feed', status: 'scheduled', scheduledAt: when, media: [], meta: {}} as never});
    return {workspace, user, account, post, at};
  }

  it('renders the subject and the body listing the account and its post times in the channel zone', async () => {
    const {workspace, user, post, at} = await setup();
    const one = await post(at(5, 30));
    const email = await buildAtRiskEmail(workspace.id, user.id, [one.id]);
    expect(email?.subject).toBe('1 post is at risk in Acme Co');
    const html = await render(email!.element);
    expect(html).toContain('Posts May Fail to Publish');
    expect(html).toContain('Acme IG');
    expect(html).toContain('1 post scheduled: 14:30 (Asia/Tokyo)');
    expect(html).toContain('Reconnect Accounts');
  });

  it('uses the plural subject and lists every time of the channel', async () => {
    const {workspace, user, post, at} = await setup();
    const ids = [(await post(at(5, 30))).id, (await post(at(6, 0))).id];
    const email = await buildAtRiskEmail(workspace.id, user.id, ids);
    expect(email?.subject).toBe('2 posts are at risk in Acme Co');
    expect(await render(email!.element)).toContain('2 posts scheduled: 14:30, 15:00 (Asia/Tokyo)');
  });

  it('keeps the subject on the count seen at dispatch even if a row disappears before send', async () => {
    const {workspace, user, post, at} = await setup();
    const one = await post(at(5, 30));
    await prisma.post.delete({where: {id: one.id}});
    const email = await buildAtRiskEmail(workspace.id, user.id, [one.id], 1);
    expect(email?.subject).toBe('1 post is at risk in Acme Co');
  });

  it('renders without crashing when no post resolves or the account is deleted before send', async () => {
    const {workspace, user, account, post, at} = await setup();
    expect((await buildAtRiskEmail(workspace.id, user.id, [randomUUID()], 0))?.subject).toBe('0 posts are at risk in Acme Co');
    const one = await post(at(5, 30));
    await prisma.socialAccount.delete({where: {id: account.id}});
    const html = await render((await buildAtRiskEmail(workspace.id, user.id, [one.id]))!.element);
    expect(html).not.toContain('scheduled: 14:30');
  });

  it('is not sent to a recipient who turned the account e-mails off', async () => {
    const {workspace, user, post, at} = await setup();
    await prisma.notificationPreference.create({data: {userId: user.id, accountDisconnected: false}});
    expect(await buildAtRiskEmail(workspace.id, user.id, [(await post(at(5, 30))).id])).toBeNull();
  });
});

describe('the mail texts', () => {
  it('take :name replacements and pick the singular form only for one', () => {
    expect(postMailText('en', 'post_at_risk.subject', {count: 1, workspace: 'A'}, 1)).toBe('1 post is at risk in A');
    expect(postMailText('en', 'post_at_risk.subject', {count: 0, workspace: 'A'}, 0)).toBe('0 posts are at risk in A');
    expect(postMailText('pt-BR', 'post_at_risk.subject', {count: 2, workspace: 'A'}, 2)).toBe('2 publicações em risco em A');
    expect(postMailText('pt-BR', 'post_publish_failed.subject', {workspace: 'A'})).toBe('Sua publicação falhou em A');
  });
});
