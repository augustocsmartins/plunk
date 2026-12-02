import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger} from '@plunk/ui';
import {ImagePlus, Upload} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useTranslation} from '../../../../lib/i18n';
import {defaultCanvaPreset, openCanva} from '../../../../lib/mediaSources/canva';
import {pickFromGoogleDrive, preloadGoogleDrive} from '../../../../lib/mediaSources/googleDrive';
import {pickFromGooglePhotos} from '../../../../lib/mediaSources/googlePhotos';
import type {MediaImportStarted, MediaSourceOption} from '../../../../lib/mediaSources/types';
import {startMediaImport} from '../../../../lib/mediaSources/useMediaImport';
import {GiphyDialog, UnsplashDialog} from './SourceDialogs';
import {SourceIcon} from './SourceIcon';

const PRESET_LABELS: Record<string, string> = {
  square: 'Square 1:1',
  portrait_4_5: 'Portrait 4:5',
  portrait_3_4: 'Portrait 3:4',
  landscape: 'Landscape 1.91:1',
  story: 'Story 9:16',
};

/**
 * The toolbar's one media button (TryPost `MediaSourceMenu.vue`): its menu lists the upload from the computer first, then every
 * source whose keys exist on the server. Giphy and Unsplash open a picker; Google Drive and Photos and Canva open a sign-in popup;
 * every pick ends as a pending tile in the tray (`onImportStarted`) that fills when the server has downloaded the file.
 */
export function MediaSourceMenu({
  testIdPrefix,
  workspaceId,
  sources,
  heic = false,
  disabled = false,
  disabledReason,
  locale = 'en',
  onUpload,
  onImportStarted,
}: {
  testIdPrefix: string;
  workspaceId: string;
  sources: MediaSourceOption[];
  heic?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  locale?: string;
  onUpload: () => void;
  onImportStarted: (started: MediaImportStarted) => void;
}) {
  const {t} = useTranslation();
  const [giphy, setGiphy] = useState(false);
  const [unsplash, setUnsplash] = useState(false);
  const waits = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    waits.current = controller;
    return () => controller.abort();
  }, []);

  const preloadSources = () => sources.forEach(option => option.source === 'google_drive' && preloadGoogleDrive(option.config));
  const started = (option: MediaSourceOption, importId: string) => onImportStarted({importId, label: option.label});
  const failed = () => toast.error(t('The file could not be imported. Please try again.'));

  const designInCanva = async (option: MediaSourceOption, preset: string | undefined) => {
    if (!preset) return;
    const result = await openCanva(workspaceId, preset, waits.current.signal);
    if (result) onImportStarted({importId: result.importId, label: option.label, replaces: result.replaces});
  };
  const fromDrive = async (option: MediaSourceOption) => {
    let picked: Awaited<ReturnType<typeof pickFromGoogleDrive>>;
    try {
      picked = await pickFromGoogleDrive(workspaceId, option.config, locale, heic, waits.current.signal);
    } catch {
      return failed();
    }
    if (!picked) return;
    (await startMediaImport(workspaceId, {source: option.source, access_token: picked.accessToken, file: picked.file})).forEach(id => started(option, id));
  };
  const fromPhotos = async (option: MediaSourceOption) => {
    let picked: Awaited<ReturnType<typeof pickFromGooglePhotos>>;
    try {
      picked = await pickFromGooglePhotos(workspaceId, waits.current.signal);
    } catch {
      return failed();
    }
    if (!picked) return;
    (await startMediaImport(workspaceId, {source: option.source, session_id: picked.sessionId})).forEach(id => started(option, id));
  };
  const pick = (option: MediaSourceOption) => {
    if (option.source === 'giphy') setGiphy(true);
    else if (option.source === 'unsplash') setUnsplash(true);
    else if (option.source === 'google_drive') void fromDrive(option);
    else if (option.source === 'google_photos') void fromPhotos(option);
  };

  if (disabled) {
    return (
      <span className="flex size-8 cursor-not-allowed items-center justify-center text-neutral-400" role="img" aria-label={disabledReason} title={disabledReason} data-testid={`${testIdPrefix}-media-source-disabled`}>
        <ImagePlus className="size-4" />
      </span>
    );
  }
  return (
    <>
      <DropdownMenu onOpenChange={open => open && preloadSources()}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('Add media')} title={t('Add media')} data-testid={`${testIdPrefix}-media-source-menu`} onPointerEnter={preloadSources} onFocus={preloadSources}>
            <ImagePlus className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} className="min-w-48" data-testid={`${testIdPrefix}-media-source-list`}>
          <DropdownMenuItem data-testid="media-source-upload" onSelect={onUpload}>
            <Upload className="size-4" />
            {t('Upload from computer')}
          </DropdownMenuItem>
          {sources.length > 0 && <DropdownMenuSeparator />}
          {sources.map(option =>
            option.source === 'canva' ? (
              <DropdownMenuSub key={option.source}>
                <DropdownMenuSubTrigger data-testid="media-source-canva">
                  <SourceIcon source="canva" />
                  <span className="ms-2">{option.label}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {(option.presets ?? []).map(preset => (
                    <DropdownMenuItem key={preset.value} data-testid={`canva-preset-${preset.value}`} onSelect={() => void designInCanva(option, preset.value)}>
                      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
                        {t(PRESET_LABELS[preset.value] ?? preset.value)}
                        <span className="text-xs tabular-nums text-neutral-500">
                          ({preset.width}×{preset.height}){preset.is_default && <> · <span data-testid={`canva-preset-${preset.value}-default`}>{t('Default')}</span></>}
                        </span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuItem key={option.source} data-testid={`media-source-${option.source}`} onSelect={() => pick(option)}>
                <SourceIcon source={option.source} />
                <span className="ms-2">{option.label}</span>
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {giphy && <GiphyDialog open onOpenChange={setGiphy} workspaceId={workspaceId} onImportStarted={onImportStarted} />}
      {unsplash && <UnsplashDialog open onOpenChange={setUnsplash} workspaceId={workspaceId} onImportStarted={onImportStarted} />}
    </>
  );
}

export {defaultCanvaPreset};
