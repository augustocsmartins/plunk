import {Heading, Img, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';

export interface PostMailPreview {
  /** The plain-text excerpt of the post (at most 500 characters). */
  text: string;
  image: {url: string; alt: string; width: number} | null;
  /** The file name shown when the post has no text and its first media is not an image. */
  attachment: string | null;
}

export interface PostPublishedEmailProps {
  locale?: MailLocale;
  workspaceName: string;
  workspaceId?: string;
  /** The channel's display name and the network's label. */
  channelName: string;
  networkLabel: string;
  preview: PostMailPreview;
  /** The post on the network; the button is left out when there is none. */
  publishedUrl: string | null;
}

/** The post preview card both publishing e-mails share (TryPost `mail.post-published` and `mail.post-publish-failed`). */
export function PostPreviewCard({locale, channelName, networkLabel, preview, error}: {locale: MailLocale; channelName: string; networkLabel: string; preview: PostMailPreview; error?: string | null}) {
  return (
    <>
      <Section className="mb-4 rounded-lg px-6 py-5" style={{border: '1px solid #e5e7eb'}}>
        <Text className="mb-0 mt-0 text-base font-semibold text-gray-900">{channelName}</Text>
        {channelName !== networkLabel && <Text className="mb-0 mt-0.5 text-xs text-gray-500">{networkLabel}</Text>}
        {preview.text !== '' && (
          <Text className="mb-0 mt-5 text-base leading-relaxed text-gray-900" style={{whiteSpace: 'pre-line'}}>
            {preview.text}
          </Text>
        )}
        {preview.image ? (
          <Img src={preview.image.url} alt={preview.image.alt} width={preview.image.width} style={{marginTop: 20}} />
        ) : preview.text === '' ? (
          <Text className="mb-0 mt-5 text-sm text-gray-500">{preview.attachment || postMailText(locale, 'post_preview.no_text')}</Text>
        ) : null}
      </Section>
      {error ? (
        <Section className="mb-4 rounded-lg bg-gray-50 px-6 py-5" style={{border: '1px solid #e5e7eb'}}>
          <Text className="mb-0 mt-0 text-sm font-semibold" style={{color: '#7f0f00'}}>
            {postMailText(locale, 'post_preview.error')}
          </Text>
          <Text className="mb-0 mt-1.5 text-sm leading-relaxed text-gray-900">{error}</Text>
        </Section>
      ) : null}
    </>
  );
}

export function PostPublishedEmail({locale = 'en', workspaceName, workspaceId, channelName, networkLabel, preview, publishedUrl}: PostPublishedEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, 'post_published.heading')}</Heading>
        <Text className="mb-6 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'post_published.body', {workspace: workspaceName})}</Text>
        <PostPreviewCard locale={locale} channelName={channelName} networkLabel={networkLabel} preview={preview} />
        {publishedUrl && (
          <Section className="mb-2 mt-6">
            <Link href={publishedUrl} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
              {postMailText(locale, 'post_published.button')}
            </Link>
          </Section>
        )}
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default PostPublishedEmail;
