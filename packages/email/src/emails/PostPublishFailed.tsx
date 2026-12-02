import {Heading, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';
import {type PostMailPreview, PostPreviewCard} from './PostPublished';

export interface PostPublishFailedEmailProps {
  locale?: MailLocale;
  workspaceName: string;
  workspaceId?: string;
  channelName: string;
  networkLabel: string;
  preview: PostMailPreview;
  /** What the network or the job reported, already vetted for the user; the card is left out when there is none. */
  error: string | null;
  /** The post in the dashboard. */
  url: string;
}

export function PostPublishFailedEmail({locale = 'en', workspaceName, workspaceId, channelName, networkLabel, preview, error, url}: PostPublishFailedEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, 'post_publish_failed.heading')}</Heading>
        <Text className="mb-6 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'post_publish_failed.body', {workspace: workspaceName})}</Text>
        <PostPreviewCard locale={locale} channelName={channelName} networkLabel={networkLabel} preview={preview} error={error} />
        <Section className="mb-2 mt-6">
          <Link href={url} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
            {postMailText(locale, 'post_publish_failed.button')}
          </Link>
        </Section>
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default PostPublishFailedEmail;
