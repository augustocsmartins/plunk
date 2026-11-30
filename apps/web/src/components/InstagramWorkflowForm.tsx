import type {Workflow} from '@plunk/db';
import {InstagramWorkflowSchemas, WorkflowSchemas, type InstagramWorkflowDraft} from '@plunk/shared';
import type {InstagramTriggerSource, InstagramWorkflowLink, InstagramWorkflowMediaPage} from '@plunk/types';
import {Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Textarea} from '@plunk/ui';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useState, type FormEvent, type ReactNode} from 'react';
import {toast} from 'sonner';
import useSWRInfinite from 'swr/infinite';

import {useSocialChannels} from '../lib/hooks/useSocialChannels';
import {t} from '../lib/i18n';
import {network} from '../lib/network';

type DraftStep = InstagramWorkflowDraft['steps'][number];
type WorkflowRecord = Pick<Workflow, 'id' | 'name' | 'triggerType' | 'triggerConfig' | 'enabled' | 'publishedVersionId'>;
export type InstagramWorkflowFormRecord = WorkflowRecord & {
  steps: Array<{id: string; type: string; config: unknown; outgoingTransitions: Array<{toStepId: string; condition: unknown}>}>;
};

interface MessageWithButton {
  text: string;
  button: {label: string};
}

interface FormValues {
  name: string;
  accountId: string;
  sources: InstagramTriggerSource[];
  scope: 'POST' | 'ANY' | 'NEXT_REEL';
  mediaId: string;
  matchMode: InstagramWorkflowDraft['triggerConfig']['match']['mode'];
  keywords: string;
  publicReplies: string[] | null;
  opening: MessageWithButton | null;
  followGate: MessageWithButton | null;
  message: string;
  links: InstagramWorkflowLink[];
  followUp: {text: string; delay: string} | null;
}

const BLANK_BUTTON = {text: '', button: {label: ''}};
const SELECT_CLASS = 'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const SOURCES = [
  {source: 'COMMENT', label: 'Comments'},
  {source: 'DM', label: 'Direct messages'},
  {source: 'STORY_REPLY', label: 'Story replies'},
] as const;

function newFormValues(): FormValues {
  return {
    name: t('Comment LINK'),
    accountId: '',
    sources: ['COMMENT'],
    scope: 'ANY',
    mediaId: '',
    matchMode: 'WHOLE_WORD',
    keywords: 'LINK',
    publicReplies: null,
    opening: null,
    followGate: null,
    message: '',
    links: [],
    followUp: null,
  };
}

/** Reopen a guided graph only while its transitions and steps can be represented by the form. */
function readDraft(workflow: InstagramWorkflowFormRecord): FormValues | null {
  if (workflow.triggerType !== 'INSTAGRAM') return null;
  const trigger = InstagramWorkflowSchemas.trigger.safeParse(workflow.triggerConfig);
  if (!trigger.success) return null;

  if (workflow.steps.filter(item => item.type === 'TRIGGER').length !== 1) return null;
  const ordered: InstagramWorkflowFormRecord['steps'] = [];
  const visited = new Set<string>();
  let step: InstagramWorkflowFormRecord['steps'][number] | undefined = workflow.steps.find(item => item.type === 'TRIGGER');
  if (!step) return null;
  while (step && !visited.has(step.id)) {
    visited.add(step.id);
    if (step.type !== 'TRIGGER') ordered.push(step);
    if (step.outgoingTransitions.length === 0) break;
    const edge: InstagramWorkflowFormRecord['steps'][number]['outgoingTransitions'][number] | undefined = step.outgoingTransitions[0];
    if (!edge || step.outgoingTransitions.length !== 1 || edge.condition != null) return null;
    step = workflow.steps.find(item => item.id === edge.toStepId);
  }
  if (!step || step.outgoingTransitions.length || visited.size !== workflow.steps.length) return null;

  const config = trigger.data;
  const form: FormValues = {
    ...newFormValues(),
    name: workflow.name,
    accountId: config.socialAccountId,
    sources: config.sources,
    scope: config.commentScope?.type ?? 'ANY',
    mediaId: config.commentScope?.type === 'POST' ? config.commentScope.mediaId : '',
    matchMode: config.match.mode,
    keywords: config.match.mode === 'ANY_TEXT' ? '' : config.match.keywords.join(', '),
  };
  const saved = InstagramWorkflowSchemas.draft.safeParse({
    name: 'Instagram',
    triggerConfig: config,
    steps: ordered.map(item => ({name: 'Step', type: item.type, config: item.config})),
  });
  if (!saved.success) return null;

  const steps = [...saved.data.steps];
  const reply = steps[0];
  if (reply?.type === 'INSTAGRAM_PUBLIC_REPLY' && config.sources.includes('COMMENT')) {
    form.publicReplies = reply.config.variations;
    steps.shift();
  }
  const opening = steps[0];
  if (opening?.type === 'INSTAGRAM_DM' && opening.config.button && config.sources.includes('COMMENT')) {
    const wait = steps[1];
    if (wait?.type !== 'WAIT_FOR_EVENT' || wait.config.eventName !== 'instagram.postback' || wait.config.timeout) return null;
    form.opening = {text: opening.config.text, button: opening.config.button};
    steps.splice(0, 2);
  }
  const gate = steps[0];
  if (gate?.type === 'INSTAGRAM_FOLLOW_GATE') {
    form.followGate = gate.config;
    steps.shift();
  }
  const message = steps.shift();
  if (message?.type !== 'INSTAGRAM_DM' || message.config.button) return null;
  form.message = message.config.text;
  form.links = message.config.links ?? [];
  if (!steps.length) return form;

  const [delay, followUp] = steps;
  if (
    steps.length !== 2 || delay?.type !== 'DELAY' || followUp?.type !== 'INSTAGRAM_DM' ||
    followUp.config.button || followUp.config.links?.length
  ) return null;
  form.followUp = {text: followUp.config.text, delay: String(delay.config.amount)};
  return form;
}

