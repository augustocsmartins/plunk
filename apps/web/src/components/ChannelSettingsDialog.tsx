import {MAX_POSTING_GOAL, MAX_TIMES_PER_DAY, scheduleWithDayEnabled, scheduleWithoutTime, scheduleWithTime} from '@plunk/shared';
import type {PostingDay, SocialChannelDto} from '@plunk/types';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Skeleton,
  Switch,
} from '@plunk/ui';
import {Clock, Minus, Plus, Trash2, X} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {clockTime, dayName, orderedDays, slotsOf, timeZones} from '../lib/channelSchedule';
import {useChannelSettings} from '../lib/hooks/useSocialChannels';
import {useTranslation} from '../lib/i18n';

type Pending = {kind: 'zone'; zone: string} | {kind: 'clear'} | {kind: 'goal'} | {kind: 'recommended'} | {kind: 'copy'; from: string} | null;

interface State {
  timezone: string;
  postingGoal: number;
  postingSchedule: PostingDay[] | null;
}

const EMPTY_WEEK: PostingDay[] = Array.from({length: 7}, (_, day) => ({day, enabled: true, times: []}));

/**
 * One channel's time zone, weekly posting goal and posting schedule. Every change saves at once: the changes of a burst
 * go out one after the other, each carrying the whole schedule as it stood, so two quick removals both persist.
 */
const initialState = (settings: {channel: SocialChannelDto}): State => ({
  timezone: settings.channel.timezone, postingGoal: settings.channel.postingGoal ?? 3, postingSchedule: settings.channel.postingSchedule,
});

