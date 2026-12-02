import {Camera, Clapperboard, HardDrive, Images, Palette} from 'lucide-react';

import type {MediaSourceKey} from '../../../../lib/mediaSources/types';

const ICONS: Record<MediaSourceKey, {icon: typeof Camera; color: string}> = {
  canva: {icon: Palette, color: '#7D2AE8'},
  giphy: {icon: Clapperboard, color: '#9933FF'},
  google_drive: {icon: HardDrive, color: '#1FA463'},
  google_photos: {icon: Images, color: '#EA4335'},
  unsplash: {icon: Camera, color: '#111111'},
};

/** A source's mark in the menu. Plunk does not bundle the providers' logos: each source gets an icon in its brand color. */
export function SourceIcon({source, className = 'size-4'}: {source: MediaSourceKey; className?: string}) {
  const {icon: Icon, color} = ICONS[source];
  return <Icon className={className} style={{color}} aria-hidden="true" data-testid={`media-source-${source}-logo`} />;
}
