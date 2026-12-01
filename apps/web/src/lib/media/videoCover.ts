import {canvasToFile} from './canvasFile';

/**
 * Video cover and metadata in the browser (port of TryPost `lib/videoFrame.ts` and `lib/videoDuration.ts`): the frame
 * the user picks is drawn on a canvas and sent as a JPEG, and the duration and size of a file are read from its header
 * and reported to the API when the upload is registered (the server never probes a file).
 */

export interface CoverMeta {
  cover_offset_ms?: number | null;
  cover?: unknown;
  cover_source?: 'frame' | 'image' | null;
  width?: number;
  height?: number;
}

/** The video URL seeked to its chosen cover frame, so a `<video preload="metadata">` paints it as a poster. */
export const videoFrameUrl = (item: {url: string; meta?: Pick<CoverMeta, 'cover_offset_ms'>}): string => `${item.url}#t=${Math.max(0.1, (item.meta?.cover_offset_ms ?? 0) / 1000)}`;

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0);

/** Whether the user picked a cover for the video: an image, or a frame of it. */
export const hasPickedCover = (item: {meta?: CoverMeta}): boolean => filled(item.meta?.cover) || filled(item.meta?.cover_offset_ms);

/**
 * The media as a network shows it: a network that takes no cover image (TikTok, a Pinterest pin, an Instagram feed
 * video) never shows the one uploaded for another, as the server drops it when the post is saved.
 */
export const withCoversFor = <T extends {meta?: CoverMeta & Record<string, unknown>}>(media: T[], takesCoverImage: boolean): T[] => {
  if (takesCoverImage) return media;
  return media.map(item => {
    if (!filled(item.meta?.cover)) return item;
    const {cover: _cover, cover_source: _source, ...meta} = item.meta!;
    return {...item, meta};
  });
};

/** A cover offset in milliseconds as `m:ss.s`. */
export const formatCoverOffset = (milliseconds: number): string => {
  const tenths = Math.round(milliseconds / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${minutes}:${seconds}`;
};

/** A frame position clamped to the video (milliseconds, whole). */
export const clampCoverOffset = (milliseconds: number, durationSeconds: number): number => Math.max(0, Math.min(Math.round(milliseconds), Math.floor(durationSeconds * 1000)));

/** Stops a detached video from downloading or holding its buffer once it is no longer needed. */
export const releaseVideo = (video: HTMLVideoElement): void => {
  video.removeAttribute('src');
  video.load();
};

/** The longest side of a captured frame, like the media editor's output cap. */
export const CAPTURE_MAX_SIDE = 3840;

/** Instagram takes a Reel cover only as a JPEG of up to 8 MB (`InstagramPublisher::COVER_MAX_BYTES`). */
export const COVER_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The video's frame at `milliseconds` as a JPEG file, at the video's own ratio. The video is read with CORS, so its
 * host must allow this origin: otherwise the canvas cannot be exported and the promise rejects.
 */
export const captureVideoFrame = (url: string, milliseconds: number): Promise<File> =>
  new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    video.addEventListener('error', () => {
      releaseVideo(video);
      reject(new Error('The video could not be loaded.'));
    });
    video.addEventListener('loadedmetadata', () => {
      video.currentTime = Math.min(milliseconds / 1000, video.duration);
    });
    video.addEventListener(
      'seeked',
      () => {
        const scale = Math.min(1, CAPTURE_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          reject(new Error('Canvas is unavailable'));
          return;
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        releaseVideo(video);
        canvasToFile(canvas, 'cover.jpg', 'image/jpeg', 0.92).then(resolve, reject);
      },
      {once: true},
    );

    video.src = url;
  });

const PROBE_TIMEOUT_MS = 5000;

export interface VideoProbe {
  duration: number | null;
  width: number | null;
  height: number | null;
}

/** Duration (seconds) and size of a video from the file's metadata; nulls when undecodable or timed out. */
export const probeVideo = (file: Blob): Promise<VideoProbe> =>
  new Promise(resolve => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const finish = (probe: VideoProbe): void => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(probe);
    };
    const timer = setTimeout(() => finish({duration: null, width: null, height: null}), PROBE_TIMEOUT_MS);

    video.preload = 'metadata';
    video.onloadedmetadata = () =>
      finish({
        duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
        width: video.videoWidth > 0 ? video.videoWidth : null,
        height: video.videoHeight > 0 ? video.videoHeight : null,
      });
    video.onerror = () => finish({duration: null, width: null, height: null});
    video.src = url;
  });

/** Video duration in seconds from the file's metadata; null when undecodable or timed out. */
export const probeVideoDuration = async (file: Blob): Promise<number | null> => (await probeVideo(file)).duration;

/** Pixel size of an image file, or null when the browser cannot decode it. */
export const probeImageSize = (file: Blob): Promise<{width: number; height: number} | null> =>
  new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image.naturalWidth > 0 && image.naturalHeight > 0 ? {width: image.naturalWidth, height: image.naturalHeight} : null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });

const DIMENSION_FLOOR = 100;

/**
 * A cover image as the JPEG Instagram takes: re-encoded at full quality and, while it is over `maxBytes`, 10% smaller
 * in each side per step (TryPost's `MediaOptimizer` shrinks dimensions, not quality), never below 100 px. Rejects when
 * it still does not fit at that floor.
 */
export async function encodeCoverJpeg(
  source: {width: number; height: number; draw: (canvas: HTMLCanvasElement, width: number, height: number) => void},
  maxBytes: number = COVER_MAX_BYTES,
  createCanvas: (width: number, height: number) => HTMLCanvasElement = (width, height) => Object.assign(document.createElement('canvas'), {width, height}),
  name = 'cover.jpg',
): Promise<File> {
  let width = source.width;
  let height = source.height;
  for (;;) {
    const canvas = createCanvas(width, height);
    source.draw(canvas, width, height);
    const file = await canvasToFile(canvas, name, 'image/jpeg', 1);
    if (file.size <= maxBytes) return file;
    const nextWidth = Math.floor(width * 0.9);
    const nextHeight = Math.floor(height * 0.9);
    if (nextWidth < DIMENSION_FLOOR || nextHeight < DIMENSION_FLOOR) throw new Error('Converted image is too large');
    width = nextWidth;
    height = nextHeight;
  }
}
