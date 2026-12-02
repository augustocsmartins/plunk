import {Heading, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';

export interface PostAtRiskGroup {
  channelName: string;
  networkLabel: string;
  postCount: number;
  /** The scheduled clock times in `timezone`, joined with ", ". */
  times: string;
  /** The zone the times are in (the channel's: Plunk users have no zone of their own). */
  timezone: string;
}

export interface PostAtRiskEmailProps {
  locale?: MailLocale;
  workspaceName: string;
  workspaceId?: string;
  groups: PostAtRiskGroup[];
  /** The channels page, where the accounts are reconnected. */
  url: string;
}

export function PostAtRiskEmail({locale = 'en', workspaceName, workspaceId, groups, url}: PostAtRiskEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, 'post_at_risk.heading')}</Heading>
        <Text className="mb-4 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, 'post_at_risk.intro', {workspace: workspaceName})}</Text>
        {groups.map(group => (
          <Section key={`${group.channelName}-${group.times}`} className="mb-4 rounded-lg px-6 py-5" style={{border: '1px solid #e5e7eb'}}>
            <Text className="mb-0 mt-0 text-base font-semibold text-gray-900">{group.channelName}</Text>
            {group.channelName !== group.networkLabel && <Text className="mb-0 mt-0.5 text-xs text-gray-500">{group.networkLabel}</Text>}
            <Text className="mb-0 mt-3 text-sm text-gray-500">
              {postMailText(locale, 'post_at_risk.posts_label', {count: group.postCount, times: group.times, timezone: group.timezone}, group.postCount)}
            </Text>
          </Section>
        ))}
        <Text className="mb-0 mt-4 text-base leading-relaxed text-gray-600">{postMailText(locale, 'post_at_risk.reconnect_cta')}</Text>
        <Section className="mb-2 mt-6">
          <Link href={url} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
            {postMailText(locale, 'post_at_risk.button')}
          </Link>
        </Section>
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default PostAtRiskEmail;