function compileDraft(form: FormValues): InstagramWorkflowDraft {
  const comments = form.sources.includes('COMMENT');
  const steps: DraftStep[] = [];
  if (comments && form.publicReplies) {
    steps.push({
      type: 'INSTAGRAM_PUBLIC_REPLY',
      name: t('Public reply'),
      config: {variations: form.publicReplies.map(text => text.trim()).filter(Boolean)},
    });
  }
  if (comments && form.opening) {
    steps.push(
      {type: 'INSTAGRAM_DM', name: t('Opening DM'), config: form.opening},
      {
        type: 'WAIT_FOR_EVENT',
        name: t('Wait for the button tap'),
        config: {scope: 'instagram', eventName: 'instagram.postback'},
      },
    );
  }
  if (form.followGate) steps.push({type: 'INSTAGRAM_FOLLOW_GATE', name: t('Follow requirement'), config: form.followGate});
  steps.push({type: 'INSTAGRAM_DM', name: t('Link message'), config: {
    text: form.message,
    ...(form.links.length ? {links: form.links} : {}),
  }});
  if (form.followUp) {
    steps.push(
      {type: 'DELAY', name: t('Follow-up delay'), config: {
        mode: 'duration', amount: form.followUp.delay === '' ? NaN : Number(form.followUp.delay), unit: 'minutes',
      }},
      {type: 'INSTAGRAM_DM', name: t('Follow-up message'), config: {text: form.followUp.text}},
    );
  }

  return {
    name: form.name,
    triggerConfig: instagramTriggerConfig(form),
    steps,
  };
}

export type InstagramTriggerValues = Pick<FormValues, 'accountId' | 'sources' | 'scope' | 'mediaId' | 'matchMode' | 'keywords'>;

export function instagramTriggerValues(config: unknown): InstagramTriggerValues {
  const parsed = InstagramWorkflowSchemas.trigger.safeParse(config);
  if (!parsed.success) return newFormValues();
  const {socialAccountId, sources, commentScope, match} = parsed.data;
  return {
    accountId: socialAccountId, sources, scope: commentScope?.type ?? 'ANY',
    mediaId: commentScope?.type === 'POST' ? commentScope.mediaId : '',
    matchMode: match.mode, keywords: match.mode === 'ANY_TEXT' ? '' : match.keywords.join(', '),
  };
}

