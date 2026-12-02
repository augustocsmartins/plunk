import {isTikTokPrivacyLevel, TIKTOK_BRANDED_CONTENT_POLICY_URL, TIKTOK_MUSIC_USAGE_URL} from '@plunk/shared';
import type {TikTokCreatorInfoResponse} from '@plunk/types';
import {Checkbox, Switch} from '@plunk/ui';
import {AlertTriangle} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {
  brandedChange,
  disabledInteractionsPatch,
  discloseChange,
  exceedsMaxDuration,
  hasBrandToggle,
  isSelfOnlyDisabled,
  promotionalTitle,
  TIKTOK_PRIVACY_LABELS,
  TIKTOK_STRINGS,
  tiktokPrivacyOptions,
  videoDurationSec,
} from '../../../../lib/composer/tiktokSettings';
import {useTranslation} from '../../../../lib/i18n';
import {network} from '../../../../lib/network';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

const LINK_CLASS = 'font-medium underline underline-offset-2 hover:no-underline';

/**
 * TikTok's option panel (TryPost `TikTokSettings.vue`), written to TikTok's UX guidelines for the Content Posting API: the visibility has
 * no default and lists what the creator may choose (read from TikTok, else all four), "Only me" shows but is disabled on branded
 * content, the interactions the creator turned off in TikTok cannot be turned on, a photo post can add music, the disclosure of a
 * commercial post labels it, and the footer names the two pages the creator agrees to and what happens after posting. The AI label is the
 * last row, beside it in `ComposerNetworkSettings`. A TikTok that does not answer leaves the four static choices.
 */
