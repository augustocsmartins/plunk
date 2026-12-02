import {Loader2} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../../../../lib/i18n';
import {network} from '../../../../lib/network';
import {startMediaImport} from '../../../../lib/mediaSources/useMediaImport';
import type {MediaImportStarted} from '../../../../lib/mediaSources/types';
import {SourceIcon} from './SourceIcon';
import {type PickerPage, SourcePickerDialog} from './SourcePickerDialog';

interface GiphyGif {
  id: string;
  title: string | null;
  url_preview: string;
  url: string;
  width: number;
  height: number;
  giphy_url: string | null;
}

interface UnsplashPhoto {
  id: string;
  url_small: string;
  url_regular: string;
  download_location: string;
  description: string | null;
  width: number;
  height: number;
  author: {name: string; url: string | null};
  unsplash_url: string;
}

const pageQuery = (term: string, page: number): string => (term ? `search?${new URLSearchParams({query: term, page: String(page)})}` : `trending?page=${page}`);

/** The GIPHY picker (TryPost `GiphyDialog.vue`). A pick starts an import and hands it to the post, which shows it loading. */
export function GiphyDialog({open, onOpenChange, workspaceId, onImportStarted}: {open: boolean; onOpenChange: (open: boolean) => void; workspaceId: string; onImportStarted: (started: MediaImportStarted) => void}) {
  const {t} = useTranslation();
  const [saving, setSaving] = useState<string | null>(null);

  const pick = async (gif: GiphyGif) => {
    if (saving) return;
    setSaving(gif.id);
    try {
      const ids = await startMediaImport(workspaceId, {source: 'giphy', url: gif.url, gif_id: gif.id, ...(gif.giphy_url ? {giphy_url: gif.giphy_url} : {})});
      if (ids.length === 0) return;
      for (const importId of ids) onImportStarted({importId, label: 'GIPHY'});
      onOpenChange(false);
    } finally {
      setSaving(null);
    }
  };

  return (
    <SourcePickerDialog<GiphyGif>
      open={open}
      onOpenChange={onOpenChange}
      testId="giphy"
      title="GIPHY"
      icon={<SourceIcon source="giphy" className="size-5" />}
      placeholder={t('Search GIFs')}
      emptyText={t('No GIFs found. Try another search.')}
      errorText={t("GIPHY isn't available right now. Try again in a few minutes.")}
      readPage={async (term, page): Promise<PickerPage<GiphyGif>> => {
        const response = await network.fetch<{data: {results: GiphyGif[]; has_more: boolean}}>('GET', `/workspaces/${workspaceId}/media/giphy/${pageQuery(term, page)}`);
        return {results: response.data.results, hasMore: response.data.has_more};
      }}
      renderItem={gif => (
        <button type="button" data-testid={`giphy-gif-${gif.id}`} disabled={saving !== null} aria-label={gif.title || 'GIPHY'} className="relative block w-full overflow-hidden rounded-md bg-neutral-100 disabled:opacity-60" style={gif.width && gif.height ? {aspectRatio: `${gif.width} / ${gif.height}`} : undefined} onClick={() => void pick(gif)}>
          <img src={gif.url_preview} alt={gif.title || 'GIPHY'} loading="lazy" className="size-full object-cover" />
          {saving === gif.id && <span className="absolute inset-0 flex items-center justify-center bg-white/60"><Loader2 className="size-5 animate-spin" /></span>}
        </button>
      )}
    />
  );
}

/** The Unsplash picker (TryPost `UnsplashDialog.vue`): each photo credits its photographer, as Unsplash's guidelines ask. */
export function UnsplashDialog({open, onOpenChange, workspaceId, onImportStarted}: {open: boolean; onOpenChange: (open: boolean) => void; workspaceId: string; onImportStarted: (started: MediaImportStarted) => void}) {
  const {t} = useTranslation();
  const [saving, setSaving] = useState<string | null>(null);

  const pick = async (photo: UnsplashPhoto) => {
    if (saving) return;
    setSaving(photo.id);
    try {
      const ids = await startMediaImport(workspaceId, {
        source: 'unsplash',
        url: photo.url_regular,
        filename: `unsplash-${photo.id}.jpg`,
        download_location: photo.download_location,
        photo_id: photo.id,
        author_name: photo.author.name,
        ...(photo.author.url ? {author_url: photo.author.url} : {}),
      });
      if (ids.length === 0) return;
      for (const importId of ids) onImportStarted({importId, label: 'Unsplash'});
      onOpenChange(false);
    } finally {
      setSaving(null);
    }
  };

  const credit = (photo: UnsplashPhoto) => {
    const parts = t('Photo by {author} on {unsplash}', {author: '\u0000', unsplash: '\u0001'}).split(/(\u0000|\u0001)/).filter(part => part !== '');
    return (
      <span data-testid={`unsplash-credit-${photo.id}`}>
        {parts.map((part, index) =>
          part === '\u0000' ? (
            <a key={index} href={photo.author.url ?? undefined} target="_blank" rel="noopener noreferrer" className="underline" data-testid={`unsplash-author-${photo.id}`}>{photo.author.name}</a>
          ) : part === '\u0001' ? (
            <a key={index} href={photo.unsplash_url} target="_blank" rel="noopener noreferrer" className="underline">Unsplash</a>
          ) : (
            <span key={index}>{part}</span>
          ),
        )}
      </span>
    );
  };

  return (
    <SourcePickerDialog<UnsplashPhoto>
      open={open}
      onOpenChange={onOpenChange}
      testId="unsplash"
      title="Unsplash"
      icon={<SourceIcon source="unsplash" className="size-5" />}
      placeholder={t('Search free high-resolution photos')}
      emptyText={t('No photos found. Try another search.')}
      errorText={t("Unsplash isn't available right now. Please try again in a few minutes.")}
      readPage={async (term, page): Promise<PickerPage<UnsplashPhoto>> => {
        const response = await network.fetch<{data: {results: UnsplashPhoto[]; total_pages?: number}}>('GET', `/workspaces/${workspaceId}/media/unsplash/${pageQuery(term, page)}`);
        const results = response.data.results ?? [];
        return {results, hasMore: term ? page < (response.data.total_pages ?? 0) : results.length > 0};
      }}
      renderItem={photo => (
        <figure className="space-y-1">
          <button type="button" data-testid={`unsplash-photo-${photo.id}`} disabled={saving !== null} aria-label={photo.description || t('Photo by {author}', {author: photo.author.name})} className="relative block w-full overflow-hidden rounded-md bg-neutral-100 disabled:opacity-60" style={photo.width && photo.height ? {aspectRatio: `${photo.width} / ${photo.height}`} : undefined} onClick={() => void pick(photo)}>
            <img src={photo.url_small} alt={photo.description || ''} loading="lazy" className="size-full object-cover" />
            {saving === photo.id && <span className="absolute inset-0 flex items-center justify-center bg-white/60"><Loader2 className="size-5 animate-spin" /></span>}
          </button>
          <figcaption className="truncate text-xs text-neutral-500">{credit(photo)}</figcaption>
        </figure>
      )}
    />
  );
}
