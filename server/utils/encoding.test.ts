import * as fc from 'fast-check';

import { regexEscape, runEncode, sanitizeForJsonb } from './encoding.js';

describe('Encoding Utilities', () => {
  describe('runEncode', () => {
    test('empty string', () => {
      expect(runEncode('')).toMatchObject([]);
    });
    test('single character', () => {
      expect(runEncode('a')).toMatchObject([['a', 1]]);
    });
    test('duplicate multiple characters', () => {
      expect(runEncode('aaaabbaaabbbb')).toMatchObject([
        ['a', 4],
        ['b', 2],
        ['a', 3],
        ['b', 4],
      ]);
    });
  });

  describe('regexEscape', () => {
    test('should always produce a valid regex that matches the literal characters of the input', () => {
      fc.assert(
        fc.property(fc.string({ size: '+2' }), (str) => {
          // eslint-disable-next-line security/detect-non-literal-regexp
          const regex = new RegExp(`^${regexEscape(str)}$`);
          return regex.test(str);
        }),
      );
    });
  });

  describe('sanitizeForJsonb', () => {
    test('replaces lone surrogates and NUL, keeps surrogate pairs', () => {
      expect(sanitizeForJsonb('a\ud83d b\ude00 c\u0000 😀')).toBe(
        'a\uFFFD b\uFFFD c\uFFFD 😀',
      );
    });

    test('walks nested objects and arrays, including keys', () => {
      const date = new Date(0);
      expect(
        sanitizeForJsonb({
          'k\ud800': ['x\u0000', { y: 1, z: null, d: date }],
        }),
      ).toEqual({ 'k\uFFFD': ['x\uFFFD', { y: 1, z: null, d: date }] });
    });

    // encodeURIComponent throws URIError on a lone surrogate (String#isWellFormed
    // isn't in this project's TS lib).
    const isWellFormed = (it: string) => {
      try {
        encodeURIComponent(it);
        return true;
      } catch {
        return false;
      }
    };

    test('output is always well-formed and NUL-free', () => {
      fc.assert(
        fc.property(fc.string({ unit: 'binary' }), (it) => {
          const out = sanitizeForJsonb(it);
          expect(isWellFormed(out)).toBe(true);
          expect(out.includes('\u0000')).toBe(false);
          if (isWellFormed(it) && !it.includes('\u0000')) {
            expect(out).toBe(it);
          }
        }),
      );
    });
  });
});
