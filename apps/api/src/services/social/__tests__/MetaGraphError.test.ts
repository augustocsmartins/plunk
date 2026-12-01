import {describe, expect, it} from 'vitest';

import {isTransientGraphError, isTransientGraphFailure} from '../MetaGraphError.js';

describe('Meta Graph failure classification', () => {
  it.each([1, 2, 4, 17, 32, 80001, 80002])('treats Graph code %s as transient', code => {
    expect(isTransientGraphError({error: {code}})).toBe(true);
  });

  it.each([190, 100])('treats Graph code %s as a confirmed rejection', code => {
    expect(isTransientGraphError({error: {code}})).toBe(false);
  });

  it('distinguishes an unparseable response from a parsed response without an error', () => {
    expect(isTransientGraphError(null)).toBe(true);
    expect(isTransientGraphError([])).toBe(false);
    expect(isTransientGraphError({data: {id: '123'}})).toBe(false);
  });

  it.each([429, 500, 503])('treats HTTP %s as transient regardless of the body', status => {
    expect(isTransientGraphFailure(status, {error: {code: 190}})).toBe(true);
  });

  it('treats a confirmed 4xx rejection as permanent', () => {
    expect(isTransientGraphFailure(400, {error: {code: 190}})).toBe(false);
  });
});
