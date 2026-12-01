import type {LibraryTemplateDto} from '@plunk/types';

import {LIBRARY_TEMPLATES} from './libraryData.js';

/** The facets and the copy of one built-in template (TryPost `App\Support\TemplateLibrary` + the `template_library.php` lang files). */
export interface LibraryTemplateFacets {
  key: string;
  emoji: string;
  type: string;
  audiences: string[];
  format: string;
  goal: string;
  featured: boolean;
  copy: Record<'en' | 'pt-BR', {title: string; description: string; body: string}>;
}

/** Only the two languages the dashboard ships have copy; anything else reads English (TryPost falls back to its `en` lines). */
export const copyLocale = (locale: string): 'en' | 'pt-BR' => (locale.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en');

const resolve = (template: LibraryTemplateFacets, locale: string): LibraryTemplateDto => {
  const {copy, ...facets} = template;
  return {...facets, ...copy[copyLocale(locale)]};
};

export const libraryKeys = (): string[] => LIBRARY_TEMPLATES.map(template => template.key);

export const findLibraryTemplate = (key: string, locale: string): LibraryTemplateDto | null => {
  const found = LIBRARY_TEMPLATES.find(template => template.key === key);
  return found ? resolve(found, locale) : null;
};

/** `TemplateLibrary::filter(['search' => …])`: a case-insensitive match on the title or the description of the reader's language. */
export function filterLibrary(locale: string, search: string, facets: LibraryFacetFilter = {}): LibraryTemplateDto[] {
  const term = search.trim().toLowerCase();
  const any = (selected: string[] | undefined, values: string[]): boolean => !selected || selected.length === 0 || values.some(value => selected.includes(value));
  return LIBRARY_TEMPLATES.map(template => resolve(template, locale)).filter(
    template =>
      any(facets.types, [template.type]) &&
      any(facets.audiences, template.audiences) &&
      any(facets.formats, [template.format]) &&
      any(facets.goals, [template.goal]) &&
      (term === '' || template.title.toLowerCase().includes(term) || template.description.toLowerCase().includes(term)),
  );
}

/** The facet filters of the library: AND across the four, OR within one (`TemplateLibrary::filter`). */
export interface LibraryFacetFilter {
  types?: string[];
  audiences?: string[];
  formats?: string[];
  goals?: string[];
}
