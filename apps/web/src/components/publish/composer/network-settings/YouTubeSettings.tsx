import {Checkbox, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea} from '@plunk/ui';
import {YOUTUBE_TITLE_MAX, youtubeDescriptionViolation} from '@plunk/shared';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {violationMessage} from '../../../../lib/composer/postMessages';
import {
  CATEGORY_OPTIONS,
  categoryOf,
  flagOf,
  LICENSE_OPTIONS,
  licenseOf,
  PRIVACY_OPTIONS,
  privacyOf,
  titleOf,
  toNullableText,
  YOUTUBE_DESCRIPTION_MAX_BYTES,
  youtubeDescriptionBytes,
} from '../../../../lib/composer/youtubeSettings';
import {useTranslation} from '../../../../lib/i18n';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

function Flag({testId, label, checked, disabled, onChange}: {testId: string; label: ReactNode; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={checked} disabled={disabled} data-testid={testId} onCheckedChange={value => onChange(value === true)} />
      <span>{label}</span>
    </label>
  );
}

/**
 * YouTube's option panel (TryPost `YouTubeSettings.vue`): the title (the explicit one, else the first line of the caption, as the publisher
 * does), category and visibility, license, the three switches and, for a post that already carries one, its own description counted in UTF-8
 * bytes (YouTube's limit is 5000 bytes, not characters). The AI label row sits beside it in `ComposerNetworkSettings`.
 */
export function YouTubeSettings({content = '', meta, issues, disabled = false, onMeta}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const metaRef = useRef(meta);
  useEffect(() => {
    metaRef.current = meta;
  });
  const patch = (next: Record<string, unknown>) => onMeta({...metaRef.current, ...next});
  // The description row exists for a post that arrived with one (from the API or a copy); a post written here sends its text as the description.
  const [showsDescription] = useState(() => toNullableText(meta.description) !== null);

  const title = titleOf(meta, content);
  const titleError = metaIssue(issues, 'title');
  const description = toNullableText(meta.description) === null ? '' : (meta.description as string);
  const used = youtubeDescriptionBytes(description);
  const violation = youtubeDescriptionViolation(meta.description);
  const descriptionError = violation === null ? metaIssue(issues, 'description') : violationMessage(violation);

  return (
    <SettingsSection>
      <SettingsRow label={t('Title')}>
        <input
          value={title}
          disabled={disabled}
          data-testid="youtube-title"
          aria-label={t('Title')}
          aria-invalid={titleError || Array.from(title).length > YOUTUBE_TITLE_MAX ? true : undefined}
          placeholder={t('Enter a title for your video')}
          onChange={event => patch({title: toNullableText(event.target.value)})}
          className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
        />
        <RowError message={titleError} />
      </SettingsRow>
      <SettingsRow label={t('Category')}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
          <Select value={categoryOf(meta)} disabled={disabled} onValueChange={value => patch({category_id: value})}>
            <SelectTrigger className="w-full" data-testid="youtube-category" aria-label={t('Category')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORY_OPTIONS.map(option => (
                <SelectItem key={option.value} value={option.value} data-testid={`youtube-category-${option.value}`}>{t(option.label)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[13px] font-medium">{t('Visibility')}</span>
          <Select value={privacyOf(meta)} disabled={disabled} onValueChange={value => patch({privacy_status: value})}>
            <SelectTrigger className="w-full" data-testid="youtube-privacy" aria-label={t('Visibility')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIVACY_OPTIONS.map(option => (
                <SelectItem key={option.value} value={option.value} data-testid={`youtube-privacy-${option.value}`}>{t(option.label)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </SettingsRow>
      <SettingsRow label={t('License')}>
        <Select value={licenseOf(meta)} disabled={disabled} onValueChange={value => patch({license: value})}>
          <SelectTrigger className="w-full" data-testid="youtube-license" aria-label={t('License')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LICENSE_OPTIONS.map(option => (
              <SelectItem key={option.value} value={option.value} data-testid={`youtube-license-${option.value}`}>{t(option.label)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
      <div className="flex min-h-8 flex-wrap items-center gap-x-6 gap-y-2 sm:pl-[142px]">
        <Flag testId="youtube-notify-subscribers" label={t('Notify subscribers')} checked={flagOf(meta, 'notify_subscribers', true)} disabled={disabled} onChange={value => patch({notify_subscribers: value})} />
        <Flag testId="youtube-embeddable" label={t('Allow embedding')} checked={flagOf(meta, 'embeddable', true)} disabled={disabled} onChange={value => patch({embeddable: value})} />
        <Flag testId="youtube-made-for-kids" label={t('Made for kids')} checked={flagOf(meta, 'made_for_kids', false)} disabled={disabled} onChange={value => patch({made_for_kids: value})} />
      </div>
      {showsDescription && (
        <SettingsRow label={t('Description')} alignTop>
          <Textarea
            value={description}
            disabled={disabled}
            data-testid="youtube-description"
            aria-label={t('Description')}
            aria-invalid={descriptionError ? true : undefined}
            placeholder={t('Video description')}
            onChange={event => patch({description: toNullableText(event.target.value) === null ? null : event.target.value})}
            className="min-h-32 w-full resize-y"
          />
          <p className={`block text-xs ${descriptionError ? 'text-red-600' : 'text-neutral-500'}`} data-testid="youtube-description-count">
            {t('{used} / {limit} bytes', {used: String(used), limit: String(YOUTUBE_DESCRIPTION_MAX_BYTES)})}
          </p>
          <RowError message={descriptionError} />
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
