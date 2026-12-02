import type {LibraryTemplateDto} from '@plunk/types';
import {describe, expect, it} from 'vitest';

import {activeFacetCount, emptyReason, facetsOf, filterLibrary, nextScope, NO_FACET_FILTERS, templateId} from '../templatesPanel';

const tpl = (key: string, overrides: Partial<LibraryTemplateDto> = {}): LibraryTemplateDto => ({key, emoji: '💡', type: 'tip', audiences: ['business'], format: 'single', goal: 'education', featured: false, title: key, description: '', body: key, ...overrides});

describe('templates panel rules', () => {
  it('the scope tabs wrap around in both directions', () => {
    expect(nextScope('discover', -1)).toBe('personal');
    expect(nextScope('personal', 1)).toBe('discover');
    expect(nextScope('team', 1)).toBe('personal');
  });

  it('the filter offers only the facet values the library has, without repeats', () => {
    const library = [tpl('a'), tpl('b', {type: 'story', audiences: ['business', 'individual']})];
    expect(facetsOf(library)).toEqual({types: ['tip', 'story'], audiences: ['business', 'individual'], formats: ['single'], goals: ['education']});
  });

  it('filters are AND across facets and OR within a facet', () => {
    const library = [tpl('a'), tpl('b', {type: 'story', goal: 'connection'}), tpl('c', {type: 'opinion', goal: 'connection', audiences: ['individual']})];
    expect(filterLibrary(library, NO_FACET_FILTERS)).toHaveLength(3);
    expect(filterLibrary(library, {...NO_FACET_FILTERS, types: ['tip', 'story']}).map(item => item.key)).toEqual(['a', 'b']);
    expect(filterLibrary(library, {...NO_FACET_FILTERS, types: ['tip', 'story'], goals: ['connection']}).map(item => item.key)).toEqual(['b']);
    expect(filterLibrary(library, {...NO_FACET_FILTERS, audiences: ['individual']}).map(item => item.key)).toEqual(['c']);
    expect(activeFacetCount({types: ['tip'], audiences: ['x', 'y'], formats: [], goals: ['z']})).toBe(4);
  });

  it('a library template is identified by its key and a custom one by its id', () => {
    expect(templateId(tpl('quick_win'))).toBe('quick_win');
    expect(templateId({id: 'u1', emoji: null, title: '', description: null, body: '', visibility: 'team', author: null, canEdit: true, canChangeVisibility: true, createdAt: null})).toBe('u1');
  });

  it('an empty list blames the search, or the filters on Discover, else says the scope has none yet', () => {
    expect(emptyReason('team', 'abc', 0)).toBe('results');
    expect(emptyReason('discover', '', 0)).toBe('results');
    expect(emptyReason('team', '  ', 0)).toBe('none');
    expect(emptyReason('discover', '', 3)).toBe('none');
  });
});
