import {InstagramSettings} from './InstagramSettings';
import {PinterestSettings} from './PinterestSettings';
import {registerNetworkSettings} from './registry';
import {ThreadsSettings} from './ThreadsSettings';
import {TikTokSettings} from './TikTokSettings';
import {YouTubeSettings} from './YouTubeSettings';

/**
 * The networks that have option panels, one line each; a stage 5 block fills in its own file and never touches this list. Facebook and
 * Telegram have no panel in TryPost (`ComposerNetworkSettings.vue` only branches on the five below), so they have no row.
 */
registerNetworkSettings('INSTAGRAM', InstagramSettings);
registerNetworkSettings('THREADS', ThreadsSettings);
registerNetworkSettings('TIKTOK', TikTokSettings);
registerNetworkSettings('YOUTUBE', YouTubeSettings);
registerNetworkSettings('PINTEREST', PinterestSettings);
