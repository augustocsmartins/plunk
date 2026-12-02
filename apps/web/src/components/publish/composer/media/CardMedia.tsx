import {altTextMaxLength, facebookLinkPreviewUrl} from '@plunk/shared';
import {useEffect, useMemo, useRef, useState} from 'react';

import {useConfig} from '../../../../lib/hooks/useConfig';
import {type FetchLinkCard, useLinkCard} from '../../../../lib/composer/linkCard';
import {type EditorTab, rulesFor} from '../../../../lib/composer/mediaEditor';
import {replacementFor} from '../../../../lib/composer/mediaEdits';
import type {MediaItem} from '../../../../lib/composer/types';
import {mediaUploadLimitsFor} from '../../../../lib/media/heic';
import {directUpload, type UploadedMedia} from '../../../../lib/media/uploadClient';
import {useMediaUpload} from '../../../../lib/media/useMediaUpload';
import {registerCardMedia} from '../../../../lib/mediaSources/cardRegistry';
import {useMediaSourceActions} from '../../../../lib/mediaSources/useMediaSourceActions';
import type {ComposerSlotContext} from '../PostComposerDialog';
import {ComposerLinkCard} from './LinkCardView';
import {MediaEditorDialog} from './MediaEditorDialog';
import {MediaLightbox} from './MediaLightbox';
import {MediaTray, type TrayUploader} from './MediaTray';

/** Networks whose posts show the card of a link in the text. Instagram publishes none; stage 5 networks join here. */
export const LINK_CARD_NETWORKS: readonly string[] = ['FACEBOOK', 'THREADS', 'TELEGRAM'];

/** Files pasted or dropped on a card's text box reach that card's tray through here (the tray registers its adder). */
const adders = new Map<string, (files: File[]) => void>();
export const addFilesToTray = (key: string, files: File[]): boolean => {
  const add = adders.get(key);
  if (!add) return false;
  add(files);
  return true;
};

/**
 * One text box's media (TryPost `MediaTray` with its uploader, editor and lightbox, and the link card): the shared step's tray or a
 * network card's. Uploads go straight to the bucket and report to the composer, which blocks closing and saving while one runs.
 */
export function CardMedia({context, fetchLinkCard}: {context: ComposerSlotContext; fetchLinkCard?: FetchLinkCard}) {
  const {group, destination, state, setMedia, setMeta, workspaceId, reportUploads, disabled} = context;
  const {data: config} = useConfig();
  const transformBaseUrl = config?.features?.storage?.mediaTransformBaseUrl ?? null;
  const aiEnabled = config?.features?.ai?.enabled === true;
  const key = group?.key ?? 'base';
  const prefix = group ? `composer-${group.anchor.id}` : 'composer-base';
  const items = group ? (destination?.media ?? []) : state.media;
  const contentTypes = context.contentTypes;
  const contentTypesKey = contentTypes.join(',');
  const rules = useMemo(() => rulesFor(contentTypesKey ? contentTypesKey.split(',') : []), [contentTypesKey]);
  const limits = mediaUploadLimitsFor(config);

  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });
  const uploader = useMediaUpload({
    workspaceId: workspaceId ?? '',
    limits: () => limits,
    onReady: (uploaded, _key, replaces) => {
      const item = uploaded as unknown as MediaItem;
      const current = itemsRef.current;
      const target = replaces ? current.findIndex(candidate => candidate.id === replaces) : -1;
      const next = target >= 0 ? current.map((candidate, index) => (index === target ? replacementFor(candidate, item) : candidate)) : [...current, item];
      itemsRef.current = next;
      setMedia(next);
    },
  });
  const tray: TrayUploader = uploader;
  const {track, editItemInCanva} = useMediaSourceActions(workspaceId ?? '', uploader.queue);
  useEffect(
    () =>
      registerCardMedia(key, {
        track,
        pickFiles: () => document.querySelector<HTMLInputElement>(`[data-testid="${prefix}-file-input"]`)?.click(),
      }),
    [key, prefix, track],
  );

  useEffect(() => context.reportUploads(key, {busy: uploader.busy, failed: uploader.failed}), [uploader.busy, uploader.failed, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => reportUploads(key, {busy: false, failed: false}), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    adders.set(key, uploader.add);
    return () => void adders.delete(key);
  }, [key, uploader.add]);

  const [editor, setEditor] = useState<{index: number; tab: EditorTab} | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);

  const anchor = group?.anchor;
  const takesLinkCard = Boolean(anchor && LINK_CARD_NETWORKS.includes(anchor.platform) && destination?.meta.link_preview !== false);
  const {card} = useLinkCard(destination?.content ?? '', items, takesLinkCard ? fetchLinkCard : undefined, anchor?.platform === 'FACEBOOK' ? facebookLinkPreviewUrl : undefined);

  const altLimit = Math.min(1000, ...context.accounts.filter(account => state.selectedAccountIds.includes(account.id)).map(account => altTextMaxLength(account.platform) ?? 1000));
  // The editor waits for exactly one network: with none picked there is nothing to edit for, and with several each card edits its own.
  const editingLocked = group === null && new Set(state.selectedAccountIds.map(id => context.accounts.find(account => account.id === id)?.platform)).size !== 1;
  const itemErrors = Object.fromEntries(context.issues.filter(issue => /^media\.\d+/.test(issue.field)).map(issue => [Number(issue.field.split('.')[1]), issue.message]));

  return (
    <div className="space-y-3" data-testid={`${prefix}-media`}>
      <MediaTray items={items} onItems={setMedia} uploader={tray} limits={limits} transformBaseUrl={transformBaseUrl} disabled={disabled} testIdPrefix={prefix} contentTypes={contentTypes} rules={rules} itemErrors={itemErrors} editingLocked={editingLocked} onEdit={(index, tab) => setEditor({index, tab})} onOpen={setLightbox} onEditInCanva={index => void editItemInCanva(items[index]!)} />
      {card && (
        <ComposerLinkCard card={card} testIdPrefix={`${prefix}-link-card`} disabled={disabled} onRemove={() => destination && setMeta({...destination.meta, link_preview: false})} />
      )}
      {editor && (
        <MediaEditorDialog
          open
          onOpenChange={open => !open && setEditor(null)}
          items={items}
          index={editor.index}
          tab={editor.tab}
          rules={rules}
          workspaceId={workspaceId ?? ''}
          aiEnabled={aiEnabled}
          altLimit={altLimit}
          upload={(file): Promise<UploadedMedia> => directUpload({workspaceId: workspaceId ?? '', file})}
          onApply={setMedia}
        />
      )}
      <MediaLightbox items={items} startIndex={lightbox ?? 0} open={lightbox !== null} onOpenChange={open => !open && setLightbox(null)} />
    </div>
  );
}
