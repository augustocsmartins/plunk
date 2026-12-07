import {InstagramWorkflowSchemas, type WorkflowSchemas} from '@plunk/shared';
import type {InstagramWaitForEventStepConfig} from '@plunk/types';
import {Button, Input, Label, Textarea} from '@plunk/ui';
import {useState} from 'react';
import type {infer as ZodInfer} from 'zod';

import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useTranslation} from '../../lib/i18n';
import {AiSuggest} from '../AiSuggest';
import {getStepConfig, StepDialogShell, type EditStepDialogProps, useStepUpdate} from './shared';

export const INSTAGRAM_VISUAL_STEP_TYPES = [
  'INSTAGRAM_DM', 'INSTAGRAM_PUBLIC_REPLY', 'INSTAGRAM_FOLLOW_GATE', 'WAIT_FOR_EVENT', 'DELAY',
] as const;
export type InstagramVisualStepType = (typeof INSTAGRAM_VISUAL_STEP_TYPES)[number];

type InstagramWorkflowWaitEvent = InstagramWaitForEventStepConfig['eventName'];

export type InstagramStepInput = {name: string; config: ZodInfer<typeof WorkflowSchemas.addStep>['config']};

export function InstagramStepDialog({step, workflowId, open, onOpenChange, onSuccess, onCreate}: EditStepDialogProps & {
  onCreate?: (input: InstagramStepInput) => Promise<boolean>;
}) {
  const {t} = useTranslation();
  /** A suggestion is never cut to fit: past the limit it cannot be used. Counted in UTF-16 units (`.length`), the unit the workflow schema uses on Save. */
  const overLimit = (picked: string, limit: number): string | null => (picked.length > limit ? t('This suggestion is longer than the {limit}-character limit of the message.', {limit}) : null);
  const {activeWorkspace} = useActiveWorkspace();
  const config = getStepConfig(step);
  const dm = InstagramWorkflowSchemas.dm.safeParse(config);
  const reply = InstagramWorkflowSchemas.publicReply.safeParse(config);
  const [name, setName] = useState(step.name);
  const [text, setText] = useState(typeof config.text === 'string' ? config.text : '');
  const [button, setButton] = useState(typeof (config.button as {label?: unknown})?.label === 'string'
    ? (config.button as {label: string}).label : '');
  const [links, setLinks] = useState(dm.data?.links ?? []);
  const [variations, setVariations] = useState(reply.data?.variations ?? ['']);
  const [eventName, setEventName] = useState<InstagramWorkflowWaitEvent>(
    config.eventName === 'instagram.seen' ? 'instagram.seen' : 'instagram.postback',
  );
  const [timeout, setTimeoutValue] = useState(config.timeout ? String(config.timeout) : '');
  const [time, setTime] = useState(String(config.amount ?? 0));
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const {update, isSubmitting} = useStepUpdate(workflowId, step.id);
  const type = step.type;
  const variationsFull = variations.filter(item => item.trim()).length >= 10;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const schema = InstagramWorkflowSchemas;
    const parsed = type === 'INSTAGRAM_DM'
      ? schema.dm.safeParse({text, ...(button ? {button: {label: button}} : {}), ...(links.length ? {links} : {})})
      : type === 'INSTAGRAM_PUBLIC_REPLY'
        ? schema.publicReply.safeParse({variations})
        : type === 'INSTAGRAM_FOLLOW_GATE'
          ? schema.followGate.safeParse({text, button: {label: button}})
          : type === 'WAIT_FOR_EVENT'
            ? schema.waitForEvent.safeParse({scope: 'instagram', eventName, ...(timeout ? {timeout: Number(timeout)} : {})})
            : schema.followUpDelay.safeParse({mode: 'duration', amount: Number(time), unit: 'minutes'});
    if (!parsed.success || !name.trim()) {
      setError(true);
      return;
    }
    setError(false);
    const input = {name: name.trim(), config: parsed.data};
    setCreating(Boolean(onCreate));
    try {
      if (await (onCreate ? onCreate(input) : update(input))) {
        onOpenChange(false);
        onSuccess();
      }
    } finally {
      setCreating(false);
    }
  }

  const follow = type === 'INSTAGRAM_FOLLOW_GATE';
  return (
    <StepDialogShell step={step} open={open} onOpenChange={onOpenChange} name={name} onNameChange={setName}
      onSubmit={submit} isSubmitting={isSubmitting || creating} creating={Boolean(onCreate)}>
      {(type === 'INSTAGRAM_DM' || follow) && (
        <div className="space-y-3">
          <div>
            <Label htmlFor="instagram-step-text">{t(follow ? 'Follow prompt' : 'Message text')}</Label>
            <Textarea id="instagram-step-text" rows={3} required value={text} onChange={e => setText(e.target.value)}
              maxLength={follow || button || links.length ? 640 : 1000} />
            {!follow && activeWorkspace && (
              <AiSuggest path={`/workspaces/${activeWorkspace.id}/ai/automations/variations`} body={{kind: 'dm', brief: name, current_content: text}}
                label={t('Suggest variations')} disabled={!text.trim() && !name.trim()}
                canUse={picked => overLimit(picked, button || links.length ? 640 : 1000)}
                onPick={setText} />
            )}
          </div>
          {(follow || !links.length) && (
            <div>
              <Label htmlFor="instagram-step-button">{t(follow ? 'Follow button label' : 'Opening button label')}</Label>
              <Input id="instagram-step-button" value={button} onChange={e => setButton(e.target.value)} required={follow} maxLength={20} />
            </div>
          )}
          {!follow && !button && (
            <div className="space-y-3">
              {links.map((link, index) => (
                <div className="space-y-2 rounded-lg border p-3" key={index}>
                  <Label htmlFor={`instagram-link-label-${index}`}>{t('Link button label {number}', {number: index + 1})}</Label>
                  <Input id={`instagram-link-label-${index}`} value={link.label} maxLength={20} required
                    onChange={e => setLinks(links.map((item, i) => i === index ? {...item, label: e.target.value} : item))} />
                  <Label htmlFor={`instagram-link-url-${index}`}>{t('Link URL {number}', {number: index + 1})}</Label>
                  <Input id={`instagram-link-url-${index}`} type="url" value={link.url} required
                    onChange={e => setLinks(links.map((item, i) => i === index ? {...item, url: e.target.value} : item))} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => setLinks(links.filter((_, i) => i !== index))}>{t('Remove')}</Button>
                </div>
              ))}
              {links.length < 2 && <Button type="button" variant="outline" size="sm" onClick={() => setLinks([...links, {label: '', url: ''}])}>{t('Add link button')}</Button>}
            </div>
          )}
        </div>
      )}
      {type === 'INSTAGRAM_PUBLIC_REPLY' && (
        <div className="space-y-3">
          {variations.map((variation, index) => (
            <div key={index}>
              <Label htmlFor={`instagram-reply-${index}`}>{t('Public reply {number}', {number: index + 1})}</Label>
              <Textarea id={`instagram-reply-${index}`} rows={2} required maxLength={1000} value={variation}
                onChange={e => setVariations(variations.map((item, i) => i === index ? e.target.value : item))} />
              {variations.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => setVariations(variations.filter((_, i) => i !== index))}>{t('Remove')}</Button>}
            </div>
          ))}
          {activeWorkspace && (
            <AiSuggest path={`/workspaces/${activeWorkspace.id}/ai/automations/variations`} body={{kind: 'public_reply', brief: name, current_content: variations.find(item => item.trim()) ?? ''}}
              label={t('Suggest variations')} disabled={variationsFull || (!variations.some(item => item.trim()) && !name.trim())}
              notice={variationsFull ? t('You have 10 variations, the maximum. Remove one to add a suggestion.') : undefined}
              canUse={picked => overLimit(picked, 1000)}
              onPick={picked => setVariations([...variations.filter(item => item.trim()), picked])} />
          )}
          {variations.length < 10 && <Button type="button" variant="outline" size="sm" onClick={() => setVariations([...variations, ''])}>{t('Add variation')}</Button>}
        </div>
      )}
      {type === 'WAIT_FOR_EVENT' && (
        <div className="space-y-3">
          <div>
            <Label htmlFor="instagram-wait-event">{t('Instagram event')}</Label>
            <select id="instagram-wait-event" value={eventName} onChange={e => setEventName(e.target.value as InstagramWorkflowWaitEvent)}
              className="flex h-9 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm">
              <option value="instagram.postback">{t('Button clicked')}</option>
              <option value="instagram.seen">{t('Message read')}</option>
            </select>
          </div>
          <div>
            <Label htmlFor="instagram-wait-timeout">{t('Timeout (seconds)')}</Label>
            <Input id="instagram-wait-timeout" type="number" min={0} max={31_536_000} value={timeout}
              onChange={e => setTimeoutValue(e.target.value)} />
            <p className="text-xs text-neutral-500">{t('Set a timeout to enable the timeout branch.')}</p>
          </div>
        </div>
      )}
      {type === 'DELAY' && (
        <div>
          <Label htmlFor="instagram-delay">{t('Delay in minutes')}</Label>
          <Input id="instagram-delay" type="number" min={0} max={1440} required value={time} onChange={e => setTime(e.target.value)} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{t('Check the step configuration and try again.')}</p>}
    </StepDialogShell>
  );
}
