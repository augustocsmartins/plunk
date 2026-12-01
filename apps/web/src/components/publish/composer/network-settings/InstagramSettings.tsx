import {Button, Input, Popover, PopoverContent, PopoverTrigger, RadioGroup, RadioGroupItem, Skeleton, Switch} from '@plunk/ui';
import {AtSign, FlaskConical, Info, Music, Pause, Play, Trash2, UserPlus, Volume2, X} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {
  addCollaborator,
  audioOf,
  collaboratorsOf,
  commitsCollaborator,
  type InstagramAudio,
  instagramProfileUrl,
  isMissingTrackDetails,
  MAX_COLLABORATORS,
  mergeRefreshedAudio,
  pickTrack,
  removeCollaborator,
  selectTrial,
  shareToFeedOf,
  takesCollaborators,
  TRIAL_HINTS,
  TRIAL_OPTIONS,
  trackDetails,
  trialGraduationOf,
  VOLUME_CONTROLS,
  volumeOf,
  withVolume,
} from '../../../../lib/composer/instagramSettings';
import {playSoundtrack, setSoundtrackVolume, stopSoundtrack, usePlayingAudioId} from '../../../../lib/composer/reelSoundtrack';
import {readUserItem, writeUserItem} from '../../../../lib/composer/browserStorage';
import {useTranslation} from '../../../../lib/i18n';
import {network} from '../../../../lib/network';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

const SEARCH_DEBOUNCE_MS = 300;
const HOVER_PREVIEW_DELAY_MS = 150;
const TOO_MANY_REQUESTS = 429;
const NOTICE_KEY = 'composer.instagramCollaboratorsNoticeSeen';

const isRateLimited = (error: unknown): boolean => (error as {status?: number; response?: {status?: number}} | null)?.status === TOO_MANY_REQUESTS || (error as {response?: {status?: number}} | null)?.response?.status === TOO_MANY_REQUESTS;

/**
 * The options of an Instagram card (TryPost `InstagramSettings.vue`): music for reels (searched on Instagram, only for accounts
 * connected through Facebook), collaborators for feed posts and reels, the trial reel, and share to feed. The AI label row and
 * the first comment live beside it in `ComposerNetworkSettings`.
 */
