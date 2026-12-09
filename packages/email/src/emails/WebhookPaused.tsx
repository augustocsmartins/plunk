import {Heading, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';

export interface WebhookPausedEmailProps {
  locale?: MailLocale;
  workspaceId?: string;
  endpoint: string;
  /** The webhook's page in the dashboard. */
  url: string;
}

/** TryPost `WebhookPausedMail`: sent to the workspace owner when a webhook stops after five failed deliveries in a row. */
export function WebhookPausedEmail({locale = 'en', workspaceId, endpoint, url}: WebhookPausedEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, 'webhook_paused.heading')}</Heading>
        <Text className="mb-2 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'webhook_paused.body')}</Text>
        <Text className="mb-4 mt-0 text-sm text-gray-500" style={{wordBreak: 'break-all'}}>{endpoint}</Text>
        <Text className="mb-0 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'webhook_paused.next_steps')}</Text>
        <Section className="mb-2 mt-6">
          <Link href={url} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
            {postMailText(locale, 'webhook_paused.button')}
          </Link>
        </Section>
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default WebhookPausedEmail;
