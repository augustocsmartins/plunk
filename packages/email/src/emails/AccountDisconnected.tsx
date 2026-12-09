import {Heading, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';

export interface AccountDisconnectedEmailProps {
  locale?: MailLocale;
  workspaceName: string;
  workspaceId?: string;
  channelName: string;
  networkLabel: string;
  /** The channels page, where the account is reconnected. */
  url: string;
}

/** TryPost `AccountDisconnected` mail: sent to the workspace owner when a channel stops being usable. */
export function AccountDisconnectedEmail({locale = 'en', workspaceName, workspaceId, channelName, networkLabel, url}: AccountDisconnectedEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, 'account_disconnected.heading')}</Heading>
        <Text className="mb-4 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'account_disconnected.intro', {workspace: workspaceName})}</Text>
        <Section className="mb-4 rounded-lg px-6 py-5" style={{border: '1px solid #e5e7eb'}}>
          <Text className="mb-0 mt-0 text-base font-semibold text-gray-900">{channelName}</Text>
          {channelName !== networkLabel && <Text className="mb-0 mt-0.5 text-xs text-gray-500">{networkLabel}</Text>}
        </Section>
        <Text className="mb-1 mt-4 text-sm font-semibold text-gray-700">{postMailText(locale, 'account_disconnected.reasons_title')}</Text>
        <Text className="mb-0 mt-0 text-sm leading-relaxed text-gray-600">- {postMailText(locale, 'account_disconnected.reason_expired')}</Text>
        <Text className="mb-0 mt-0 text-sm leading-relaxed text-gray-600">- {postMailText(locale, 'account_disconnected.reason_revoked')}</Text>
        <Text className="mb-0 mt-0 text-sm leading-relaxed text-gray-600">- {postMailText(locale, 'account_disconnected.reason_error')}</Text>
        <Text className="mb-0 mt-4 text-base leading-relaxed text-gray-600">{postMailText(locale, 'account_disconnected.reconnect_cta')}</Text>
        <Section className="mb-2 mt-6">
          <Link href={url} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
            {postMailText(locale, 'account_disconnected.button')}
          </Link>
        </Section>
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default AccountDisconnectedEmail;
