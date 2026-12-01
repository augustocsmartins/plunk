import {isCaptionless, type ContentType, contentTypeLabel} from '@plunk/shared';
import type {ReactNode} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {NETWORK_LABELS} from './ComposerAccountOptions';
import type {ComposerAccount} from '../../../lib/composer/types';

/** A text box of the composer (TryPost `ComposerNetworkCard`): the shared text, or one network's own text with its post type, counter and slots for the media tray, the toolbar and the network's settings. */
export function ComposerNetworkCard({
  testIdPrefix,
  captionTestId,
  platform,
  content,
  contentType,
  contentTypeOptions,
  disabled,
  remaining,
  issues,
  onContent,
  onContentType,
  onPaste,
  onDrop,
  media,
  toolbar,
  settings,
  warning,
  ...rest
}: {
  testIdPrefix: string;
  captionTestId: string;
  platform?: ComposerAccount['platform'];
  content: string;
  contentType?: string;
  contentTypeOptions?: string[];
  disabled?: boolean;
  /** Characters and hashtags left against the channel's limits, or null without a limit. */
  remaining?: {characters: number | null; hashtags: number | null};
  issues?: string[];
  onContent: (value: string) => void;
  onContentType?: (value: string) => void;
  onPaste?: (event: React.ClipboardEvent) => void;
  onDrop?: (event: React.DragEvent) => void;
  media?: ReactNode;
  toolbar?: ReactNode;
  settings?: ReactNode;
  warning?: ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  const {t} = useTranslation();
  const captionless = contentType ? isCaptionless(contentType as ContentType) : false;
  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-white p-4" {...rest}>
      {platform && (
        <div className="flex flex-wrap items-center gap-2" data-testid={`${testIdPrefix}-header`}>
          <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-xs font-medium" data-testid={`${testIdPrefix}-logo`}>{NETWORK_LABELS[platform]}</span>
          {contentTypeOptions && contentTypeOptions.length > 1 && (
            <div className="flex gap-1" role="group" aria-label={t('Post type')}>
              {contentTypeOptions.map(option => (
                <button
                  key={option}
                  type="button"
                  data-testid={`${testIdPrefix.replace('composer-', 'composer-type-')}-${option}`}
                  aria-pressed={contentType === option}
                  onClick={() => onContentType?.(option)}
                  className={`rounded-md border px-2 py-0.5 text-xs ${contentType === option ? 'border-primary bg-primary/10' : ''}`}
                >
                  {contentTypeLabel(option as ContentType)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {warning}
      {!captionless && (
        <textarea
          value={content}
          disabled={disabled}
          aria-label={t('Post content')}
          data-testid={captionTestId}
          rows={6}
          onChange={event => onContent(event.target.value)}
          onPaste={onPaste}
          onDrop={onDrop}
          className="min-h-32 w-full resize-y rounded-md border-0 bg-transparent p-0 text-sm outline-none focus:ring-0"
        />
      )}
      {media}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {toolbar}
        {remaining && !captionless && (
          <span className="ml-auto flex items-center gap-3 text-xs text-neutral-500" data-testid={`${testIdPrefix}-counter`}>
            {remaining.hashtags !== null && <span data-testid={`${testIdPrefix}-hashtags`} className={remaining.hashtags < 0 ? 'text-red-600' : ''}>{t('# Remaining: {count}', {count: remaining.hashtags})}</span>}
            {remaining.characters !== null && <span data-testid={`${testIdPrefix}-characters`} className={remaining.characters < 0 ? 'text-red-600' : ''}>{remaining.characters}</span>}
          </span>
        )}
      </div>
      {issues && issues.length > 0 && (
        <ul className="space-y-1 text-xs text-red-600" data-testid={`${testIdPrefix}-issues`}>
          {issues.map(issue => <li key={issue}>{issue}</li>)}
        </ul>
      )}
      {settings}
    </div>
  );
}
