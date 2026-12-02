import {blank, isString} from '../post-helpers.js';

import {isHttpUrl, isNull} from './shared.js';
import type {NetworkRules, PostMeta, RuleViolation} from './types.js';

export const PINTEREST_TITLE_MAX = 100;
export const PINTEREST_LINK_MAX = 2048;

/** Pinterest's settings: the board (required to publish), the pin title and its destination link. */
export const pinterestRules: NetworkRules = {
  knownKeys: ['board_id', 'title', 'link'],
  validate(meta: PostMeta): RuleViolation[] {
    const errors: RuleViolation[] = [];
    if (!isNull(meta.board_id) && !isString(meta.board_id)) errors.push({field: 'board_id', code: 'validation.string'});
    if (!isNull(meta.title)) {
      if (!isString(meta.title)) errors.push({field: 'title', code: 'validation.string'});
      else if (Array.from(meta.title).length > PINTEREST_TITLE_MAX) errors.push({field: 'title', code: 'posts.form.pinterest.title_max'});
    }
    if (!isNull(meta.link)) {
      if (!isHttpUrl(meta.link, Number.MAX_SAFE_INTEGER)) errors.push({field: 'link', code: 'posts.form.pinterest.link_invalid'});
      else if ((meta.link as string).length > PINTEREST_LINK_MAX) errors.push({field: 'link', code: 'posts.form.pinterest.link_max'});
    }
    return errors;
  },
  required(meta: PostMeta): RuleViolation | null {
    return blank(meta.board_id) ? {field: 'board_id', code: 'posts.form.pinterest.board_required'} : null;
  },
};
