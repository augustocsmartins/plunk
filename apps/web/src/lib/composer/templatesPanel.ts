import type {LibraryTemplateDto, PostTemplateDto} from '@plunk/types';

/** The pure rules of the composer's Templates panel (TryPost `ComposerTemplatesPanel.vue`). */

export type TemplateScope = 'discover' | 'team' | 'personal';
export const TEMPLATE_SCOPES: TemplateScope[] = ['discover', 'team', 'personal'];

export interface TemplateFacetFilters {
  types: string[];
  audiences: string[];
  formats: string[];
  goals: string[];
}

export const NO_FACET_FILTERS: TemplateFacetFilters = {types: [], audiences: [], formats: [], goals: []};

export const isLibraryTemplate = (template: LibraryTemplateDto | PostTemplateDto): template is LibraryTemplateDto => 'key' in template;
export const templateId = (template: LibraryTemplateDto | PostTemplateDto): string => (isLibraryTemplate(template) ? template.key : template.id);

/** The arrow keys of the scope tabs wrap around. */
export const nextScope = (scope: TemplateScope, step: number): TemplateScope =>
  TEMPLATE_SCOPES[(TEMPLATE_SCOPES.indexOf(scope) + step + TEMPLATE_SCOPES.length) % TEMPLATE_SCOPES.length]!;

const unique = (values: string[]): string[] => [...new Set(values)];

/** The facet values the library actually has: the filter popover offers nothing else. */
export const facetsOf = (library: LibraryTemplateDto[]): TemplateFacetFilters => ({
  types: unique(library.map(template => template.type)),
  audiences: unique(library.flatMap(template => template.audiences)),
  formats: unique(library.map(template => template.format)),
  goals: unique(library.map(template => template.goal)),
});

const matches = (selected: string[], values: string[]): boolean => selected.length === 0 || values.some(value => selected.includes(value));

/** AND across facets, OR within one (`TemplateLibrary::filter`). */
export const filterLibrary = (library: LibraryTemplateDto[], filters: TemplateFacetFilters): LibraryTemplateDto[] =>
  library.filter(template => matches(filters.types, [template.type]) && matches(filters.audiences, template.audiences) && matches(filters.formats, [template.format]) && matches(filters.goals, [template.goal]));

export const activeFacetCount = (filters: TemplateFacetFilters): number => filters.types.length + filters.audiences.length + filters.formats.length + filters.goals.length;

/** What an empty list says: no match for a search (or for the filters on Discover), else the scope has none yet. */
export const emptyReason = (scope: TemplateScope, search: string, libraryCount: number): 'results' | 'none' => (search.trim() || (scope === 'discover' && libraryCount === 0) ? 'results' : 'none');
