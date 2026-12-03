import {Heading, Link, Section, Text} from '@react-email/components';
import * as React from 'react';
import {EmailLayout} from '../common/EmailLayout';
import {Footer} from '../common/Footer';
import {Header} from '../common/Header';
import {type MailLocale, postMailText} from '../lib/postMailTexts';
import {type PostMailPreview, PostPreviewCard} from './PostPublished';

export type PostCollaborationKind = 'post_approval_requested' | 'post_approved' | 'post_rejected' | 'post_note_added' | 'post_note_mentioned';

export interface PostCollaborationEmailProps {
  locale?: MailLocale;
  kind: PostCollaborationKind;
  /** The `:name`, `:email`, `:author` and `:workspace` replacements of the kind's texts. */
  replacements: Record<string, string>;
  workspaceId?: string;
  channelName: string;
  networkLabel: string;
  preview: PostMailPreview;
  /** Label and value rows under the preview (requested time, when it goes out). */
  details?: Array<{label: string; value: string}>;
  /** The note text, mentions written as `@Name`. */
  noteText?: string;
  url: string;
}

/**
 * The approval and note e-mails (TryPost `mail.post-approval-requested`, `post-approved`, `post-rejected`,
 * `post-note-added`, `post-note-mentioned`): a heading, a line about who did what, the post preview and a button.
 */
export function PostCollaborationEmail({locale = 'en', kind, replacements, workspaceId, channelName, networkLabel, preview, details = [], noteText, url}: PostCollaborationEmailProps) {
  return (
    <EmailLayout>
      <Header />
      <Section className="px-8 pb-10 pt-10">
        <Heading className="mb-2 mt-0 text-2xl font-semibold tracking-tight text-gray-900">{postMailText(locale, `${kind}.heading`)}</Heading>
        <Text className="mb-6 mt-0 text-base leading-relaxed text-gray-600">{postMailText(locale, `${kind}.body`, replacements)}</Text>
        {noteText ? (
          <Section className="mb-4 rounded-lg bg-gray-50 px-6 py-5" style={{border: '1px solid #e5e7eb'}}>
            <Text className="mb-0 mt-0 text-base leading-relaxed text-gray-900" style={{whiteSpace: 'pre-line'}}>
              {noteText}
            </Text>
          </Section>
        ) : null}
        <PostPreviewCard locale={locale} channelName={channelName} networkLabel={networkLabel} preview={preview} />
        {details.map(row => (
          <Text key={row.label} className="mb-1 mt-2 text-sm text-gray-600">
            <strong>{row.label}:</strong> {row.value}
          </Text>
        ))}
        <Section className="mb-2 mt-6">
          <Link href={url} className="inline-block rounded-md bg-gray-900 px-6 py-3 text-sm font-medium text-white no-underline">
            {postMailText(locale, `${kind}.button`)}
          </Link>
        </Section>
      </Section>
      <Footer workspaceId={workspaceId} />
    </EmailLayout>
  );
}

export default PostCollaborationEmail;