export function ChannelSettingsDialog({workspaceId, account, onClose, onSaved}: {
  workspaceId: string; account: SocialChannelDto; onClose: () => void; onSaved: () => void;
}) {
  const {t, locale} = useTranslation();
  const {settings, error, isLoading, save, generate, copy} = useChannelSettings(workspaceId, account.id);
  const [state, setState] = useState<State | null>(null);
  const latest = useRef<State | null>(null);
  const saved = useRef<State | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const [status, setStatus] = useState<{message: string; error: boolean} | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [copying, setCopying] = useState(false);
  const [search, setSearch] = useState('');
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const zones = timeZones();

  // The form opens on the channel's settings once they load (state adjusted while rendering; the refs follow in the effect).
  if (settings && state === null) setState(initialState(settings));
  useEffect(() => {
    if (!settings || latest.current) return;
    const initial = initialState(settings);
    latest.current = initial;
    saved.current = initial;
  }, [settings]);

  function apply(next: State) {
    latest.current = next;
    setState(next);
  }

  /** Sends `next` after any save already on its way; a failure puts back what the server last confirmed. */
  function persist(next: State) {
    apply(next);
    setStatus(null);
    chain.current = chain.current.then(async () => {
      try {
        const {data} = await save({timezone: next.timezone, postingGoal: next.postingGoal, postingSchedule: next.postingSchedule ?? EMPTY_WEEK});
        saved.current = {timezone: data.timezone, postingGoal: data.postingGoal ?? next.postingGoal, postingSchedule: data.postingSchedule};
        setStatus({message: 'Posting schedule saved', error: false});
        onSaved();
      } catch {
        apply(saved.current!);
        setStatus({message: 'Could not save the posting schedule. Please try again.', error: true});
      }
    });
  }

  /** A server-side rebuild (generate, copy): runs after queued saves and takes the schedule the server returns. */
  function rebuild(run: () => Promise<{data: SocialChannelDto}>) {
    setStatus(null);
    chain.current = chain.current.then(async () => {
      try {
        const {data} = await run();
        const next: State = {timezone: data.timezone, postingGoal: data.postingGoal ?? latest.current!.postingGoal, postingSchedule: data.postingSchedule};
        saved.current = next;
        apply(next);
        setStatus({message: 'Posting schedule saved', error: false});
        onSaved();
      } catch {
        setStatus({message: 'Could not save the posting schedule. Please try again.', error: true});
      }
    });
  }

  const week = () => latest.current?.postingSchedule ?? EMPTY_WEEK;
  const shownWeek = state?.postingSchedule ?? EMPTY_WEEK;
  const change = (schedule: PostingDay[]) => persist({...latest.current!, postingSchedule: schedule});
  const slots = slotsOf(state?.postingSchedule ?? null);
  const goalMet = state ? slots >= state.postingGoal : false;

  function addTime(day: number) {
    const time = drafts[day];
    if (!time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return;
    try {
      change(scheduleWithTime(week(), day, time));
      setDrafts(current => ({...current, [day]: ''}));
    } catch {
      setStatus({message: 'Could not save the posting schedule. Please try again.', error: true});
    }
  }

  function confirm() {
    const action = pending;
    if (!action) return;
    if (action.kind === 'zone') persist({...latest.current!, timezone: action.zone});
    else if (action.kind === 'clear') change(week().map(entry => ({...entry, times: []})));
    else if (action.kind === 'goal') rebuild(() => generate('goal', latest.current!.postingGoal));
    else if (action.kind === 'recommended') rebuild(() => generate('recommended'));
    else rebuild(() => copy(action.from));
  }

  const sources = (settings?.otherChannels ?? []).filter(source =>
    [source.displayName, source.username, source.platform].some(value => value?.toLocaleLowerCase(locale).includes(search.trim().toLocaleLowerCase(locale).replace(/^@/, ''))));
  const needsReplaceConfirm = slots > 0;
  const startReplace = (action: Exclude<Pending, null>) => {
    if (needsReplaceConfirm || action.kind === 'clear') setPending(action);
    else {
      setPending(null);
      if (action.kind === 'goal') rebuild(() => generate('goal', latest.current!.postingGoal));
      else if (action.kind === 'recommended') rebuild(() => generate('recommended'));
      else if (action.kind === 'copy') rebuild(() => copy(action.from));
    }
  };

  const title = account.displayName || (account.username ? `@${account.username}` : account.platformUserId);

  return (
    <>
      <Dialog open onOpenChange={open => !open && onClose()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="channel-settings-page">
          <DialogHeader>
            <DialogTitle>{t('Channel settings')}</DialogTitle>
            <DialogDescription>{title}</DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-red-600">{t('Could not load channel settings.')}</p>
          ) : isLoading || !state ? (
            <div role="status" aria-label={t('Loading channel settings…')}><Skeleton className="h-5 w-40" /></div>
          ) : (
            <div className="space-y-6">
              {status && <p role={status.error ? 'alert' : 'status'} className={`text-sm ${status.error ? 'text-red-600' : 'text-neutral-600'}`}>{t(status.message)}</p>}

              <section className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="channel-timezone" className="text-sm font-medium">{t('Time zone')}</label>
                  <p className="text-xs text-neutral-500">{t('Time zone used for this channel posting schedule.')}</p>
                  <select id="channel-timezone" className="h-9 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm" value={state.timezone}
                    onChange={event => event.target.value !== state.timezone && setPending({kind: 'zone', zone: event.target.value})}>
                    {zones.browser && (
                      <optgroup label={t('Detected in your browser')}><option value={zones.browser}>{zones.browser}</option></optgroup>
                    )}
                    <optgroup label={t('All time zones')}>
                      {zones.all.filter(zone => zone !== zones.browser || zone === state.timezone).map(zone => <option key={zone} value={zone}>{zone}</option>)}
                    </optgroup>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <p id="channel-goal-label" className="text-sm font-medium">{t('Posting goal')}</p>
                  <p className="text-xs text-neutral-500">{t('How often you aim to post on this channel each week.')}</p>
                  <div className="flex items-center gap-2" role="group" aria-labelledby="channel-goal-label">
                    <Button variant="outline" size="icon" aria-label={t('Decrease posting goal')} disabled={state.postingGoal <= 1}
                      onClick={() => persist({...latest.current!, postingGoal: Math.max(1, latest.current!.postingGoal - 1)})}>
                      <Minus className="size-4" />
                    </Button>
                    <span className="min-w-24 text-center text-sm font-medium" aria-live="polite">
                      {t(state.postingGoal === 1 ? '{count} time/week' : '{count} times/week', {count: state.postingGoal})}
                    </span>
                    <Button variant="outline" size="icon" aria-label={t('Increase posting goal')} disabled={state.postingGoal >= MAX_POSTING_GOAL}
                      onClick={() => persist({...latest.current!, postingGoal: Math.min(MAX_POSTING_GOAL, latest.current!.postingGoal + 1)})}>
                      <Plus className="size-4" />
                    </Button>
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-medium">{t('Posting slots')}</h3>
                  <p className="text-xs text-neutral-500">{t('Your posting times tell Plunk when to post on this channel. They are local to the time zone above.')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={goalMet} onClick={() => startReplace({kind: 'goal'})}>{t('Meet my posting goal')}</Button>
                  <Button variant="outline" size="sm" onClick={() => startReplace({kind: 'recommended'})}>{t("Update slots to match Plunk's recommendations")}</Button>
                  <Button variant="outline" size="sm" disabled={!settings?.otherChannels.length} onClick={() => setCopying(true)}>{t('Copy from channel')}</Button>
                  <Button variant="outline" size="sm" disabled={slots === 0} onClick={() => setPending({kind: 'clear'})}><Trash2 className="size-4" />{t('Clear all')}</Button>
                </div>
                {goalMet && <p className="text-xs text-neutral-500">{t('You have more posting slots than your goal. You can adjust your goal in channel settings.')}</p>}
                {shownWeek.every(entry => entry.times.length === 0) && (
                  <p className="rounded-md border border-dashed border-neutral-200 p-4 text-sm text-neutral-500">{t('No posting slots yet. Generate them from your goal or add times below.')}</p>
                )}
                <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200" data-testid="schedule-grid">
                  {orderedDays(shownWeek, locale).map(entry => {
                    const name = dayName(entry.day, locale);
                    const full = entry.times.length >= MAX_TIMES_PER_DAY;
                    return (
                      <li key={entry.day} className="flex flex-wrap items-center gap-3 p-3" data-day={entry.day}>
                        <div className="flex w-36 items-center gap-2">
                          <Switch checked={entry.enabled} aria-label={name} onCheckedChange={checked => change(scheduleWithDayEnabled(week(), entry.day, checked))} />
                          <span className="text-sm font-medium">{name}</span>
                        </div>
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                          {entry.times.length === 0 && <span className="text-xs text-neutral-400">{t('No posting times')}</span>}
                          {entry.times.map(time => (
                            <span key={time} className={`inline-flex items-center gap-1 rounded-full border border-neutral-200 py-0.5 pl-2.5 pr-1 text-sm ${entry.enabled ? '' : 'opacity-50'}`}>
                              <Clock className="size-3" aria-hidden />{clockTime(time, locale)}
                              <button type="button" aria-label={t('Remove {time}', {time: clockTime(time, locale)})} className="rounded-full p-0.5 hover:bg-neutral-100"
                                onClick={() => change(scheduleWithoutTime(week(), entry.day, time))}><X className="size-3" /></button>
                            </span>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <Input type="time" className="h-8 w-28" aria-label={t('{day}: new posting time', {day: name})} disabled={full}
                            value={drafts[entry.day] ?? ''} onChange={event => setDrafts(current => ({...current, [entry.day]: event.target.value}))} />
                          <Button variant="outline" size="sm" disabled={full || !drafts[entry.day]} aria-label={t('Add posting slot on {day}', {day: name})} onClick={() => addTime(entry.day)}>
                            <Plus className="size-4" />{t('Add posting slot')}
                          </Button>
                        </div>
                        {full && <p className="basis-full text-xs text-neutral-500">{t('Up to {count} times per day', {count: MAX_TIMES_PER_DAY})}</p>}
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={copying} onOpenChange={open => { if (!open) { setCopying(false); setSearch(''); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{t('Copy from channel')}</DialogTitle><DialogDescription>{t('Only the posting times are copied, not the time zone.')}</DialogDescription></DialogHeader>
          <Input aria-label={t('Search by name, @username or network')} placeholder={t('Search by name, @username or network')} value={search} onChange={event => setSearch(event.target.value)} />
          {sources.length === 0 && <p className="text-sm text-neutral-500">{t('No channels match your search.')}</p>}
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {sources.map(source => (
              <li key={source.id}>
                <button type="button" className="flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-neutral-100"
                  onClick={() => { setCopying(false); setSearch(''); startReplace({kind: 'copy', from: source.id}); }}>
                  <span className="truncate">{source.displayName || (source.username ? `@${source.username}` : source.id)}</span>
                  <span className="shrink-0 text-xs text-neutral-500">{t('{count} per week', {count: source.slotCount})}</span>
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={open => !open && setPending(null)}
        onConfirm={confirm}
        title={t(pending?.kind === 'zone' ? 'Change the channel time zone?' : pending?.kind === 'clear' ? 'Clear all posting slots?' : 'Replace posting slots?')}
        description={t(pending?.kind === 'zone'
          ? 'Posting times keep the same clock times and are read in {timezone}.'
          : pending?.kind === 'clear' ? 'This removes every posting time from this channel.' : 'Your current posting times will be replaced.',
        {timezone: pending?.kind === 'zone' ? pending.zone : ''})}
        confirmText={t(pending?.kind === 'zone' ? 'Change time zone' : pending?.kind === 'clear' ? 'Clear all' : 'Replace')}
        cancelText={t('Cancel')}
      />
    </>
  );
}
