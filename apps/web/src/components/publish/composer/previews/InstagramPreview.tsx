import {Bookmark, Ellipsis, EllipsisVertical, FlaskConical, Heart, Instagram, MessageCircle, Music, Repeat2, Send} from 'lucide-react';

import {audioOf, soundtrackLabel} from '../../../../lib/composer/instagramSettings';
import {startPickedTrack, stopSoundtrack, usePlayingAudioId} from '../../../../lib/composer/reelSoundtrack';
import {threadRepliesOf} from '../../../../lib/composer/threadReplies';
import {useTranslation} from '../../../../lib/i18n';
import {plainText} from '@plunk/shared';
import {PostMediaPreview, PreviewAvatar, type PreviewProps, PreviewStoryHeader, PreviewText, PreviewVerticalCard} from './PreviewParts';

const CAPTION_LIMIT = 100;

/** The first comment as Instagram shows it under the caption: author and the text it receives. */
export function InstagramPreviewComment({author, text}: {author: string; text: string}) {
  return (
    <p className="mt-2 line-clamp-2 whitespace-pre-line break-words" data-testid="instagram-first-comment-preview">
      <span className="mr-1 font-semibold">{author}</span>
      <PreviewText text={text} links={false} />
    </p>
  );
}

/**
 * Instagram's own chrome around the post (TryPost `InstagramPreview.vue`): a feed post with its dots and caption, a Reel with the
 * rail, music line and trial badge, a Story with its header. The first comment shows under the caption. Playing a reel's video plays the
 * picked track with it, at the music volume; pausing stops the track.
 */
export function InstagramPreview({socialAccount, content, media, contentType, meta = {}}: PreviewProps) {
  const {t} = useTranslation();
  const [comment] = threadRepliesOf(meta);
  const firstComment = comment ? plainText(comment.text) : '';
  const audio = audioOf(meta);
  const audioLabel = soundtrackLabel(audio);
  const playingId = usePlayingAudioId();
  const {width = 0, height = 0} = media[0]?.meta ?? {};
  const aspectPadding = width > 0 && height > 0 ? (height / width) * 100 : 100;
  const caption = content.length > CAPTION_LIMIT ? content.slice(0, CAPTION_LIMIT).trimEnd() : content;
  const onVideoPlay = (video: HTMLVideoElement) => {
    video.volume = (audio?.video_volume ?? 100) / 100;
    if (audio?.id && playingId !== audio.id) startPickedTrack(audio);
  };
  const onVideoPause = () => {
    if (audio?.id && playingId === audio.id) stopSoundtrack();
  };

  if (contentType === 'instagram_reel') {
    return (
      <PreviewVerticalCard
        data-testid="instagram-reel-preview"
        media={media}
        onVideoPlay={onVideoPlay}
        onVideoPause={onVideoPause}
        actions={[{icon: Heart}, {icon: MessageCircle}, {icon: Repeat2}, {icon: Send}, {icon: Ellipsis}]}
        top={Boolean(meta.trial_graduation) && (
          <span className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-md bg-black/50 px-2 py-1 text-xs font-medium" data-testid="instagram-preview-trial"><FlaskConical className="size-3.5" />{t('Trial')}</span>
        )}
        footer={
          <>
            <div className="flex items-center gap-2 font-semibold" data-testid="instagram-preview-username"><PreviewAvatar account={socialAccount} className="size-8 text-xs" /><span className="truncate">{socialAccount.handle_label}</span></div>
            {content && <p className="truncate">{content}</p>}
            {audioLabel && <p className="flex items-center gap-1 truncate text-xs" data-testid="instagram-preview-audio"><Music className="size-3.5 shrink-0" /><span className="truncate">{audioLabel}</span></p>}
            {firstComment !== '' && <InstagramPreviewComment author={socialAccount.handle_label} text={firstComment} />}
          </>
        }
        corner={<PreviewAvatar account={socialAccount} square className="size-6 text-[10px] ring-2 ring-white" />}
      />
    );
  }

  if (contentType === 'instagram_story') {
    return (
      <PreviewVerticalCard
        data-testid="instagram-story-preview"
        media={media}
        top={<PreviewStoryHeader account={socialAccount} name={socialAccount.handle_label} />}
        footer={<div className="flex items-center gap-3"><span className="h-10 flex-1 rounded-full border border-white/70" /><Heart className="size-6" strokeWidth={1.75} /><Send className="size-6" strokeWidth={1.75} /></div>}
      />
    );
  }

  return (
    <article data-testid="instagram-preview" className="text-[13px] leading-[18px]">
      <div className="flex items-center gap-2.5 px-3 py-2.5 font-semibold" data-testid="instagram-preview-username">
        <PreviewAvatar account={socialAccount} square className="size-8 text-xs" />
        <span className="min-w-0 flex-1 truncate">{socialAccount.handle_label}</span>
        <EllipsisVertical className="size-[18px]" />
      </div>
      <div className="relative w-full bg-neutral-100" style={{paddingBottom: `${aspectPadding}%`}} data-testid="instagram-feed-media">
        <div className="absolute inset-0"><PostMediaPreview media={media} placeholderIcon={Instagram} showDots={false} showArrows={media.length > 1} /></div>
      </div>
      <div className="flex items-center gap-3.5 px-3 pt-3">
        <Heart className="size-[22px]" strokeWidth={1.75} /><MessageCircle className="size-[22px]" strokeWidth={1.75} /><Repeat2 className="size-[22px]" strokeWidth={1.75} /><Send className="size-[22px]" strokeWidth={1.75} />
        {media.length > 1 && (
          <span className="flex flex-1 justify-center gap-1" data-testid="instagram-preview-dots">
            {media.map((item, index) => <span key={item.id} className={`size-1.5 rounded-full ${index === 0 ? 'bg-blue-500' : 'bg-neutral-300'}`} />)}
          </span>
        )}
        <Bookmark className="ml-auto size-[22px]" strokeWidth={1.75} />
      </div>
      <div className="px-3 pb-3 pt-2">
        {content && (
          <p>
            <span className="mr-1 font-semibold">{socialAccount.handle_label}</span>
            <PreviewText text={caption} links={false} />
            {caption !== content && <>… <span className="text-neutral-500">{t('more')}</span></>}
          </p>
        )}
        {firstComment !== '' && <InstagramPreviewComment author={socialAccount.handle_label} text={firstComment} />}
      </div>
    </article>
  );
}
