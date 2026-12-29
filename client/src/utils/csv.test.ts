import { describe, expect, it } from 'vitest';

import { parseCsvValues } from './csv';

describe('parseCsvValues', () => {
  it('returns values across rows, skipping empty ones', () => {
    expect(parseCsvValues('a,b\r\nc,,\n\nd\n')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps commas and line breaks inside quoted values', () => {
    expect(parseCsvValues('"a,b","c\nd",e')).toEqual(['a,b', 'c\nd', 'e']);
  });

  it('unescapes doubled quotes and trims whitespace', () => {
    expect(parseCsvValues(' "say ""hi""" , " x "')).toEqual(['say "hi"', 'x']);
  });
});
