import {ChevronLeft, ChevronRight, Image as ImageIcon, Play} from 'lucide-react';
import {type ComponentType, type ReactNode, useEffect, useState} from 'react';

import type {ComposerAccount, MediaItem} from '../../../../lib/composer/types';
import {videoFrameUrl} from '../../../../lib/media/videoCover';
import {isVideo} from '../../../../lib/media/mediaType';

export type PreviewAccount = Pick<ComposerAccount, 'id' | 'platform' | 'display_name' | 'username' | 'display_label' | 'handle_label' | 'avatar_url'>;

export interface PreviewProps {
  socialAccount: PreviewAccount;
  content: string;
  media: MediaItem[];
  contentType?: string;
  meta?: Record<string, unknown>;
}

const initials = (label: string): string =>
  label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(word => Array.from(word)[0]?.toUpperCase() ?? '')
    .join('');

export function PreviewAvatar({account, square = false, className = ''}: {account: PreviewAccount; square?: boolean; className?: string}) {
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden bg-neutral-900 text-sm font-medium text-white ${square ? 'rounded-md' : 'rounded-full'} ${className}`}>
      {account.avatar_url ? <img src={account.avatar_url} alt={account.display_label} className="size-full object-cover" /> : initials(account.display_label)}
    </span>
  );
}

const TOKEN = /(^|[^\p{L}\p{N}_])(https?:\/\/\S*[^\s.,!?;:)'"]|www\.\S*[^\s.,!?;:)'"]|[#@][\p{L}\p{N}_]+)/gu;

/** The text of a preview with its links and tags told apart; `links: false` leaves links plain, as Instagram shows them. */
export function PreviewText({text, links = true}: {text: string; links?: boolean}) {
  const parts: Array<{kind: 'text' | 'link' | 'tag'; value: string}> = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN)) {
    const start = (match.index ?? 0) + match[1]!.length;
    if (start > cursor) parts.push({kind: 'text', value: text.slice(cursor, start)});
    parts.push({kind: /^[#@]/.test(match[2]!) ? 'tag' : 'link', value: match[2]!});
    cursor = start + match[2]!.length;
  }
  if (cursor < text.length) parts.push({kind: 'text', value: text.slice(cursor)});
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((part, index) => (
        <span key={index} className={part.kind === 'tag' || (part.kind === 'link' && links) ? 'text-blue-700 underline underline-offset-2' : ''}>{part.value}</span>
      ))}
    </span>
  );
}

/** A preview's video: the picked cover frame until it plays (`VideoPreview`). */
export function PreviewVideo({item, className, onPlay, onPause}: {item: MediaItem; className?: string; onPlay?: (video: HTMLVideoElement) => void; onPause?: () => void}) {
  const cover = item.meta?.cover?.url;
  return (
    <video src={videoFrameUrl(item)} poster={cover} controls preload="metadata" className={className} data-testid="preview-video" onPlay={event => onPlay?.(event.currentTarget)} onPause={() => onPause?.()} onEnded={() => onPause?.()} />
  );
}

/** The media of a preview with arrows and dots for several items (`PostMediaPreview`). */
export function PostMediaPreview({media, placeholderIcon: Placeholder = ImageIcon, showArrows = true, showDots = true, mediaClass = 'h-full w-full object-cover', placeholderClass = 'flex h-full w-full items-center justify-center bg-neutral-100', onVideoPlay, onVideoPause}: {media: MediaItem[]; placeholderIcon?: ComponentType<{className?: string}>; showArrows?: boolean; showDots?: boolean; mediaClass?: string; placeholderClass?: string; onVideoPlay?: (video: HTMLVideoElement) => void; onVideoPause?: () => void}) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(current => Math.min(current, Math.max(0, media.length - 1))), [media.length]);
  if (media.length === 0) return <div className={placeholderClass}><Placeholder className="size-12 text-neutral-400" /></div>;
  const item = media[index] ?? media[0]!;
  return (
    <>
      {isVideo(item) ? <PreviewVideo item={item} className={mediaClass} onPlay={onVideoPlay} onPause={onVideoPause} /> : <img src={item.url} alt={item.original_filename ?? ''} className={mediaClass} />}
      {media.length > 1 && showArrows && index > 0 && <button type="button" aria-label="Previous" className="absolute left-1.5 top-1/2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/90" onClick={() => setIndex(index - 1)}><ChevronLeft className="size-4" /></button>}
      {media.length > 1 && showArrows && index < media.length - 1 && <button type="button" aria-label="Next" className="absolute right-1.5 top-1/2 z-10 flex size-6 -translate-y-1/2 items-center justify-center rounded-full bg-white/90" onClick={() => setIndex(index + 1)}><ChevronRight className="size-4" /></button>}
      {media.length > 1 && showDots && (
        <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 gap-1">
          {media.map((entry, position) => <button key={entry.id} type="button" aria-label={`${position + 1}`} className={`size-1.5 rounded-full ${position === index ? 'bg-white' : 'bg-white/50'}`} onClick={() => setIndex(position)} />)}
        </div>
      )}
    </>
  );
}

export interface PreviewAction {
  icon: ComponentType<{className?: string; strokeWidth?: number}>;
  label?: string;
}

/** The 9:16 card of reels and stories (`PreviewVerticalCard`). */
export function PreviewVerticalCard({media, actions = [], top, footer, corner, onVideoPlay, onVideoPause, ...rest}: {media: MediaItem[]; actions?: PreviewAction[]; top?: ReactNode; footer?: ReactNode; corner?: ReactNode; onVideoPlay?: (video: HTMLVideoElement) => void; onVideoPause?: () => void} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className="relative aspect-[9/16] w-full overflow-hidden bg-black text-[13px] leading-[18px] text-white" {...rest}>
      <div className="absolute inset-0">
        <PostMediaPreview media={media} showArrows={false} showDots={false} mediaClass="h-full w-full object-contain" placeholderIcon={Play} placeholderClass="flex size-full items-center justify-center bg-gradient-to-b from-white/5 to-white/15" onVideoPlay={onVideoPlay} onVideoPause={onVideoPause} />
      </div>
      {top}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/70 via-black/25 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-3 p-3">
        <div className="min-w-0 flex-1 space-y-2 drop-shadow-sm">{footer}</div>
        <div className="flex w-12 shrink-0 flex-col items-center gap-4 drop-shadow-sm" data-testid="preview-rail">
          {actions.map((action, index) => (
            <span key={index} className="flex flex-col items-center gap-1 text-xs font-medium" data-testid="preview-rail-action">
              <action.icon className="size-7" strokeWidth={1.75} />
              {action.label && <span>{action.label}</span>}
            </span>
          ))}
          {corner}
        </div>
      </div>
    </div>
  );
}

export function PreviewStoryHeader({account, name}: {account: PreviewAccount; name: string}) {
  return (
    <div className="absolute inset-x-0 top-0 space-y-2.5 p-3 drop-shadow-sm">
      <div className="h-0.5 overflow-hidden rounded-full bg-white/35"><div className="h-full w-1/3 rounded-full bg-white" /></div>
      <div className="flex items-center gap-2 font-semibold"><PreviewAvatar account={account} className="size-8 text-xs" /><span className="truncate">{name}</span></div>
    </div>
  );
}

/**
 * The default chrome of a network that has no preview of its own yet (stage 5 skeletons): the channel's avatar and name, the text and the
 * media. A network block replaces its skeleton's body with the network's real look; its test id (`<network>-preview`) stays.
 */
export function PlainNetworkPreview({socialAccount, content, media, testId}: PreviewProps & {testId: string}) {
  return (
    <div className="flex flex-col gap-3 p-4" data-testid={testId}>
      <div className="flex items-center gap-2">
        <PreviewAvatar account={socialAccount} className="size-8" />
        <div className="min-w-0 leading-tight">
          <p className="truncate text-sm font-medium">{socialAccount.display_label}</p>
          <p className="truncate text-xs text-neutral-500">{socialAccount.handle_label}</p>
        </div>
      </div>
      {content.trim() !== '' && <p className="text-sm" data-testid={`${testId}-text`}><PreviewText text={content} /></p>}
      {media.length > 0 && (
        <div className="relative aspect-square overflow-hidden rounded-lg bg-neutral-100">
          <PostMediaPreview media={media} />
        </div>
      )}
    </div>
  );
}
