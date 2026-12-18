import {
  camelCaseObjectKeysToSnakeCaseDeep,
  camelToSnakeCase,
  getOwn,
  noPropertyValueFound,
  parseRetryAfterMs,
  patchInPlace,
  safeGet,
  setOwn,
  snakeToCamelCase,
  withRetries,
} from './misc.js';

describe('Misc utils', () => {
  describe('own-property access', () => {
    test('reads own values without falling back to the prototype', () => {
      const inheritedGetter = vi.fn(() => 'inherited');
      const prototype = Object.defineProperty({}, 'secret', {
        get: inheritedGetter,
      });
      const ownKey = Symbol();
      const object: Record<PropertyKey, unknown> = Object.create(prototype, {
        value: { value: 0 },
        empty: { value: undefined },
        [ownKey]: { get: () => 'own' },
      });

      expect(getOwn(object, 'value')).toBe(0);
      expect(getOwn(object, 'empty')).toBeUndefined();
      expect(getOwn(object, ownKey)).toBe('own');
      expect(getOwn(object, 'missing')).toBeUndefined();
      expect(getOwn(object, 'constructor')).toBeUndefined();
      expect(getOwn(object, '__proto__')).toBeUndefined();
      expect(getOwn(object, 'secret')).toBeUndefined();
      expect(inheritedGetter).not.toHaveBeenCalled();
      expect(getOwn(null, 'value')).toBeUndefined();
      expect(getOwn(undefined, 'value')).toBeUndefined();
    });

    test('writes ordinary own properties without changing the prototype or invoking setters', () => {
      const inheritedSetter = vi.fn();
      const prototype = Object.defineProperty({}, 'secret', {
        set: inheritedSetter,
      });
      const object: Record<string, unknown> = Object.create(prototype);
      const value = { marker: true };

      for (const key of ['__proto__', 'constructor', 'secret']) {
        setOwn(object, key, value);
        expect(Object.hasOwn(object, key)).toBe(true);
        expect(getOwn(object, key)).toBe(value);
      }
      expect(Object.getPrototypeOf(object)).toBe(prototype);
      expect(inheritedSetter).not.toHaveBeenCalled();
      expect(Object.keys(object)).toEqual([
        '__proto__',
        'constructor',
        'secret',
      ]);

      setOwn(object, 'secret', false);
      expect(getOwn(object, 'secret')).toBe(false);
    });

    test.each([
      { writable: true, enumerable: false, configurable: false },
      { writable: true, enumerable: false, configurable: true },
      { writable: false, enumerable: true, configurable: true },
    ])('preserves existing data-property attributes: %j', (attributes) => {
      const object: Record<string, number> = Object.defineProperty(
        {},
        'value',
        {
          value: 1,
          ...attributes,
        },
      );

      setOwn(object, 'value', 2);

      expect(Object.getOwnPropertyDescriptor(object, 'value')).toEqual({
        value: 2,
        ...attributes,
      });
    });

    test('patches own values, including prototype-like keys, and skips undefined', () => {
      const object: Record<string, unknown> = { keep: 1, replace: 2 };
      const patch = Object.fromEntries([
        ['__proto__', { marker: true }],
        ['keep', undefined],
        ['replace', 3],
      ]);

      patchInPlace(object, patch);

      expect(Object.getPrototypeOf(object)).toBe(Object.prototype);
      expect(getOwn(object, '__proto__')).toEqual({ marker: true });
      expect(object.keep).toBe(1);
      expect(object.replace).toBe(3);
    });
  });

  describe('String inflection', () => {
    const mapping = {
      id: 'id',
      version: 'version',
      name: 'name',
      status_if_unexpired: 'statusIfUnexpired',
      tags: 'tags',
      max_daily_actions: 'maxDailyActions',
      org_id: 'orgId',
      creator_id: 'creatorId',
      expiration_time: 'expirationTime',
      condition_set: 'conditionSet',
      action_ids: 'actionIds',
      content_type_ids: 'contentTypeIds',
    } as const;

    describe('camelToSnakeCase', () => {
      test('should work for simple fields', () => {
        Object.values(mapping).forEach((v) => {
          expect(mapping[camelToSnakeCase(v)]).toEqual(v);
        });
      });
    });

    describe('snakeToCamelCase', () => {
      test('should work for simple fields', async () => {
        Object.keys(mapping).forEach((k) => {
          expect(snakeToCamelCase(k)).toEqual(
            mapping[k as keyof typeof mapping],
          );
        });
      });
    });

    describe('camelCaseObjectKeysToSnakeCaseDeep', () => {
      test('should work for simple objects', () => {
        const obj = {
          fooBar: 'value',
          nestedObj: {
            bazQux: 'value',
          },
        };

        const result = camelCaseObjectKeysToSnakeCaseDeep(obj);

        expect(result).toEqual({
          foo_bar: 'value',
          nested_obj: {
            baz_qux: 'value',
          },
        });
      });

      test('should work for arrays', () => {
        const arr = [
          { fooBar: 'value' },
          { bazQux: { valueHello: 'value' } },
        ] as const;

        const result = camelCaseObjectKeysToSnakeCaseDeep(arr);

        expect(result).toEqual([
          { foo_bar: 'value' },
          { baz_qux: { value_hello: 'value' } },
        ]);
      });
    });
  });

  describe('safeGet', () => {
    test('does not traverse inherited properties at any depth', () => {
      const inheritedGetter = vi.fn(() => ({ value: 'inherited' }));
      const prototype = Object.defineProperty({}, 'secret', {
        get: inheritedGetter,
      });
      const dictionary = Object.create(prototype);

      for (const key of ['constructor', '__proto__', 'secret']) {
        expect(safeGet(dictionary, [key])).toBe(noPropertyValueFound);
        expect(safeGet({ nested: dictionary }, ['nested', key])).toBe(
          noPropertyValueFound,
        );
        expect(safeGet({ nested: dictionary }, ['nested', key, 'value'])).toBe(
          noPropertyValueFound,
        );
      }
      expect(inheritedGetter).not.toHaveBeenCalled();

      const own = Object.fromEntries([['__proto__', { value: 42 }]]);
      expect(safeGet(own, ['__proto__', 'value'])).toBe(42);
    });

    test('should short-circuit only on null/undefined/other primitives', () => {
      const c = { d: undefined, e: null };
      const a = { b: false, c };
      const dummy = { a, x: 'string' };

      expect(safeGet(dummy, ['a'])).toBe(a);
      expect(safeGet(dummy, ['a', 'b'])).toBe(false);
      expect(safeGet(dummy, ['x'])).toBe('string');

      expect(safeGet(dummy, ['a', 'y'])).toBe(noPropertyValueFound);
      expect(safeGet(dummy, ['a', 'b', 'x'])).toBe(noPropertyValueFound);
      expect(safeGet(false, ['a', 'x', 'd'])).toBe(noPropertyValueFound);

      expect(safeGet(dummy, ['a', 'c'])).toBe(c);
      expect(safeGet(dummy, ['a', 'c', 'd'])).toBeUndefined();
      expect(safeGet(dummy, ['a', 'c', 'e'])).toBeNull();
      expect(safeGet(dummy, ['a', 'c', 'f'])).toBe(noPropertyValueFound);
      expect(safeGet(false, ['a', 'c', 'd', 'e'])).toBe(noPropertyValueFound);

      expect(safeGet(false, ['a', 'c', 'f'])).toBe(noPropertyValueFound);
    });
  });

  describe('withRetries', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    async function callTimes(
      policy: Partial<Parameters<typeof withRetries>[0]>,
      results: Array<'fail' | 'ok'>,
    ) {
      let times: readonly number[] = [];
      const fn = vi.fn(async () => {
        times = [...times, Date.now()];
        if (results[times.length - 1] === 'fail') {
          throw new Error(`attempt ${times.length} failed`);
        }
        return 'done';
      });
      const outcome = withRetries(
        {
          maxRetries: results.length - 1,
          initialTimeMsBetweenRetries: 1_000,
          maxTimeMsBetweenRetries: 16_000,
          jitter: false,
          ...policy,
        },
        fn,
      )().then(
        (value): { value?: string; error?: unknown } => ({ value }),
        (error: unknown): { value?: string; error?: unknown } => ({ error }),
      );
      // Longer than any schedule below. Not runAllTimersAsync: timers from
      // other files (e.g. a cache's cleanup job) can reschedule forever.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      const gaps = times.slice(1).map((time, i) => time - times[i]);
      return { ...(await outcome), gaps, attempts: times.length };
    }

    test('waits what waitTimeMsForError returns, given the error and the computed wait', async () => {
      const waitTimeMsForError = vi.fn(
        (error: unknown, defaultWaitTimeMs: number) =>
          String(error).includes('attempt 1') ? 7_000 : defaultWaitTimeMs,
      );

      const { value, gaps } = await callTimes({ waitTimeMsForError }, [
        'fail',
        'fail',
        'ok',
      ]);

      expect(value).toBe('done');
      expect(gaps).toEqual([7_000, 2_000]);
      expect(waitTimeMsForError).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ message: 'attempt 1 failed' }),
        1_000,
      );
    });

    test('throws the last error instead of starting a retry after latestRetryStartMs', async () => {
      const { error, attempts, gaps } = await callTimes(
        { latestRetryStartMs: 3_500 },
        ['fail', 'fail', 'fail', 'ok'],
      );

      // Retries would start at 1 s, 3 s and 7 s; the third is past 3.5 s.
      expect(gaps).toEqual([1_000, 2_000]);
      expect(attempts).toBe(3);
      expect(error).toEqual(
        expect.objectContaining({ message: 'attempt 3 failed' }),
      );
    });

    test('allows a retry that starts exactly at latestRetryStartMs', async () => {
      const { value, attempts } = await callTimes(
        { latestRetryStartMs: 3_000 },
        ['fail', 'fail', 'ok'],
      );

      expect(value).toBe('done');
      expect(attempts).toBe(3);
    });
  });

  describe('parseRetryAfterMs', () => {
    const now = new Date('2026-12-18T10:00:00.000Z');

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads whole seconds, ignoring surrounding whitespace', () => {
      expect(parseRetryAfterMs('0')).toBe(0);
      expect(parseRetryAfterMs('120')).toBe(120_000);
      expect(parseRetryAfterMs(' 5 ')).toBe(5_000);
    });

    it('reads an HTTP date as the time until it, and a past date as 0', () => {
      expect(parseRetryAfterMs('Fri, 18 Dec 2026 10:00:30 GMT')).toBe(30_000);
      expect(parseRetryAfterMs('Fri, 18 Dec 2026 09:00:00 GMT')).toBe(0);
    });

    it.each(['1.5', '0x10', '1e3', '-3', '', 'soon'])(
      'treats %j as no delay',
      (value) => {
        expect(parseRetryAfterMs(value)).toBe(0);
      },
    );

    it('treats a missing header as no delay', () => {
      expect(parseRetryAfterMs(null)).toBe(0);
    });
  });
});
