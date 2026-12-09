/** Registers every network's collectors (the one place that names them; the jobs only ask the registry). Telegram has none. */
import {registerCollector} from '../CollectorRegistry.js';
import {
  FacebookFollowerCollector,
  FacebookMetricsCollector,
  FacebookPublicationCollector,
  InstagramFollowerCollector,
  InstagramMetricsCollector,
  InstagramPublicationCollector,
  ThreadsFollowerCollector,
  ThreadsMetricsCollector,
  ThreadsPublicationCollector,
} from './meta.js';
import {PinterestFollowerCollector, PinterestMetricsCollector, PinterestPublicationCollector} from './pinterest.js';
import {TikTokFollowerCollector, TikTokMetricsCollector, TikTokPublicationCollector} from './tiktok.js';
import {YouTubeFollowerCollector, YouTubeMetricsCollector, YouTubePublicationCollector} from './youtube.js';

let registered = false;

export function registerCollectors(): void {
  if (registered) return;
  registered = true;
  registerCollector('followers', 'instagram', a => new InstagramFollowerCollector(a));
  registerCollector('publications', 'instagram', a => new InstagramPublicationCollector(a));
  registerCollector('metrics', 'instagram', a => new InstagramMetricsCollector(a));
  registerCollector('followers', 'facebook', a => new FacebookFollowerCollector(a));
  registerCollector('publications', 'facebook', a => new FacebookPublicationCollector(a));
  registerCollector('metrics', 'facebook', a => new FacebookMetricsCollector(a));
  registerCollector('followers', 'threads', a => new ThreadsFollowerCollector(a));
  registerCollector('publications', 'threads', a => new ThreadsPublicationCollector(a));
  registerCollector('metrics', 'threads', a => new ThreadsMetricsCollector(a));
  registerCollector('followers', 'tiktok', a => new TikTokFollowerCollector(a));
  registerCollector('publications', 'tiktok', a => new TikTokPublicationCollector(a));
  registerCollector('metrics', 'tiktok', a => new TikTokMetricsCollector(a));
  registerCollector('followers', 'youtube', a => new YouTubeFollowerCollector(a));
  registerCollector('publications', 'youtube', a => new YouTubePublicationCollector(a));
  registerCollector('metrics', 'youtube', a => new YouTubeMetricsCollector(a));
  registerCollector('followers', 'pinterest', a => new PinterestFollowerCollector(a));
  registerCollector('publications', 'pinterest', a => new PinterestPublicationCollector(a));
  registerCollector('metrics', 'pinterest', a => new PinterestMetricsCollector(a));
}
