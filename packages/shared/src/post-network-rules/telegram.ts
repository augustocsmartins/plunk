import {NO_RULES, type NetworkRules} from './types.js';

/** Telegram has no settings: the chat is the channel's own. */
export const telegramRules: NetworkRules = NO_RULES;
