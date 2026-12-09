import type {InstagramInboxConversation, InstagramInboxThread} from '@plunk/types';
import {Button, Card, EmptyState, Label, Skeleton, Textarea} from '@plunk/ui';
import {Inbox as InboxIcon, Send} from 'lucide-react';
import {NextSeo} from 'next-seo';
import Link from 'next/link';
import {useRef, useState} from 'react';

import {AiSuggest} from '../../components/AiSuggest';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../lib/hooks/useConfig';
import {useInstagramInbox} from '../../lib/hooks/useInstagramInbox';
import {useSocialChannels} from '../../lib/hooks/useSocialChannels';
import {useTranslation} from '../../lib/i18n';

const ERROR_MESSAGES: Record<string, string> = {
  WINDOW_CLOSED: 'The Instagram messaging window is closed.',
  WINDOW_EXPIRED: 'The Instagram messaging window is closed.',
  THREAD_REFUSED: 'Instagram refused the reply.',
  REQUEST_REJECTED: 'Instagram refused the reply.',
  HOLD_EXPIRED: 'The scheduled reply expired.',
  CONVERSATION_DETAILS_UNAVAILABLE: 'Conversation details unavailable',
  CONVERSATION_UNAVAILABLE: 'This conversation is unavailable.',
  OWNERSHIP_UNAVAILABLE: 'This workspace does not have access to this Instagram inbox.',
  OWNERSHIP_LOST: 'This workspace does not have access to this Instagram inbox.',
  META_UNAVAILABLE: 'Instagram is temporarily unavailable.',
};

function errorInfo(error: unknown) {
  return (error instanceof Error ? error : {}) as {status?: number; reason?: string};
}

function describeError(error: unknown) {
  const {status, reason} = errorInfo(error);
  if (reason && ERROR_MESSAGES[reason]) return ERROR_MESSAGES[reason];
  if (status === 429) return 'Too many Instagram requests. Try again shortly.';
  return 'Could not load the Instagram inbox. Try again.';
}

export default function InstagramInboxPage() {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  const {data: config} = useConfig();
  return (
    <DashboardLayout>
      <NextSeo title={t('Inbox')} />
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 sm:text-3xl">{t('Inbox')}</h1>
          <p className="mt-1 text-sm text-neutral-500">{t('Read and reply to Instagram conversations.')}</p>
        </div>
        {config && !config.features.socialChannels?.enabled ? (
          <EmptyState icon={InboxIcon} title={t('Instagram inbox is unavailable')} />
        ) : activeWorkspace && config ? (
          <WorkspaceInbox key={activeWorkspace.id} workspaceId={activeWorkspace.id} />
        ) : <Skeleton className="h-28 w-full" />}
      </div>
    </DashboardLayout>
  );
}

function WorkspaceInbox({workspaceId}: {workspaceId: string}) {
  const {t} = useTranslation();
  const {channels, isLoading, error, mutate} = useSocialChannels(workspaceId);
  const [accountId, setAccountId] = useState('');
  const accounts = channels.filter(account => account.platform === 'INSTAGRAM' && account.status === 'CONNECTED' &&
    account.automation?.mode === 'ACTIVE' && !account.automation.draining);
  const selected = accounts.find(account => account.id === accountId);

  if (isLoading) return <Skeleton className="h-28 w-full" />;
  if (error) return <p role="alert" className="text-sm text-red-600">{t('Could not load Instagram accounts.')} <Button variant="ghost" onClick={() => void mutate()}>{t('Try again')}</Button></p>;
  if (!accounts.length) return (
    <Card className="p-6">
      <EmptyState icon={InboxIcon} title={t('No active Instagram accounts')}
        description={t('Activate an Instagram account in Social channels to open its inbox.')} />
      <div className="flex justify-center"><Button asChild variant="outline"><Link href="/settings?tab=social">{t('Social channels')}</Link></Button></div>
    </Card>
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="inbox-account">{t('Instagram account')}</Label>
        <select id="inbox-account" value={selected?.id ?? ''} onChange={event => setAccountId(event.target.value)}
          className="block h-9 w-full max-w-xs rounded-md border border-neutral-200 bg-white px-3 text-sm">
          <option value="">{t('Select an Instagram account')}</option>
          {accounts.map(account => <option key={account.id} value={account.id}>{account.username ? `@${account.username}` : account.displayName ?? account.platformUserId}</option>)}
        </select>
      </div>
      {selected && <AccountInbox key={selected.id} workspaceId={workspaceId} accountId={selected.id} />}
    </div>
  );
}

