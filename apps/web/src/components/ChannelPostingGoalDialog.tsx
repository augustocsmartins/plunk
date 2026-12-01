import {MAX_POSTING_GOAL} from '@plunk/shared';
import type {PostingDay, SocialChannelDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogTitle, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {ArrowLeft, ArrowRight, Check, CircleCheck, HelpCircle, Loader2, Minus, Pencil, Plus} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {clockTime, dayName, hourWindow, orderedDays} from '../lib/channelSchedule';
import {fireCelebration} from '../lib/confetti';
import {useChannelSettings} from '../lib/hooks/useSocialChannels';
import {useTranslation} from '../lib/i18n';

export const POSTING_DOCS_URL = 'https://docs.trypost.it';
const CUSTOM_START = 6;

type Choice = 1 | 3 | 5 | 'custom';
const OPTIONS: Array<{value: Choice; label: string; badge: string}> = [
  {value: 1, label: 'Keep it steady', badge: 'bg-violet-100 text-violet-700'},
  {value: 3, label: 'Build a presence', badge: 'bg-orange-100 text-orange-700'},
  {value: 5, label: 'Reach new heights', badge: 'bg-teal-100 text-teal-700'},
  {value: 'custom', label: 'Choose your goal', badge: 'bg-pink-100 text-pink-600'},
];

/**
 * The flow a newly connected channel opens: how many times a week to post, then the recommended times that goal
 * generated. Saving the goal is what generates them, so Done, Customize and Change goal all start from a saved schedule.
 */
export function ChannelPostingGoalDialog({workspaceId, account, onClose, onCustomize, onSaved}: {
  workspaceId: string; account: SocialChannelDto; onClose: () => void; onCustomize: () => void; onSaved: () => void;
}) {
  const {t, locale} = useTranslation();
  const {generate} = useChannelSettings(workspaceId, account.id, false);
  const [step, setStep] = useState<'goal' | 'recommended'>('goal');
  const [choice, setChoice] = useState<Choice>(3);
  const [custom, setCustom] = useState(CUSTOM_START);
  const [schedule, setSchedule] = useState<PostingDay[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const mounted = useRef(true);
  const goal = choice === 'custom' ? custom : choice;

  useEffect(() => {
    mounted.current = true;
    const stop = fireCelebration();
    return () => {
      mounted.current = false;
      stop();
    };
  }, []);

  const perWeek = (count: number) => t(count === 1 ? '{count} time/week' : '{count} times/week', {count});

  async function next() {
    setSaving(true);
    setFailed(false);
    try {
      const {data} = await generate('goal', goal);
      if (!mounted.current) return;
      setSchedule(data.postingSchedule);
      setStep('recommended');
      onSaved();
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  const rows = schedule ? orderedDays(schedule, locale).flatMap(entry => entry.enabled ? entry.times.map(time => ({key: `${entry.day}-${time}`, day: dayName(entry.day, locale, 'short'), window: hourWindow(time)})) : []) : [];

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-[800px]" data-testid="connect-channel-dialog">
        <div className="flex flex-col items-center px-6 pb-6 pt-12 sm:px-10">
          <div className="relative flex size-16 items-center justify-center rounded-full bg-neutral-100" data-testid="goal-avatar">
            {account.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={account.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-16 rounded-full object-cover" />
            ) : null}
            {step === 'goal' && <CircleCheck className="absolute -left-2.5 -top-2.5 size-7 rounded-full bg-white text-green-600" aria-hidden />}
          </div>

          {step === 'goal' ? (
            <div className="w-full max-w-[530px]" data-testid="goal-flow">
              <div className="mt-8 text-center">
                <DialogTitle className="text-[22px]">{t('How many times a week would you like to post?')}</DialogTitle>
                <DialogDescription className="mt-2 text-[15px]">{t("We'll add posting times to your queue to match your goal.")}</DialogDescription>
              </div>
              <div role="radiogroup" aria-label={t('Posting goal')} className="mt-6 space-y-2">
                {OPTIONS.map(option => (
                  <div key={option.value} data-testid={`goal-option-${option.value}`}
                    className={`rounded-lg border ${choice === option.value ? 'border-neutral-900' : 'border-neutral-200'}`}>
                    <label htmlFor={`goal-radio-${option.value}`} className="flex min-h-[62px] cursor-pointer items-center gap-4 py-2 pl-2 pr-6">
                      <span className={`flex size-11 shrink-0 items-center justify-center rounded-md text-lg ${option.badge}`} data-testid="goal-option-badge">
                        {option.value !== 'custom' ? `${option.value}x` : choice === 'custom' ? `${custom}x` : <Pencil className="size-5" aria-hidden />}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col text-base font-medium sm:block" data-testid="goal-option-label">
                        <span>{t(option.label)}</span>
                        {option.value !== 'custom' && <span className="text-sm font-normal text-neutral-500 sm:text-base sm:font-medium sm:text-neutral-900"><span className="hidden sm:inline"> · </span>{perWeek(option.value)}</span>}
                      </span>
                      {option.value === 'custom' && choice === 'custom' && (
                        <span className="flex items-center gap-2" onClick={event => event.preventDefault()}>
                          <Button type="button" variant="outline" size="icon" aria-label={t('Decrease posting goal')} data-testid="goal-custom-decrease" disabled={custom <= 1}
                            onClick={() => setCustom(value => Math.max(1, value - 1))}><Minus className="size-4" /></Button>
                          <span className="min-w-6 text-center" data-testid="goal-custom-value" aria-label={perWeek(custom)}>{custom}</span>
                          <Button type="button" variant="outline" size="icon" aria-label={t('Increase posting goal')} data-testid="goal-custom-increase" disabled={custom >= MAX_POSTING_GOAL}
                            onClick={() => setCustom(value => Math.min(MAX_POSTING_GOAL, value + 1))}><Plus className="size-4" /></Button>
                        </span>
                      )}
                      <input id={`goal-radio-${option.value}`} type="radio" name="goal" checked={choice === option.value} onChange={() => setChoice(option.value)}
                        aria-label={option.value === 'custom' ? t('Choose your goal') : `${t(option.label)} · ${perWeek(option.value)}`} data-testid="goal-option-radio" />
                    </label>
                  </div>
                ))}
              </div>
              {failed && <p role="alert" className="mt-3 text-sm text-red-600">{t('Could not save the posting goal. Please try again.')}</p>}
            </div>
          ) : (
            <div className="w-full max-w-[530px]" data-testid="goal-recommended">
              <div className="mt-8 text-center">
                <DialogTitle className="text-[22px]">{t('These are your recommended times to post')}</DialogTitle>
                <DialogDescription className="mt-2 text-[15px]">
                  {t('Customize them, switch days off and more in the channel settings.')}<br />
                  {t('Reach and engagement depend on more than timing.')}{' '}
                  <a href={POSTING_DOCS_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" data-testid="goal-learn-more">{t('Learn more')}</a>
                </DialogDescription>
              </div>
              <ul className="mt-6 space-y-2">
                {rows.map(row => (
                  <li key={row.key} className="flex min-h-[52px] items-center gap-3 rounded-lg border border-neutral-200 px-4 py-2 text-[15px]" data-testid="goal-recommended-row">
                    <Check className="size-4 shrink-0" aria-hidden />
                    <span>
                      {t('{day} from {start} to {end}').split(/(\{day\}|\{start\}|\{end\})/).filter(Boolean).map((segment, index) => {
                        const value = {'{day}': row.day, '{start}': clockTime(row.window.start, locale), '{end}': clockTime(row.window.end, locale)}[segment];
                        return value === undefined ? segment : segment === '{day}' ? value : <strong key={index} className="font-semibold">{value}</strong>;
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-col-reverse items-center justify-between gap-3 px-6 pb-6 sm:flex-row sm:border-t sm:px-8 sm:py-4" data-testid="goal-footer">
          {step === 'goal' ? (
            <>
              <Popover open={helpOpen} onOpenChange={setHelpOpen}>
                <PopoverTrigger asChild>
                  <Button variant="ghost" data-testid="goal-help"><HelpCircle className="size-4" />{t("What's a recommended time?")}</Button>
                </PopoverTrigger>
                <PopoverContent side="top" align="start" sideOffset={8} className="w-[300px] p-4" data-testid="goal-help-popover">
                  <p className="text-sm leading-relaxed">{t('A recommended time is a posting time suggestion based on Plunk data and industry trends, when your audience is most likely to be active.')}</p>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <Button asChild variant="ghost"><a href={POSTING_DOCS_URL} target="_blank" rel="noopener noreferrer" data-testid="goal-help-learn-more">{t('Learn more')}</a></Button>
                    <Button onClick={() => setHelpOpen(false)} data-testid="goal-help-close">{t('Got it')}</Button>
                  </div>
                </PopoverContent>
              </Popover>
              <Button className="w-full sm:w-auto" disabled={saving} onClick={() => void next()} data-testid="goal-next">
                {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}{t('Next')}{!saving && <ArrowRight className="size-4" aria-hidden />}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setStep('goal')} data-testid="goal-change"><ArrowLeft className="size-4" aria-hidden />{t('Change goal')}</Button>
              <Button variant="outline" onClick={onCustomize} data-testid="goal-customize">{t('Customize')}</Button>
              <Button onClick={onClose} data-testid="goal-done">{t('Got it')}</Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
