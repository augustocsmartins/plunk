import {useSyncExternalStore} from 'react';

import type {InstagramAudio} from './instagramSettings';

/**
 * The one Instagram audio preview playing in the composer (TryPost `useReelSoundtrack`). Playing a reel preview's video plays
 * the post's own track along with it; the track on its own leaves the video still.
 */
let playingId: string | null = null;
let player: HTMLAudioElement | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

export const stopSoundtrack = (): void => {
  player?.pause();
  player = null;
  if (playingId !== null) {
    playingId = null;
    emit();
  }
};

export function playSoundtrack(audioId: string, url: string, volume: number, onUnavailable?: () => void): void {
  stopSoundtrack();
  const audio = new Audio(url);
  audio.volume = volume / 100;
  audio.addEventListener('ended', stopSoundtrack);
  player = audio;
  playingId = audioId;
  emit();
  void Promise.resolve(audio.play()).catch((error: unknown) => {
    if (player === audio) stopSoundtrack();
    if ((error as DOMException)?.name !== 'AbortError') onUnavailable?.();
  });
}

export const setSoundtrackVolume = (volume: number): void => {
  if (player) player.volume = volume / 100;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The id of the track playing, or null. */
export const usePlayingAudioId = (): string | null => useSyncExternalStore(subscribe, () => playingId, () => null);

/** Starts the picked track with a reel preview's video: the track at its music volume (the video's own volume is `videoVolume`). */
export const startPickedTrack = (audio: InstagramAudio | null): void => {
  if (audio?.id && audio.preview_url) playSoundtrack(audio.id, audio.preview_url, audio.audio_volume ?? 100);
};
