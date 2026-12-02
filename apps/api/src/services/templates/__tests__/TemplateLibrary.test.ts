import {describe, expect, it} from 'vitest';

import {filterLibrary, findLibraryTemplate, libraryKeys} from '../TemplateLibrary.js';
import {LIBRARY_TEMPLATES} from '../libraryData.js';

const DISTRIBUTION = {tip: 12, case_study: 2, story: 17, how_to: 2, question: 2, opinion: 4, list: 3, behind_the_scenes: 3};
const keys = (list: Array<{key: string}>) => list.map(item => item.key);

// Ported from TryPost: tests/Feature/Create/TemplateLibraryTest.php.
describe('the template library', () => {
  it('has the decided shape', () => {
    const all = filterLibrary('en', '');
    expect(all).toHaveLength(45);
    expect(new Set(libraryKeys()).size).toBe(45);
    expect(keys(all)).toEqual(libraryKeys());
    expect(libraryKeys()[0]).toBe('quick_win');
    expect(libraryKeys()[44]).toBe('work_in_progress');
    for (const [type, count] of Object.entries(DISTRIBUTION)) expect(all.filter(item => item.type === type).length, type).toBe(count);
    for (const goal of ['engagement', 'connection', 'reflection', 'expertise', 'promotion', 'education', 'celebration']) expect(all.filter(item => item.goal === goal).length, goal).toBeGreaterThanOrEqual(2);
    expect(keys(all.filter(item => item.featured))).toEqual(['quick_win', 'before_after', 'origin_story']);
  });

  it.each(['en', 'pt-BR'] as const)('every template has copy in %s', locale => {
    for (const template of LIBRARY_TEMPLATES) {
      for (const field of ['title', 'description', 'body'] as const) expect(template.copy[locale][field].trim(), `${template.key}.${field}`).not.toBe('');
      expect(template.copy[locale].body).toContain('• ');
    }
  });

  it('english titles resolve', () => {
    expect(findLibraryTemplate('quick_win', 'en')?.title).toBe('The five-minute fix');
    expect(findLibraryTemplate('first_customer', 'en')?.title).toBe('Our first customer');
    expect(findLibraryTemplate('missing', 'en')).toBeNull();
  });

  it('filters are AND across facets and OR within a facet', () => {
    const tipsAndStories = filterLibrary('en', '', {types: ['tip', 'story']});
    expect(tipsAndStories).toHaveLength(29);
    expect(tipsAndStories.every(item => ['tip', 'story'].includes(item.type))).toBe(true);
    expect(filterLibrary('en', '', {types: ['tip'], formats: ['thread']})).toEqual([]);
    expect(keys(filterLibrary('en', '', {types: ['how_to']}))).toEqual(['step_by_step', 'framework']);
    expect(keys(filterLibrary('en', '', {audiences: ['individual'], goals: ['reflection']}))).toEqual(['question_to_ask', 'habit', 'lesson_learned', 'failure_story', 'hard_decision', 'almost_quit', 'turning_point', 'trend_take', 'lessons_list']);
  });

  it('search is case insensitive and follows the language', () => {
    expect(keys(filterLibrary('en', 'CHECKLIST'))).toContain('checklist');
    const word = findLibraryTemplate('origin_story', 'pt-BR')!.title.split(' ')[0]!;
    expect(keys(filterLibrary('pt-BR', word))).toContain('origin_story');
    expect(findLibraryTemplate('origin_story', 'pt-BR')!.title).not.toBe(findLibraryTemplate('origin_story', 'en')!.title);
  });
});
