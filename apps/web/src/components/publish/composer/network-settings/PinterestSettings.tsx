import {PINTEREST_TITLE_MAX} from '@plunk/shared';
import {useEffect, useRef} from 'react';

import {useTranslation} from '../../../../lib/i18n';
import {PinterestBoardPicker} from './PinterestBoardPicker';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
/** A blank field is no value (`null`), as TryPost saves it. */
const nullable = (value: string): string | null => (value.trim() === '' ? null : value);

/**
 * Pinterest's option panel (TryPost `PinterestSettings.vue`): the pin title, its destination link and the board it is pinned to. The caption
 * is the pin's description. A saved board that is no longer chosen shows its stored error under the picker only while none is picked.
 */
export function PinterestSettings({workspaceId, account, meta, issues, disabled = false, onMeta}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const metaRef = useRef(meta);
  useEffect(() => {
    metaRef.current = meta;
  });
  const patch = (next: Record<string, unknown>) => onMeta({...metaRef.current, ...next});
  const title = textOf(meta.title);
  const boardId = textOf(meta.board_id) === '' ? null : textOf(meta.board_id);
  const titleError = metaIssue(issues, 'title');
  const linkError = metaIssue(issues, 'link');
  const boardError = boardId === null ? metaIssue(issues, 'board_id') : null;

  return (
    <SettingsSection>
      <SettingsRow label={t('Title')} alignTop>
        <input
          value={title}
          disabled={disabled}
          data-testid="pinterest-title"
          aria-label={t('Title')}
          aria-invalid={titleError || Array.from(title).length > PINTEREST_TITLE_MAX ? true : undefined}
          placeholder={t('Add a title for your Pin')}
          onChange={event => patch({title: nullable(event.target.value)})}
          className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
        />
        <RowError message={titleError} />
      </SettingsRow>
      <SettingsRow label={t('Link')} alignTop>
        <input
          value={textOf(meta.link)}
          disabled={disabled}
          data-testid="pinterest-link"
          aria-label={t('Link')}
          aria-invalid={linkError ? true : undefined}
          placeholder={t('Destination link (https://...)')}
          onChange={event => patch({link: nullable(event.target.value)})}
          className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
        />
        <RowError message={linkError} />
      </SettingsRow>
      <SettingsRow label={t('Pinning to')} alignTop>
        {workspaceId !== undefined && (
          <PinterestBoardPicker
            workspaceId={workspaceId}
            accountId={account.id}
            username={account.username}
            value={boardId}
            disabled={disabled}
            invalid={boardError !== null}
            onChange={board => patch({board_id: board})}
          />
        )}
        <RowError message={boardError} />
      </SettingsRow>
    </SettingsSection>
  );
}