function AccountInbox({workspaceId, accountId}: {workspaceId: string; accountId: string}) {
  const {t} = useTranslation();
  const [conversation, setConversation] = useState<InstagramInboxConversation | null>(null);
  const {pages, thread, send} = useInstagramInbox(workspaceId, accountId, conversation?.detailsUnavailable ? null : conversation?.id ?? null);
  const list = [...new Map(pages.data?.flatMap(page => page.data.conversations).map(row => [row.id, row])).values()];
  const name = (row: InstagramInboxConversation) => row.contact?.username ? `@${row.contact.username}` : row.contact?.id ?? t('Conversation details unavailable');
  return (
    <Card className="grid min-h-[28rem] overflow-hidden md:grid-cols-[minmax(15rem,1fr)_minmax(0,2fr)]">
      <div className="max-h-[30rem] overflow-y-auto border-b md:border-r md:border-b-0">
        <h2 className="border-b px-4 py-3 text-sm font-semibold">{t('Conversations')}</h2>
        {pages.error ? (
          <div className="p-4 text-sm" role="alert">{t(describeError(pages.error))} <Button variant="ghost" onClick={() => void pages.mutate()}>{t('Try again')}</Button></div>
        ) : pages.isLoading ? <Skeleton className="m-4 h-14" /> : (
          <>
            {!list.length && <p className="p-4 text-sm text-neutral-500">{t('No conversations yet.')}</p>}
            {list.map(row => (
              <button type="button" key={row.id} onClick={() => setConversation(row)}
                aria-label={name(row)} aria-pressed={conversation?.id === row.id}
                className="block w-full border-b px-4 py-3 text-left hover:bg-neutral-50 aria-pressed:bg-neutral-100">
                <span className="block truncate text-sm font-medium">{name(row)}</span>
                {row.lastMessage?.text && <span className="block truncate text-xs text-neutral-500">{row.lastMessage.text}</span>}
              </button>
            ))}
            {pages.data?.at(-1)?.data.nextCursor && (
              <Button variant="ghost" className="m-2" disabled={pages.isValidating} onClick={() => void pages.setSize(pages.size + 1)}>{t('Load more conversations')}</Button>
            )}
          </>
        )}
      </div>
      {pages.error || !conversation ? (
        <p className="self-center p-6 text-center text-sm text-neutral-500">{t('Select a conversation')}</p>
      ) : conversation.detailsUnavailable || thread.error ? (
        <div role="status" className="self-center p-6 text-center text-sm text-neutral-500">
          {t(conversation.detailsUnavailable ? 'Conversation details unavailable' : describeError(thread.error))}
          {!conversation.detailsUnavailable && <Button variant="ghost" onClick={() => void thread.mutate()}>{t('Try again')}</Button>}
        </div>
      ) : thread.data ? <Conversation key={conversation.id} workspaceId={workspaceId} accountId={accountId} thread={thread.data.data} send={send} /> : <Skeleton className="m-4 h-36" />}
    </Card>
  );
}

function Conversation({workspaceId, accountId, thread, send}: {workspaceId: string; accountId: string; thread: InstagramInboxThread; send: ReturnType<typeof useInstagramInbox>['send']}) {
  const {t, locale} = useTranslation();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const formatter = new Intl.DateTimeFormat(locale, {dateStyle: 'short', timeStyle: 'short'});

  async function submit() {
    const text = draft.trim();
    if (pending.current || !text || !thread.windowOpen) return;
    pending.current = true;
    setSending(true);
    setNotice('');
    setDraft('');
    try {
      const result = await send(text, window.crypto.randomUUID());
      if (result.status === 'UNCERTAIN') setNotice('Delivery could not be confirmed.');
      if (result.status === 'SCHEDULED' || result.status === 'RESERVED') setNotice('Delivery is pending.');
    } catch (error) {
      const {status, reason} = errorInfo(error);
      if ((status && status < 500) || (reason && reason !== 'META_UNAVAILABLE')) {
        setDraft(draft);
        setNotice(reason && ERROR_MESSAGES[reason] ? ERROR_MESSAGES[reason] : 'Could not send the reply. Try again.');
      } else {
        setNotice('Delivery could not be confirmed.');
      }
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return (
    <section className="flex min-w-0 flex-col">
      <h2 className="border-b px-4 py-3 text-sm font-semibold">{thread.contact.username ? `@${thread.contact.username}` : thread.contact.id}</h2>
      <div className="flex max-h-96 flex-1 flex-col gap-3 overflow-y-auto p-4" aria-label={t('Messages')}>
        {!thread.messages.length && <p className="text-sm text-neutral-500">{t('No messages yet.')}</p>}
        {thread.messages.map(message => (
          <div key={message.id} className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${message.fromMe ? 'self-end bg-neutral-900 text-white' : 'self-start bg-neutral-100 text-neutral-900'}`}>
            <p className="whitespace-pre-wrap break-words">{message.text || t('Message content unavailable')}</p>
            {message.createdTime && !Number.isNaN(Date.parse(message.createdTime)) && <time dateTime={message.createdTime} className="mt-1 block text-xs opacity-70">{formatter.format(new Date(message.createdTime))}</time>}
          </div>
        ))}
      </div>
      <form className="space-y-2 border-t p-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
        {thread.sendsToReview.some(send => send.status === 'UNCERTAIN') ? (
          <p role="status" className="text-sm text-amber-700">{t('Delivery could not be confirmed.')}</p>
        ) : thread.sendsToReview.length > 0 && <p role="status" className="text-sm text-amber-700">{t('Delivery is pending.')}</p>}
        {notice && !(notice === 'Delivery could not be confirmed.' && thread.sendsToReview.some(send => send.status === 'UNCERTAIN')) &&
          <p role="status" className="text-sm text-amber-700">{t(notice)}</p>}
        {!thread.windowOpen && <p role="status" className="text-sm text-amber-700">{t('The Instagram messaging window is closed.')}</p>}
        <Label htmlFor="inbox-reply">{t('Reply on Instagram')}</Label>
        <AiSuggest path={`/workspaces/${workspaceId}/social-channels/${accountId}/inbox/${encodeURIComponent(thread.id)}/ai/suggest-reply`} body={{confirm_share: true}}
          label={t('Suggest a reply')} notice={t('The conversation text is sent to the AI provider.')} disabled={sending || !thread.windowOpen || !thread.messages.length}
          canUse={text => (text.length > 1000 ? t('This suggestion is longer than the {limit}-character limit of the message.', {limit: 1000}) : null)}
          onPick={setDraft} />
        <div className="flex items-end gap-2">
          <Textarea id="inbox-reply" rows={2} maxLength={1000} value={draft} disabled={sending || !thread.windowOpen}
            onChange={event => setDraft(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }} />
          <Button type="submit" disabled={sending || !thread.windowOpen || !draft.trim()}><Send className="h-4 w-4" />{t('Send')}</Button>
        </div>
      </form>
    </section>
  );
}