export function TikTokSettings({workspaceId, account, contentType, media, meta, issues, disabled = false, onMeta}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const [creatorInfo, setCreatorInfo] = useState<TikTokCreatorInfoResponse | null>(null);
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const patch = (next: Record<string, unknown>) => onMeta({...metaRef.current, ...next});

  useEffect(() => {
    if (!workspaceId) return;
    let current = true;
    network
      .fetch<{success: true; data: TikTokCreatorInfoResponse}>('GET', `/workspaces/${workspaceId}/social-channels/${encodeURIComponent(account.id)}/tiktok-creator-info`)
      .then(response => current && setCreatorInfo(response.data))
      .catch(() => current && setCreatorInfo(null));
    return () => {
      current = false;
    };
  }, [workspaceId, account.id]);

  // What the creator turned off in TikTok is forced off in the post, so a disallowed value is never submitted.
  const forced = disabledInteractionsPatch(creatorInfo, meta);
  const forcedKey = JSON.stringify(forced);
  useEffect(() => {
    if (forcedKey !== '{}') patch(JSON.parse(forcedKey) as Record<string, unknown>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forcedKey]);

  const isPhoto = contentType === 'tiktok_photo';
  const isVideoPost = contentType === 'tiktok_video';
  const level = typeof meta.privacy_level === 'string' ? meta.privacy_level : '';
  const privacyError = isTikTokPrivacyLevel(level) ? null : metaIssue(issues, 'privacy_level');
  const branded = meta.brand_content_toggle === true;
  const disclose = meta.disclose === true;
  const duration = videoDurationSec(media);
  const maxDuration = creatorInfo?.max_video_post_duration_sec ?? null;

  const setBranded = (value: boolean) => {
    const change = brandedChange(value, meta);
    patch(change.patch);
    if (change.cleared) toast.warning(t(TIKTOK_STRINGS.branded_cleared_private));
  };

  const interaction = (key: 'allow_comments' | 'allow_duet' | 'allow_stitch', label: string, turnedOff: boolean, testId?: string) => (
    <label className={`flex min-h-8 items-center gap-2 text-sm ${turnedOff ? 'opacity-50' : ''}`} title={turnedOff ? t(TIKTOK_STRINGS.interaction_disabled_by_creator) : undefined}>
      <Checkbox checked={meta[key] === true} onCheckedChange={value => patch({[key]: value === true})} disabled={disabled || turnedOff} data-testid={testId ?? `tiktok-${key.replace('_', '-')}`} />
      {t(label)}
    </label>
  );

  return (
    <SettingsSection>
      <SettingsRow label={t(TIKTOK_STRINGS.privacy_level)} alignTop>
        <select
          value={isTikTokPrivacyLevel(level) ? level : ''}
          disabled={disabled}
          data-testid="tiktok-privacy-level"
          aria-label={t(TIKTOK_STRINGS.privacy_level)}
          aria-invalid={privacyError ? true : undefined}
          onChange={event => patch({privacy_level: event.target.value})}
          className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
        >
          <option value="" disabled>{t(TIKTOK_STRINGS.privacy_placeholder)}</option>
          {tiktokPrivacyOptions(creatorInfo).map(option => {
            const blocked = isSelfOnlyDisabled(option, meta);
            return (
              <option key={option} value={option} disabled={blocked} title={blocked ? t(TIKTOK_STRINGS.private_disabled_branded) : undefined}>
                {t(TIKTOK_PRIVACY_LABELS[option])}
              </option>
            );
          })}
        </select>
        <RowError message={privacyError} />
        <p className="text-xs text-neutral-500">{t(TIKTOK_STRINGS.privacy_hint)}</p>
        {branded && (
          <p className="flex items-start gap-2 rounded-md bg-amber-100 px-3 py-1.5 text-sm" data-testid="tiktok-branded-private-warning">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
            {t(TIKTOK_STRINGS.private_disabled_branded)}
          </p>
        )}
      </SettingsRow>

      {isVideoPost && exceedsMaxDuration(duration, creatorInfo) && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-1.5 text-sm text-red-700" data-testid="tiktok-max-duration">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {t(TIKTOK_STRINGS.max_duration_exceeded, {duration: duration ?? 0, max: maxDuration ?? 0})}
        </p>
      )}

      {isPhoto && (
        <SettingsRow label="">
          <div className="space-y-1">
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <Checkbox checked={meta.auto_add_music === true} onCheckedChange={value => patch({auto_add_music: value === true})} disabled={disabled} data-testid="tiktok-auto-add-music" />
              {t(TIKTOK_STRINGS.auto_add_music)}
            </label>
            <p className="text-xs text-neutral-500">{t(TIKTOK_STRINGS.auto_add_music_hint)}</p>
          </div>
        </SettingsRow>
      )}

      <SettingsRow label="">
        <div className="space-y-1">
          {interaction('allow_comments', TIKTOK_STRINGS.allow_comments, creatorInfo?.comment_disabled === true)}
          {!isPhoto && interaction('allow_duet', TIKTOK_STRINGS.allow_duet, creatorInfo?.duet_disabled === true)}
          {!isPhoto && interaction('allow_stitch', TIKTOK_STRINGS.allow_stitch, creatorInfo?.stitch_disabled === true)}
        </div>
      </SettingsRow>

      <SettingsRow label="">
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="flex min-h-8 items-center gap-3 text-sm">
              <Switch checked={disclose} onCheckedChange={value => patch(discloseChange(value))} disabled={disabled} data-testid="tiktok-disclose" />
              {t(TIKTOK_STRINGS.disclose)}
            </label>
            <p className="text-xs text-neutral-500">{t(TIKTOK_STRINGS.disclose_hint)}</p>
          </div>

          {hasBrandToggle(meta) ? (
            <div className="ml-6 flex items-start gap-2 rounded-md bg-amber-100 px-3 py-1.5 text-sm" data-testid="tiktok-promotional-label">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">{t(promotionalTitle(meta))}</p>
                <p className="text-xs">{t(TIKTOK_STRINGS.promotional_description)}</p>
              </div>
            </div>
          ) : (
            disclose && <p className="ml-6 text-xs font-medium" data-testid="tiktok-compliance-incomplete">{t(TIKTOK_STRINGS.compliance_incomplete)}</p>
          )}

          {disclose && (
            <div className="ml-6 space-y-3">
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={meta.brand_organic_toggle === true} onCheckedChange={value => patch({brand_organic_toggle: value === true})} disabled={disabled} data-testid="tiktok-brand-organic" />
                  {t(TIKTOK_STRINGS.brand_organic)}
                </label>
                <p className="ml-6 text-xs text-neutral-500">{t(TIKTOK_STRINGS.brand_organic_hint)}</p>
              </div>
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={branded} onCheckedChange={value => setBranded(value === true)} disabled={disabled} data-testid="tiktok-brand-content" />
                  {t(TIKTOK_STRINGS.brand_content)}
                </label>
                <p className="ml-6 text-xs text-neutral-500">{t(TIKTOK_STRINGS.brand_content_hint)}</p>
              </div>
            </div>
          )}
        </div>
      </SettingsRow>

      <SettingsRow label="">
        <div className="space-y-1 pb-4 text-xs break-words text-neutral-500" data-testid="tiktok-compliance">
          <p>
            {t(TIKTOK_STRINGS.compliance_agree)}{' '}
            {branded && (
              <>
                <a href={TIKTOK_BRANDED_CONTENT_POLICY_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>{t(TIKTOK_STRINGS.compliance_branded_policy)}</a>{' '}
                {t(TIKTOK_STRINGS.compliance_and)}{' '}
              </>
            )}
            <a href={TIKTOK_MUSIC_USAGE_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>{t(TIKTOK_STRINGS.compliance_music_usage)}</a>
          </p>
          <p>{t(TIKTOK_STRINGS.processing_hint)}</p>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
