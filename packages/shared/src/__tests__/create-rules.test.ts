import {describe, expect, it} from 'vitest';

import {ideaFilterValues, TEMPLATE_BODY_MAX, validateDuplicateTarget, validateIdeaInput, validateTemplateInput} from '../index.js';

// The rules of the Create area that need no request: the template rules (TryPost `StorePostTemplateRequest`, `UpdatePostTemplateRequest`, `DuplicateTemplateRequest`)
// and the idea filters (`IdeaRequestRules::filterValues`). The idea field rules are exercised through the ideas API and the parity tests.
describe('post template rules', () => {
  const valid = {emoji: '🚀', title: ' Launch day ', description: '', body: ' • Hook ', visibility: 'team'};

  it('a create trims strings and turns a blank optional one into null', () => {
    expect(validateTemplateInput(valid, false)).toEqual({ok: true, errors: [], value: {emoji: '🚀', title: 'Launch day', description: null, body: '• Hook', visibility: 'team'}});
  });

  it('a create needs a title, a body and a known visibility', () => {
    expect(validateTemplateInput({}, false).errors.map(error => [error.field, error.code])).toEqual([['title', 'validation.required'], ['body', 'validation.required'], ['visibility', 'validation.required']]);
    expect(validateTemplateInput({...valid, visibility: 'public'}, false).errors).toEqual([{field: 'visibility', code: 'validation.in'}]);
    expect(validateTemplateInput({...valid, body: 'a'.repeat(TEMPLATE_BODY_MAX + 1)}, false).errors[0]).toMatchObject({field: 'body', code: 'validation.max.string'});
  });

  it('an update checks only what is sent, and refuses blanking a required field', () => {
    expect(validateTemplateInput({title: 'New'}, true)).toMatchObject({ok: true, value: {title: 'New'}});
    expect(validateTemplateInput({title: ''}, true).errors).toEqual([{field: 'title', code: 'validation.required'}]);
    expect(validateTemplateInput({emoji: 'a'.repeat(17)}, true).errors[0]).toMatchObject({field: 'emoji', params: {max: 16}});
  });

  it('a duplicate needs where the copy goes', () => {
    expect(validateDuplicateTarget({visibility: 'personal'}).ok).toBe(true);
    expect(validateDuplicateTarget({}).errors).toEqual([{field: 'visibility', code: 'validation.required'}]);
  });
});

describe('idea rules', () => {
  it('the filters drop garbage ids and read the flags like PHP', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(ideaFilterValues({stages: [id, 'nope', id], labels: id, untagged: '1', unassigned: 'false'})).toEqual({stages: [id], labels: [id], untagged: true, unassigned: false});
  });

  it('an update keeps the stored fields it does not send, so it cannot leave the idea empty', () => {
    expect(validateIdeaInput({body: null}, {title: 'Kept', body: 'x', mediaCount: 0}).ok).toBe(true);
    expect(validateIdeaInput({body: null}, {title: null, body: 'x', mediaCount: 0}).ok).toBe(false);
    expect(validateIdeaInput({media_ids: []}, {title: null, body: null, mediaCount: 2}).ok).toBe(false);
  });
});