export function instagramTriggerConfig(form: InstagramTriggerValues): InstagramWorkflowDraft['triggerConfig'] {
  return {
    socialAccountId: form.accountId,
    sources: form.sources,
    ...(form.sources.includes('COMMENT') ? {
      commentScope: form.scope === 'POST' ? {type: 'POST', mediaId: form.mediaId} : {type: form.scope},
    } : {}),
    match: form.matchMode === 'ANY_TEXT'
      ? {mode: 'ANY_TEXT'}
      : {mode: form.matchMode, keywords: form.keywords.split(',').map(keyword => keyword.trim()).filter(Boolean)},
  };
}

export function InstagramTriggerFields({workspaceId, initialAccountId, form, onChange}: {
  workspaceId: string; initialAccountId: string; form: InstagramTriggerValues; onChange: (values: Partial<InstagramTriggerValues>) => void;
}) {
  const {channels, isLoading, error: channelError} = useSocialChannels(workspaceId);
  const accounts = channels.filter(channel => channel.platform === 'INSTAGRAM' &&
    (channel.status === 'CONNECTED' || channel.id === initialAccountId));
  const comments = form.sources.includes('COMMENT');
  function change<K extends keyof InstagramTriggerValues>(field: K, value: InstagramTriggerValues[K]) {
    onChange({[field]: value});
  }
  return (
    <>
    <Field id="instagram-account" label={t('Instagram account')}>
      <select
        id="instagram-account"
        className={SELECT_CLASS}
        value={form.accountId}
        onChange={event => {
          onChange({accountId: event.target.value, mediaId: ''});
        }}
      >
        <option value="">{isLoading ? t('Loading Instagram accounts…') : t('Select an Instagram account')}</option>
        {form.accountId && !accounts.some(account => account.id === form.accountId) &&
          <option value={form.accountId}>{t('Unavailable Instagram account')}</option>}
        {accounts.map(account => (
          <option key={account.id} value={account.id}>
            {account.username ? `@${account.username}` : account.displayName ?? account.platformUserId}
          </option>
        ))}
      </select>
    </Field>
    {channelError && <p role="status" className="text-sm text-red-600">{t('Could not load Instagram accounts.')}</p>}
    {!isLoading && !channelError && !accounts.length && (
      <Link href="/settings?tab=social" className="text-sm underline">{t('Connect an Instagram account')}</Link>
    )}
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">{t('Start the workflow from')}</legend>
      {SOURCES.map(({source, label}) => (
        <Check key={source} label={t(label)} checked={form.sources.includes(source)} onChange={checked =>
          change('sources', checked ? [...form.sources, source] : form.sources.filter(item => item !== source))
        } />
      ))}
    </fieldset>
    {comments && (
      <>
        <Field id="instagram-scope" label={t('Comment scope')}>
          <select id="instagram-scope" className={SELECT_CLASS} value={form.scope} onChange={event =>
            change('scope', event.target.value as FormValues['scope'])
          }>
            <option value="POST">{t('Specific post or Reel')}</option>
            <option value="ANY">{t('Any post')}</option>
            <option value="NEXT_REEL">{t('Next Reel')}</option>
          </select>
        </Field>
        {form.scope === 'POST' && <MediaPicker key={form.accountId} workspaceId={workspaceId} accountId={form.accountId}
          value={form.mediaId} onChange={mediaId => change('mediaId', mediaId)} />}
      </>
    )}
    <Field id="instagram-match" label={t('Keyword matching')}>
      <select id="instagram-match" className={SELECT_CLASS} value={form.matchMode} onChange={event =>
        change('matchMode', event.target.value as FormValues['matchMode'])
      }>
        <option value="WHOLE_WORD">{t('Whole words')}</option>
        <option value="PARTIAL">{t('Partial match')}</option>
        <option value="ANY_TEXT">{t('Any text')}</option>
      </select>
    </Field>
    {form.matchMode !== 'ANY_TEXT' && (
      <Field id="instagram-keywords" label={t('Keywords')}>
        <Input id="instagram-keywords" aria-describedby="instagram-keywords-help" value={form.keywords}
          onChange={event => change('keywords', event.target.value)} />
        <p id="instagram-keywords-help" className="text-xs text-neutral-500">{t('Enter up to 10 keywords, separated by commas.')}</p>
      </Field>
    )}
    </>
  );
}

function Section({title, children}: {title: string; children: ReactNode}) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