export function InstagramSettings({workspaceId, userId, account, contentType, meta, issues, disabled = false, onMeta, onLinkFacebook}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const isReel = contentType === 'instagram_reel';
  const takesPeople = takesCollaborators(contentType);
  const musicNeedsFacebook = account.meta_login !== 'FACEBOOK';
  const selectedAudio = audioOf(meta);
  const collaborators = collaboratorsOf(meta);
  const trial = trialGraduationOf(meta);
  const playingId = usePlayingAudioId();

  const metaRef = useRef(meta);
  metaRef.current = meta;
  const patch = (next: Record<string, unknown>) => onMeta({...metaRef.current, ...next});

  // --- music ------------------------------------------------------------------------------------------------------
  const [musicOpen, setMusicOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<InstagramAudio[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<null | 'failed' | 'limited'>(null);
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const latestSearch = useRef(0);
  const refreshed = useRef(new Set<string>());
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const audioPath = `/workspaces/${workspaceId}/social-channels/${account.id}/instagram/audio`;

  const isUsable = (url: string | null | undefined): url is string => Boolean(url) && !broken.has(url as string);
  const markBroken = (url: string | null | undefined) => url && setBroken(current => new Set([...current, url]));

  const loadTracks = async (text: string) => {
    const search = (latestSearch.current += 1);
    setLoading(true);
    setFailed(null);
    try {
      const response = await network.fetch<{data?: InstagramAudio[]}>('GET', `${audioPath}${text.trim() === '' ? '' : `?q=${encodeURIComponent(text.trim())}`}`);
      if (search !== latestSearch.current) return;
      if (Array.isArray(response?.data)) setTracks(response.data);
      else {
        setTracks([]);
        setFailed('failed');
      }
    } catch (error) {
      if (search !== latestSearch.current) return;
      setTracks([]);
      setFailed(isRateLimited(error) ? 'limited' : 'failed');
    } finally {
      if (search === latestSearch.current) setLoading(false);
    }
  };

  // Typing asks Instagram once, when it stops.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const timer = setTimeout(() => void loadTracks(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshSelectedAudio = async (): Promise<boolean> => {
    const audio = audioOf(metaRef.current);
    if (!audio || musicNeedsFacebook || refreshed.current.has(audio.id)) return false;
    refreshed.current.add(audio.id);
    try {
      const response = await network.fetch<{data?: InstagramAudio}>('GET', `${audioPath}/${encodeURIComponent(audio.id)}`);
      const current = audioOf(metaRef.current);
      if (!response?.data || current?.id !== audio.id) return false;
      patch({audio: mergeRefreshedAudio(current, response.data)});
      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    if (isReel && isMissingTrackDetails(selectedAudio)) void refreshSelectedAudio();
  }, [isReel, selectedAudio?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setTracks([]);
    setQuery('');
    refreshed.current.clear();
  }, [account.id]);

  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current);
      stopSoundtrack();
    },
    [],
  );

  const onSelectedLinkBroken = (url: string | null | undefined) => void refreshSelectedAudio().then(done => !done && markBroken(url));

  const togglePreview = (track: InstagramAudio) => {
    if (playingId === track.id || !isUsable(track.preview_url)) return stopSoundtrack();
    playSoundtrack(track.id, track.preview_url, track.audio_volume ?? 100, () => (track.id === selectedAudio?.id ? onSelectedLinkBroken(track.preview_url) : markBroken(track.preview_url)));
  };
  const startHover = (track: InstagramAudio) => {
    clearTimeout(hoverTimer.current);
    if (!isUsable(track.preview_url) || playingId === track.id) return;
    hoverTimer.current = setTimeout(() => playSoundtrack(track.id, track.preview_url as string, 100, () => markBroken(track.preview_url)), HOVER_PREVIEW_DELAY_MS);
  };
  const stopHover = (track: InstagramAudio) => {
    clearTimeout(hoverTimer.current);
    if (playingId === track.id) stopSoundtrack();
  };
  const onMusicOpenChange = (open: boolean) => {
    setMusicOpen(open);
    if (!open) {
      clearTimeout(hoverTimer.current);
      return stopSoundtrack();
    }
    if (!musicNeedsFacebook && tracks.length === 0) void loadTracks(query);
  };
  const selectTrack = (track: InstagramAudio) => {
    patch({audio: pickTrack(track)});
    onMusicOpenChange(false);
  };
  const changeVolume = (key: 'video_volume' | 'audio_volume', value: number) => {
    onMeta(withVolume(metaRef.current, key, value));
    if (key === 'audio_volume' && selectedAudio && playingId === selectedAudio.id) setSoundtrackVolume(value);
  };

  // --- collaborators ----------------------------------------------------------------------------------------------
  const [draft, setDraft] = useState('');
  const [noticeOpen, setNoticeOpen] = useState(false);
  const noticeSeen = () => (userId ? readUserItem(userId, NOTICE_KEY) === true : false);
  const addDraft = () => {
    const result = addCollaborator(metaRef.current, draft);
    setDraft('');
    if (!result.added) return;
    onMeta(result.meta);
    if (!noticeSeen()) setNoticeOpen(true);
  };
  const dismissNotice = () => {
    if (userId) writeUserItem(userId, NOTICE_KEY, true);
    setNoticeOpen(false);
  };

  // --- trial reel -------------------------------------------------------------------------------------------------
  const [pendingTrial, setPendingTrial] = useState<string | null>(null);
  const chooseTrial = (value: string) => {
    const result = selectTrial(metaRef.current, value);
    if ('pending' in result) setPendingTrial(result.pending);
    else onMeta(result.meta);
  };
  const trialHint = TRIAL_HINTS[trial] ? t(TRIAL_HINTS[trial]!) : null;

  const audioError = metaIssue(issues, 'audio');
  const collaboratorError = metaIssue(issues, 'collaborators');
  const trialError = metaIssue(issues, 'trial_graduation');

  if (!takesPeople && !isReel) return null;

  return (
    <SettingsSection>
      {isReel && (
        <SettingsRow label={t('Music')}>
          <div className="flex min-h-8 items-center">
            {selectedAudio ? (
              <div className="flex w-full min-w-0 items-center gap-3 rounded-md border p-2" data-testid="instagram-music-selected">
                <button type="button" className="relative size-12 shrink-0 overflow-hidden rounded-md bg-neutral-100 disabled:cursor-default" data-testid="instagram-music-selected-preview" disabled={!isUsable(selectedAudio.preview_url)} aria-label={playingId === selectedAudio.id ? t('Pause preview') : t('Play preview')} onClick={() => togglePreview(selectedAudio)}>
                  {isUsable(selectedAudio.cover_url) ? (
                    <img src={selectedAudio.cover_url} alt="" className="absolute inset-0 size-full object-cover" data-testid="instagram-music-selected-cover" onError={() => onSelectedLinkBroken(selectedAudio.cover_url)} />
                  ) : (
                    <Music className="absolute inset-0 m-auto size-5 text-neutral-500" />
                  )}
                  {isUsable(selectedAudio.preview_url) && <span className="absolute inset-0 m-auto flex size-7 items-center justify-center rounded-full bg-green-600 text-white">{playingId === selectedAudio.id ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}</span>}
                </button>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{selectedAudio.title}</span>
                  {selectedAudio.artist && <span className="block truncate text-sm text-neutral-500">{selectedAudio.artist}</span>}
                </span>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="outline" size="icon" className="size-8" data-testid="instagram-music-volume" aria-label={t('Volume')} disabled={disabled}>
                      <Volume2 className="size-4" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64 space-y-4" data-testid="instagram-music-volume-panel">
                    {VOLUME_CONTROLS.map(control => (
                      <label key={control.key} className="block space-y-1 text-sm">
                        <span className="flex justify-between">
                          <span>{t(control.label)}</span>
                          <span className="text-neutral-500">{volumeOf(selectedAudio, control.key)}%</span>
                        </span>
                        <input type="range" min={0} max={100} step={1} className="w-full" data-testid={`instagram-music-${control.key}`} value={volumeOf(selectedAudio, control.key)} onChange={event => changeVolume(control.key, Number(event.target.value))} />
                      </label>
                    ))}
                  </PopoverContent>
                </Popover>
                <Button type="button" variant="outline" size="icon" className="size-8" data-testid="instagram-music-remove" aria-label={t('Remove music')} disabled={disabled} onClick={() => {
                  stopSoundtrack();
                  patch({audio: null});
                }}>
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ) : (
              <Popover open={musicOpen} onOpenChange={onMusicOpenChange}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="outline" size="sm" data-testid="instagram-music-add" disabled={disabled}>{t('Add music')}</Button>
                </PopoverTrigger>
                {musicNeedsFacebook ? (
                  <PopoverContent side="top" className="w-80 space-y-3" data-testid="instagram-music-link-facebook">
                    <p className="text-sm font-semibold">{t('Connect through Facebook to publish reels with music')}</p>
                    <p className="text-sm text-neutral-500">{t("To publish Instagram reels with music, link Instagram to your Facebook Page. We'll save your post as a draft before linking. Reopen it from Drafts afterward to add music.")}</p>
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="outline" size="sm" data-testid="instagram-music-maybe-later" onClick={() => onMusicOpenChange(false)}>{t('Maybe later')}</Button>
                      <Button type="button" size="sm" data-testid="instagram-music-save-and-link" onClick={() => {
                        onMusicOpenChange(false);
                        onLinkFacebook?.();
                      }}>{t('Save & link')}</Button>
                    </div>
                  </PopoverContent>
                ) : (
                  <PopoverContent side="top" align="start" className="w-96 p-0" data-testid="instagram-music-picker">
                    <div className="p-2">
                      <Input value={query} onChange={event => setQuery(event.target.value)} autoComplete="off" data-testid="instagram-music-search" placeholder={t('Search music')} />
                    </div>
                    <div className="max-h-80 overflow-y-auto px-2 pb-2">
                      {loading ? (
                        [0, 1, 2, 3, 4].map(index => (
                          <div key={index} className="flex items-center gap-3 p-2" data-testid="instagram-music-skeleton">
                            <Skeleton className="size-12 shrink-0 rounded-md" />
                            <div className="flex-1 space-y-2"><Skeleton className="h-3.5 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>
                          </div>
                        ))
                      ) : failed ? (
                        <p className="px-2 py-4 text-sm text-red-600" data-testid="instagram-music-failed">{failed === 'limited' ? t('Too many music searches. Wait a minute and try again.') : t("Couldn't load music from Instagram. Try again.")}</p>
                      ) : tracks.length === 0 ? (
                        <p className="px-2 py-4 text-sm text-neutral-500">{t('No tracks found')}</p>
                      ) : (
                        tracks.map(track => (
                          <button key={track.id} type="button" className="flex w-full items-center gap-3 rounded-md p-2 text-left hover:bg-neutral-100 focus-visible:bg-neutral-100 focus-visible:outline-none" data-testid={`instagram-music-track-${track.id}`} onMouseEnter={() => startHover(track)} onMouseLeave={() => stopHover(track)} onClick={() => selectTrack(track)}>
                            <span className="relative size-12 shrink-0 overflow-hidden rounded-md bg-neutral-100">
                              {isUsable(track.cover_url) ? <img src={track.cover_url} alt="" className="absolute inset-0 size-full object-cover" onError={() => markBroken(track.cover_url)} /> : <Music className="absolute inset-0 m-auto size-5 text-neutral-500" />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                {playingId === track.id && <span className="flex h-3 shrink-0 items-center gap-0.5" aria-hidden="true" data-testid="instagram-music-playing">{[40, 80, 100, 70, 50].map(height => <span key={height} className="w-0.5 animate-pulse rounded-full bg-green-600" style={{height: `${height}%`}} />)}</span>}
                                <span className="truncate text-sm">{track.title}</span>
                              </span>
                              <span className="block truncate text-sm text-neutral-500">{trackDetails(track)}</span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                    <p className="flex items-center gap-1.5 border-t px-3 py-2 text-xs text-neutral-500"><Info className="size-3.5 shrink-0" />{t('Results are limited and may differ from Instagram.')}</p>
                  </PopoverContent>
                )}
              </Popover>
            )}
          </div>
          {selectedAudio && <p className="text-xs text-neutral-500" data-testid="instagram-music-part-hint">{t("Instagram doesn't let Plunk choose which part of a track plays.")}</p>}
          <RowError message={audioError} />
        </SettingsRow>
      )}

      {takesPeople && (
        <SettingsRow label={t('Collaborators')} alignTop={collaborators.length > 0}>
          {isReel && trial !== '' ? (
            <p className="flex min-h-8 items-center text-sm text-neutral-500" data-testid="instagram-collaborators-unavailable">{t('Not available on a trial reel')}</p>
          ) : (
            <Popover open={noticeOpen}>
              <PopoverTrigger asChild>
                <div className="flex flex-col gap-2" data-testid="instagram-collaborators">
                  {collaborators.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {collaborators.map(username => (
                        <span key={username} className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-sm">
                          <a href={instagramProfileUrl(username)} target="_blank" rel="noopener noreferrer" className="cursor-alias underline-offset-2 hover:underline" data-testid={`instagram-collaborator-${username}`}>@{username}</a>
                          <button type="button" className="rounded text-neutral-500 hover:text-neutral-900" data-testid={`instagram-collaborator-remove-${username}`} aria-label={t('Remove {username}', {username})} disabled={disabled} onClick={() => onMeta(removeCollaborator(metaRef.current, username))}>
                            <X className="size-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {collaborators.length < MAX_COLLABORATORS && (
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <AtSign className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
                        <Input
                          value={draft}
                          className="pl-8"
                          autoComplete="off"
                          data-testid="instagram-collaborator-input"
                          placeholder={t('Enter an Instagram username')}
                          aria-label={t('Add collaborator')}
                          disabled={disabled}
                          onChange={event => setDraft(event.target.value)}
                          onKeyDown={event => {
                            if (commitsCollaborator(event.key)) {
                              event.preventDefault();
                              addDraft();
                            }
                          }}
                          onBlur={addDraft}
                        />
                      </div>
                      <Button type="button" variant="outline" size="icon" data-testid="instagram-collaborator-add" aria-label={t('Add collaborator')} disabled={disabled} onClick={addDraft}>
                        <UserPlus className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </PopoverTrigger>
              <PopoverContent side="bottom" align="start" className="w-80 space-y-3" data-testid="instagram-collaborators-notice" onOpenAutoFocus={event => event.preventDefault()} onEscapeKeyDown={dismissNotice} onPointerDownOutside={dismissNotice}>
                <p className="text-sm">{t("Instagram can't confirm a username for us. Open one to check it's the right account.")}</p>
                <div className="flex justify-end"><Button type="button" size="sm" data-testid="instagram-collaborators-notice-dismiss" onClick={dismissNotice}>{t('Got it')}</Button></div>
              </PopoverContent>
            </Popover>
          )}
          <RowError message={collaboratorError} />
        </SettingsRow>
      )}

      {isReel && (
        <SettingsRow label={t('Trial reel')} alignTop={Boolean(trialHint) && collaborators.length === 0}>
          {collaborators.length > 0 ? (
            <p className="flex min-h-8 items-center text-sm text-neutral-500" data-testid="instagram-trial-reel-unavailable">{t('Not available with collaborators')}</p>
          ) : (
            <Popover open={pendingTrial !== null}>
              <PopoverTrigger asChild>
                <div>
                  <RadioGroup value={trial} disabled={disabled} orientation="horizontal" aria-label={t('Trial reel')} className="flex min-h-8 flex-wrap items-center gap-x-5 gap-y-2" data-testid="instagram-trial-reel" onValueChange={chooseTrial}>
                    {TRIAL_OPTIONS.map(option => (
                      <label key={option.value} className="flex cursor-pointer items-center gap-2 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50">
                        <RadioGroupItem value={option.value} data-testid={`instagram-trial-reel-${option.value || 'off'}`} />
                        <span>{t(option.label)}</span>
                      </label>
                    ))}
                  </RadioGroup>
                </div>
              </PopoverTrigger>
              <PopoverContent side="top" className="w-80 space-y-3" data-testid="instagram-trial-reel-check" onEscapeKeyDown={() => setPendingTrial(null)} onPointerDownOutside={() => setPendingTrial(null)}>
                <div className="flex justify-center overflow-hidden rounded-lg bg-amber-100 p-4" aria-hidden="true" data-testid="instagram-trial-reel-illustration"><FlaskConical className="size-6 text-amber-600" /><span className="ml-2 text-xs font-medium">{t('Trial')}</span></div>
                <p className="text-sm font-semibold">{t('Are trial reels available when you create a reel in the Instagram app?')}</p>
                <p className="text-sm text-neutral-500">{t('This only works if trial reels are available on your account. Use the Instagram mobile app to check.')}</p>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" data-testid="instagram-trial-reel-check-no" onClick={() => setPendingTrial(null)}>{t('No')}</Button>
                  <Button type="button" size="sm" data-testid="instagram-trial-reel-check-yes" onClick={() => {
                    const value = pendingTrial;
                    setPendingTrial(null);
                    patch({trial_graduation: value});
                  }}>{t("Yes, I've checked")}</Button>
                </div>
              </PopoverContent>
            </Popover>
          )}
          {trialHint && collaborators.length === 0 && <p className="text-[13px] text-neutral-500" data-testid="instagram-trial-reel-hint">{trialHint}</p>}
          <RowError message={trialError} />
        </SettingsRow>
      )}

      {isReel && (
        <SettingsRow label={t('Share to feed')}>
          <div className="flex min-h-8 items-center">
            <Switch checked={shareToFeedOf(meta)} onCheckedChange={value => patch({share_to_feed: value})} data-testid="instagram-share-to-feed" disabled={disabled} aria-label={t('Share to feed')} />
          </div>
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
