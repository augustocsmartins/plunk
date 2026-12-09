import {ValidationError} from '../../exceptions/index.js';

/** English texts of the RSS error keys (the TryPost `create.feeds.*` keys); the web translates them through its own catalog. */
export const RSS_MESSAGES: Record<string, string> = {
  not_a_feed: "This address doesn't look like an RSS, Atom or JSON feed.",
  unreachable: "We couldn't reach this feed. Check the address and try again.",
  blocked_url: 'This address is not allowed.',
  already_added: 'This feed is already in your list.',
  limit_reached: 'You can follow up to {max} feeds.',
  collection_invalid: 'The selected collection is invalid.',
  name_required: 'Give the collection a name.',
  name_too_long: 'The name can have up to 60 characters.',
  url_required: 'Enter the address of a feed or a site.',
  url_too_long: 'This address is too long.',
};

export const rssMessage = (key: string, params: Record<string, string | number> = {}): string =>
  (RSS_MESSAGES[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? ''));

export const rssValidation = (field: string, key: string, params: Record<string, string | number> = {}): ValidationError => {
  const message = rssMessage(key, params);
  return new ValidationError([{field, message, code: key}], message);
};
