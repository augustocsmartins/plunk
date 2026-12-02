import type {SocialPlatform} from '@plunk/types';
import {AtSign, Facebook, Instagram, Music2, Pin, Send, Youtube} from 'lucide-react';

const ICONS: Record<SocialPlatform, {icon: typeof Instagram; color: string; label: string}> = {
  INSTAGRAM: {icon: Instagram, color: '#E1306C', label: 'Instagram'},
  FACEBOOK: {icon: Facebook, color: '#1877F2', label: 'Facebook'},
  THREADS: {icon: AtSign, color: '#000000', label: 'Threads'},
  TIKTOK: {icon: Music2, color: '#000000', label: 'TikTok'},
  YOUTUBE: {icon: Youtube, color: '#FF0000', label: 'YouTube'},
  PINTEREST: {icon: Pin, color: '#E60023', label: 'Pinterest'},
  TELEGRAM: {icon: Send, color: '#229ED9', label: 'Telegram'},
};

export const networkLabel = (platform: string): string => ICONS[platform as SocialPlatform]?.label ?? platform;

/** A network's mark: its icon, in the brand color when `colored`. */
export function NetworkIcon({platform, colored = false, className = 'size-4', ...rest}: {platform: string; colored?: boolean; className?: string; 'data-testid'?: string}) {
  const entry = ICONS[platform as SocialPlatform];
  if (!entry) return <span className={className} {...rest} />;
  const Icon = entry.icon;
  return <Icon className={className} style={colored ? {color: entry.color} : undefined} aria-hidden="true" {...rest} />;
}