function Field({id, label, children}: {id: string; label: string; children: ReactNode}) {
  return <div className="space-y-1.5"><Label htmlFor={id}>{label}</Label>{children}</div>;
}

function Check({label, checked, onChange}: {label: string; checked: boolean; onChange: (checked: boolean) => void}) {
  return (
    <label className="flex w-fit items-center gap-2 text-sm font-medium">
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

function ButtonMessage({
  id, labels, value, onChange,
}: {
  id: string;
  labels: [string, string];
  value: MessageWithButton;
  onChange: (next: MessageWithButton) => void;
}) {
  return (
    <div className="space-y-3">
      <Field id={id} label={labels[0]}>
        <Textarea id={id} value={value.text} maxLength={640} onChange={event => onChange({...value, text: event.target.value})} />
      </Field>
      <Field id={`${id}-button`} label={labels[1]}>
        <Input
          id={`${id}-button`}
          value={value.button.label}
          maxLength={20}
          onChange={event => onChange({...value, button: {label: event.target.value}})}
        />
      </Field>
    </div>
  );
}

function MediaPicker({
  workspaceId, accountId, value, onChange,
}: {workspaceId: string; accountId: string; value: string; onChange: (id: string) => void}) {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/social-channels/${encodeURIComponent(accountId)}/media`;
  const {data, error, isLoading, isValidating, size, setSize, mutate} = useSWRInfinite<{data: InstagramWorkflowMediaPage}>(
    (index, previous) => {
      if (!accountId) return null;
      if (index === 0) return path;
      return previous?.data.nextCursor ? `${path}?after=${encodeURIComponent(previous.data.nextCursor)}` : null;
    },
    {revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false},
  );
  const posts = [...new Map(data?.flatMap(page => page.data.data.map(item => [item.id, item] as const)) ?? []).values()];

  return (
    <div className="space-y-2">
      <Field id="instagram-media" label={t('Post or Reel')}>
        <select
          id="instagram-media"
          className={SELECT_CLASS}
          value={value}
          disabled={!accountId || isLoading}
          onChange={event => onChange(event.target.value)}
        >
          <option value="">{t('Select a post or Reel')}</option>
          {value && !posts.some(post => post.id === value) && <option value={value}>{t('Post {id}', {id: value})}</option>}
          {posts.map(post => <option key={post.id} value={post.id}>{post.caption?.trim().slice(0, 100) || t('Post {id}', {id: post.id})}</option>)}
        </select>
      </Field>
      {isLoading && <p role="status" className="text-sm text-neutral-500">{t('Loading Instagram posts…')}</p>}
      {!isLoading && data && posts.length === 0 && <p className="text-sm text-neutral-500">{t('No Instagram posts found.')}</p>}
      {error ? (
        <div className="flex items-center gap-3">
          <p role="status" className="text-sm text-red-600">{t('Could not load Instagram posts.')}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void mutate()} disabled={isValidating}>
            {t('Retry')}
          </Button>
        </div>
      ) : data?.at(-1)?.data.nextCursor && (
        <Button type="button" variant="outline" size="sm" disabled={isValidating} onClick={() => void setSize(size + 1)}>
          {t('Load more posts')}
        </Button>
      )}
    </div>
  );
}

export function InstagramWorkflowForm({
  workspaceId,
  workflow,
}: {workspaceId: string; workflow?: InstagramWorkflowFormRecord}) {
  const initial = workflow ? readDraft(workflow) : newFormValues();
  if (!initial && workflow) {
    return (
      <Section title={t('Instagram workflow')}>
        <p className="text-sm text-neutral-600">{t('Continue editing this workflow in the visual editor.')}</p>
        <Button asChild variant="outline"><Link href={`/workflows/${workflow.id}`}>{t('Open in editor')}</Link></Button>
      </Section>
    );
  }
  return <GuidedForm workspaceId={workspaceId} workflow={workflow} initial={initial ?? newFormValues()} />;
}

function GuidedForm({
  workspaceId, workflow, initial,
}: {workspaceId: string; workflow?: WorkflowRecord; initial: FormValues}) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [record, setRecord] = useState<WorkflowRecord | undefined>(workflow);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const comments = form.sources.includes('COMMENT');

  function change<K extends keyof FormValues>(field: K, value: FormValues[K]) {
    setForm(current => ({...current, [field]: value}));
    setError('');
  }

  async function saveDraft() {
    if (!form.accountId) throw new Error(t('Select an Instagram account.'));
    if (comments && form.scope === 'POST' && !form.mediaId) throw new Error(t('Select a post or Reel.'));
    const compiled = compileDraft(form);
    const parsed = InstagramWorkflowSchemas.draft.safeParse(compiled);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const index = issue?.path[0] === 'steps' ? issue.path[1] : undefined;
      const field = typeof index === 'number' ? compiled.steps[index]?.name : undefined;
      throw new Error(field && issue
        ? t('{field} — {error}', {field, error: t(issue.message)})
        : t('Check the workflow name, triggers and keywords.'));
    }
    const path = record ? `/workflows/${record.id}/instagram` : '/workflows/instagram';
    const saved = await network.fetch<WorkflowRecord, typeof InstagramWorkflowSchemas.draft>(
      record ? 'PATCH' : 'POST', path, parsed.data,
    );
    setRecord(saved);
    return saved;
  }

  async function run(action: () => Promise<void>) {
    setError('');
    setPending(true);
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('Could not update the Instagram workflow.'));
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const saved = await saveDraft();
      if (!record) void router.replace(`/workflows/new-instagram?id=${saved.id}`);
      toast.success(t('Draft saved'));
    });
  }

  function publish() {
    void run(async () => {
      const saved = await saveDraft();
      const version = await network.fetch<{id: string}>('POST', `/workflows/${saved.id}/publish`);
      setRecord({...saved, publishedVersionId: version.id});
      toast.success(t('Workflow published'));
    });
  }

  function toggle() {
    if (!record) return;
    const enabled = !record.enabled;
    void run(async () => {
      const saved = await network.fetch<WorkflowRecord, typeof WorkflowSchemas.update>(
        'PATCH', `/workflows/${record.id}`, {enabled},
      );
      setRecord(saved);
      toast.success(enabled ? t('Workflow activated') : t('Workflow paused'));
    });
  }

  function duplicate() {
    if (!record) return;
    void run(async () => {
      const copy = await network.fetch<WorkflowRecord>('POST', `/workflows/${record.id}/duplicate`);
      await router.replace(`/workflows/new-instagram?id=${copy.id}`);
      toast.success(t('Workflow duplicated'));
    });
  }

  const previews = [
    ...(comments && form.opening ? [{text: form.opening.text, buttons: [form.opening.button.label]}] : []),
    ...(form.followGate ? [{text: form.followGate.text, buttons: [form.followGate.button.label]}] : []),
    {text: form.message, buttons: form.links.map(link => link.label)},
    ...(form.followUp ? [{text: form.followUp.text, buttons: []}] : []),
  ];

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      <fieldset disabled={pending} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)]">
        <div className="min-w-0 space-y-6">
          <Section title={t('Trigger')}>
            <Field id="instagram-workflow-name" label={t('Name')}>
              <Input id="instagram-workflow-name" value={form.name} maxLength={100} onChange={event => change('name', event.target.value)} />
            </Field>
            <InstagramTriggerFields workspaceId={workspaceId} initialAccountId={initial.accountId} form={form}
              onChange={values => { setForm(current => ({...current, ...values})); setError(''); }} />
          </Section>

          <Section title={t('Replies')}>
            {comments && (
              <>
                <Check label={t('Reply publicly')} checked={!!form.publicReplies}
                  onChange={checked => change('publicReplies', checked ? [''] : null)} />
                {form.publicReplies && (
                  <div className="space-y-2">
                    {form.publicReplies.map((reply, index) => (
                      <Field key={index} id={`instagram-reply-${index}`} label={t('Public reply {number}', {number: index + 1})}>
                        <Textarea id={`instagram-reply-${index}`} maxLength={1000} value={reply}
                          onChange={event => change('publicReplies', form.publicReplies!.map((text, pos) => pos === index ? event.target.value : text))} />
                      </Field>
                    ))}
                    {form.publicReplies.length < 10 && (
                      <Button type="button" variant="outline" size="sm" onClick={() => change('publicReplies', [...form.publicReplies!, ''])}>
                        {t('Add reply variation')}
                      </Button>
                    )}
                  </div>
                )}
                <Check label={t('Send an opening DM')} checked={!!form.opening}
                  onChange={checked => change('opening', checked ? BLANK_BUTTON : null)} />
                {form.opening && <ButtonMessage id="instagram-opening" labels={[t('Opening message'), t('Opening button label')]}
                  value={form.opening} onChange={message => change('opening', message)} />}
              </>
            )}
            <Check label={t('Require a follow')} checked={!!form.followGate}
              onChange={checked => change('followGate', checked ? BLANK_BUTTON : null)} />
            {form.followGate && <ButtonMessage id="instagram-follow" labels={[t('Follow prompt'), t('Follow button label')]}
              value={form.followGate} onChange={message => change('followGate', message)} />}
            <Field id="instagram-link-message" label={t('Link message')}>
              <Textarea id="instagram-link-message" maxLength={form.links.length ? 640 : 1000} value={form.message}
                onChange={event => change('message', event.target.value)} />
            </Field>
            {form.links.map((link, index) => (
              <div key={index} className="space-y-2 rounded-md border p-3">
                <Field id={`instagram-link-url-${index}`} label={t('Link URL {number}', {number: index + 1})}>
                  <Input id={`instagram-link-url-${index}`} type="url" value={link.url}
                    onChange={event => change('links', form.links.map((item, pos) => pos === index ? {...item, url: event.target.value} : item))} />
                </Field>
                <Field id={`instagram-link-label-${index}`} label={t('Link button label {number}', {number: index + 1})}>
                  <Input id={`instagram-link-label-${index}`} maxLength={20} value={link.label}
                    onChange={event => change('links', form.links.map((item, pos) => pos === index ? {...item, label: event.target.value} : item))} />
                </Field>
                <Button type="button" variant="ghost" size="sm" onClick={() => change('links', form.links.filter((_, pos) => pos !== index))}>
                  {t('Remove link')}
                </Button>
              </div>
            ))}
            {form.links.length < 2 && (
              <Button type="button" variant="outline" size="sm" onClick={() => change('links', [...form.links, {url: '', label: ''}])}>
                {t('Add link button')}
              </Button>
            )}
            <Check label={t('Send a follow-up')} checked={!!form.followUp}
              onChange={checked => change('followUp', checked ? {text: '', delay: '0'} : null)} />
            {form.followUp && (
              <>
                <Field id="instagram-follow-up-text" label={t('Follow-up message')}>
                  <Textarea id="instagram-follow-up-text" value={form.followUp.text} maxLength={1000}
                    onChange={event => change('followUp', {...form.followUp!, text: event.target.value})} />
                </Field>
                <Field id="instagram-follow-up-delay" label={t('Minutes after the link message')}>
                  <Input id="instagram-follow-up-delay" type="number" min={0} max={1440} value={form.followUp.delay}
                    onChange={event => change('followUp', {...form.followUp!, delay: event.target.value})} />
                </Field>
              </>
            )}
          </Section>
        </div>

        <div role="region" aria-label={t('Message preview')}>
          <Section title={t('Message preview')}>
            {previews.every(item => !item.text && !item.buttons.some(Boolean)) && (
              <p className="text-sm text-neutral-500">{t('Write a message to see its preview.')}</p>
            )}
            {previews.filter(item => item.text || item.buttons.some(Boolean)).map(({text, buttons}, index) => (
              <div key={index} className="overflow-hidden rounded-lg bg-neutral-100 text-sm">
                {text && <p className="whitespace-pre-wrap break-words p-3">{text}</p>}
                {buttons.filter(Boolean).map((button, position) => (
                  <div key={position} className="border-t border-neutral-200 px-3 py-2 text-center font-medium">{button}</div>
                ))}
              </div>
            ))}
          </Section>
        </div>
      </fieldset>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending}>{t('Save draft')}</Button>
        {record && (
          <>
            <Button type="button" variant="outline" disabled={pending} onClick={publish}>{t('Publish')}</Button>
            <Button type="button" variant="outline" disabled={pending || !record.publishedVersionId} onClick={toggle}>
              {record.enabled ? t('Pause workflow') : t('Activate workflow')}
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={duplicate}>{t('Duplicate')}</Button>
            <Button asChild variant="ghost"><Link href={`/workflows/${record.id}`}>{t('Open in editor')}</Link></Button>
          </>
        )}
      </div>
    </form>
  );
}
