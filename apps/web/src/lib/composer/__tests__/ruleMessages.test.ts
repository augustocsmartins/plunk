import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import ptBR from '../../i18n/locales/pt-BR.json';
import {POST_RULE_MESSAGES} from '../postMessages';

const SHARED = join(__dirname, '../../../../../../packages/shared/src');
const files = [
  'post-network-rules.ts', 'post-poll-rules.ts', 'post-composition.ts',
  ...readdirSync(join(SHARED, 'post-network-rules')).filter(name => name.endsWith('.ts')).map(name => join('post-network-rules', name)),
];
const codesOf = (file: string): string[] => [...readFileSync(join(SHARED, file), 'utf8').matchAll(/'((?:posts|validation)\.[a-z_.]+)'/g)].map(match => match[1]!);
const CODES = [...new Set(files.flatMap(codesOf))].sort();

// Stage 5, task A5: one owner for the rule messages of every network (TryPost `lang/{en,pt-BR}/posts.php` and `validation.php`).
describe('rule messages of the shared network rules', () => {
  it('finds the codes the rules emit', () => {
    expect(CODES).toEqual(expect.arrayContaining(['posts.form.tiktok.privacy_required', 'posts.form.pinterest.board_required', 'posts.form.youtube.title_invalid', 'posts.form.threads.topic_invalid', 'posts.form.poll.options_distinct', 'posts.form.thread.ghost_post', 'validation.boolean']));
  });

  it('has an English text for every code', () => {
    expect(CODES.filter(code => POST_RULE_MESSAGES[code] === undefined)).toEqual([]);
  });

  it('has a Portuguese translation for every English text', () => {
    const missing = CODES.map(code => POST_RULE_MESSAGES[code]!).filter(text => (ptBR as Record<string, string>)[text] === undefined);
    expect(missing).toEqual([]);
  });

  it('keeps the placeholders of each text in its translation', () => {
    for (const code of CODES) {
      const english = POST_RULE_MESSAGES[code]!;
      const params = [...english.matchAll(/\{(\w+)\}/g)].map(match => match[0]).sort();
      const portuguese = (ptBR as Record<string, string>)[english]!;
      expect([...portuguese.matchAll(/\{(\w+)\}/g)].map(match => match[0]).sort(), code).toEqual(params);
    }
  });
});
