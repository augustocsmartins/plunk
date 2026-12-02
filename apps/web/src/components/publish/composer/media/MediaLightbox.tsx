import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@plunk/ui';
import {ChevronLeft, ChevronRight, Play, X, ZoomIn, ZoomOut} from 'lucide-react';
import {useState} from 'react';

import type {MediaItem} from '../../../../lib/composer/types';
import {useTranslation} from '../../../../lib/i18n';
import {isImage, isVideo} from '../../../../lib/media/mediaType';
import {videoFrameUrl} from '../../../../lib/media/videoCover';

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.5;

/**
 * A full-size look at the images and videos of a post (TryPost `MediaLightbox.vue`): opens at the clicked one, moves with the buttons
 * and the arrow keys, closes on Escape, zooms an image up to 3x, plays a video and shows the alt text.
 */
export function MediaLightbox({items, startIndex = 0, open, onOpenChange}: {items: MediaItem[]; startIndex?: number; open: boolean; onOpenChange: (open: boolean) => void}) {
  const {t} = useTranslation();
  const visuals = items.filter(item => isImage(item) || isVideo(item));
  const visualIndexOf = (itemIndex: number): number => {
    const following = items.slice(Math.max(0, itemIndex)).find(item => visuals.includes(item));
    return following ? visuals.indexOf(following) : 0;
  };
  const [index, setIndex] = useState(() => visualIndexOf(startIndex));
  const [zoom, setZoom] = useState(MIN_ZOOM);
  // Opening (or asking for another start) goes back to the first look: state adjusted while rendering, not in an effect.
  const [shown, setShown] = useState({open, startIndex});
  if (shown.open !== open || shown.startIndex !== startIndex) {
    setShown({open, startIndex});
    if (open) {
      setIndex(visualIndexOf(startIndex));
      setZoom(MIN_ZOOM);
    }
  }
  const current = visuals[index] ?? null;
  const many = visuals.length > 1;
  const go = (next: number) => {
    setIndex(Math.min(Math.max(next, 0), visuals.length - 1));
    setZoom(MIN_ZOOM);
  };
  const alt = current?.meta?.alt_text;

  return (
    <Dialog open={open && current !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[90vh] max-w-5xl flex-col gap-3 border-0 bg-black/95 p-4 text-white [&>button]:hidden"
        data-testid="media-lightbox"
        onKeyDown={event => {
          if (event.key === 'ArrowRight') go(index + 1);
          if (event.key === 'ArrowLeft') go(index - 1);
        }}
      >
        <DialogTitle className="sr-only">{current?.original_filename ?? t('Media')}</DialogTitle>
        <DialogDescription className="sr-only">{alt ?? ''}</DialogDescription>
        <div className="flex items-center justify-between">
          <span className="text-sm" data-testid="media-lightbox-counter">{many ? `${index + 1} / ${visuals.length}` : ''}</span>
          <div className="flex items-center gap-2">
            {current && isImage(current) && (
              <>
                <button type="button" aria-label={t('Zoom out')} data-testid="media-lightbox-zoom-out" disabled={zoom <= MIN_ZOOM} className="rounded-md p-1.5 hover:bg-white/10 disabled:opacity-40" onClick={() => setZoom(Math.max(MIN_ZOOM, zoom - ZOOM_STEP))}><ZoomOut className="size-5" /></button>
                <button type="button" aria-label={t('Zoom in')} data-testid="media-lightbox-zoom-in" disabled={zoom >= MAX_ZOOM} className="rounded-md p-1.5 hover:bg-white/10 disabled:opacity-40" onClick={() => setZoom(Math.min(MAX_ZOOM, zoom + ZOOM_STEP))}><ZoomIn className="size-5" /></button>
              </>
            )}
            <button type="button" aria-label={t('Close')} data-testid="media-lightbox-close" className="rounded-md p-1.5 hover:bg-white/10" onClick={() => onOpenChange(false)}><X className="size-5" /></button>
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden" data-testid="media-lightbox-stage">
          {many && index > 0 && <button type="button" aria-label={t('Previous')} data-testid="media-lightbox-previous" className="absolute left-2 z-10 rounded-full bg-white/15 p-2 hover:bg-white/25" onClick={() => go(index - 1)}><ChevronLeft className="size-6" /></button>}
          {current && isVideo(current) ? (
            <video key={current.id} src={videoFrameUrl(current)} poster={current.meta?.cover?.url} controls autoPlay={false} className="max-h-full max-w-full" data-testid="media-lightbox-video" />
          ) : current ? (
            <img key={current.id} src={current.url} alt={alt ?? current.original_filename ?? ''} className="max-h-full max-w-full object-contain transition-transform" style={{transform: `scale(${zoom})`}} data-testid="media-lightbox-image" />
          ) : null}
          {many && index < visuals.length - 1 && <button type="button" aria-label={t('Next')} data-testid="media-lightbox-next" className="absolute right-2 z-10 rounded-full bg-white/15 p-2 hover:bg-white/25" onClick={() => go(index + 1)}><ChevronRight className="size-6" /></button>}
        </div>
        {alt && <p className="max-h-16 overflow-y-auto text-center text-sm text-white/80" data-testid="media-lightbox-alt-text">{alt}</p>}
        {many && (
          <div className="flex justify-center gap-2 overflow-x-auto" data-testid="media-lightbox-thumbnails">
            {visuals.map((item, position) => (
              <button key={item.id} type="button" aria-label={`${position + 1}`} aria-current={position === index} data-testid={`media-lightbox-thumbnail-${position}`} className={`relative size-14 shrink-0 overflow-hidden rounded-md border-2 ${position === index ? 'border-white' : 'border-transparent opacity-60'}`} onClick={() => go(position)}>
                {isVideo(item) ? <span className="flex size-full items-center justify-center bg-neutral-800"><Play className="size-4" /></span> : <img src={item.url} alt="" className="size-full object-cover" />}
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
