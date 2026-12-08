import fc from 'fast-check';
import { vi } from 'vitest';

import type { RuleEvaluationContext } from '../rule_engine/RuleEvaluator.js';
import { type ItemSubmission } from '../services/itemProcessingService/index.js';
import {
  ConditionCompletionOutcome,
  CoopInput,
  type LeafCondition,
} from '../services/moderationConfigService/index.js';
import { SignalType } from '../services/signalsService/index.js';
import {
  LeafConditionArbitrary,
  makeConditionInputReferencingContentArbitrary,
} from '../test/arbitraries/Condition.js';
import { jsonStringify } from '../utils/encoding.js';
import { runLeafCondition } from './leafCondition.js';

describe('LeafCondition handling', () => {
  test('does not add a context key when no context is loaded', async () => {
    const runSignal = vi.fn(async (input: Record<string, unknown>) => {
      expect(input).not.toHaveProperty('context');
      return {
        score: true,
        outputType: { scalarType: 'BOOLEAN' },
      };
    });
    const result = await runLeafCondition(
      {
        input: { type: 'USER_ID' },
        signal: {
          id: jsonStringify({ type: SignalType.CUSTOM }),
          subcategory: undefined,
        },
        comparator: 'EQUALS',
        threshold: true,
      } as unknown as LeafCondition,
      {
        input: {
          itemId: 'user-1',
          itemType: { id: 'user', kind: 'USER', name: 'User' },
        },
        org: { id: 'org-1' },
        getSignalContext: vi.fn(async () => undefined),
        runSignal,
      } as unknown as RuleEvaluationContext,
    );

    expect(result.outcome).toBe(ConditionCompletionOutcome.PASSED);
  });

  test('does not load context when there are no values to score', async () => {
    const getSignalContext = vi.fn(async () => undefined);
    await runLeafCondition(
      {
        input: { type: 'CONTENT_FIELD', name: 'tags', contentTypeId: 'type' },
        signal: {
          id: jsonStringify({ type: SignalType.CUSTOM }),
          subcategory: undefined,
        },
        comparator: 'EQUALS',
        threshold: true,
      } as unknown as LeafCondition,
      {
        input: {
          itemId: 'item-1',
          submissionId: 'submission-1',
          data: { tags: [] },
          itemType: {
            id: 'type',
            kind: 'CONTENT',
            name: 'Post',
            schema: [
              {
                name: 'tags',
                type: 'ARRAY',
                required: false,
                container: {
                  containerType: 'ARRAY',
                  keyScalarType: null,
                  valueScalarType: 'STRING',
                },
              },
            ],
            schemaFieldRoles: {},
          },
        },
        org: { id: 'org-1' },
        getSignalContext,
        runSignal: vi.fn(),
      } as unknown as RuleEvaluationContext,
    );

    expect(getSignalContext).not.toHaveBeenCalled();
  });

  test('passes declared signal context to runSignal', async () => {
    const context = { truncated: false, item: { itemId: 'user-1' } };
    const runSignal = vi.fn(async (input: Record<string, unknown>) => {
      expect(input.context).toBe(context);
      return {
        score: true,
        outputType: { scalarType: 'BOOLEAN' },
      };
    });
    await runLeafCondition(
      {
        input: { type: 'USER_ID' },
        signal: {
          id: jsonStringify({ type: SignalType.CUSTOM }),
          subcategory: undefined,
        },
        comparator: 'EQUALS',
        threshold: true,
      } as unknown as LeafCondition,
      {
        input: {
          itemId: 'user-1',
          itemType: { id: 'user', kind: 'USER', name: 'User' },
        },
        org: { id: 'org-1' },
        getSignalContext: vi.fn(async () => context),
        runSignal,
      } as unknown as RuleEvaluationContext,
    );

    expect(runSignal).toHaveBeenCalledTimes(1);
  });

  const twoFieldPost = {
    itemId: 'item-1',
    submissionId: 'submission-1',
    data: { text: 'hello', title: 'greeting' },
    itemType: {
      id: 'type',
      kind: 'CONTENT',
      name: 'Post',
      schema: [
        { name: 'text', type: 'STRING', required: true, container: null },
        { name: 'title', type: 'STRING', required: true, container: null },
      ],
      schemaFieldRoles: {},
    },
  };

  test.each([
    {
      input: { type: 'CONTENT_FIELD', name: 'text', contentTypeId: 'type' },
      value: { type: 'STRING', value: 'hello' },
      expected: { type: 'CONTENT_FIELD', name: 'text', itemTypeId: 'type' },
    },
    {
      input: { type: 'CONTENT_COOP_INPUT', name: CoopInput.ALL_TEXT },
      value: { type: 'STRING', value: 'hello greeting' },
      expected: { type: 'CONTENT_COOP_INPUT', name: CoopInput.ALL_TEXT },
    },
    {
      input: { type: 'FULL_ITEM', contentTypeIds: ['type'] },
      value: expect.objectContaining({ data: twoFieldPost.data }),
      expected: { type: 'FULL_ITEM' },
    },
  ])(
    'tells a signal with context which condition input it scores: $input.type',
    async ({ input, value, expected }) => {
      const runSignal = vi.fn(async () => ({
        score: true,
        outputType: { scalarType: 'BOOLEAN' },
      }));
      await runLeafCondition(
        {
          input,
          signal: {
            id: jsonStringify({ type: SignalType.CUSTOM }),
            subcategory: undefined,
          },
          comparator: 'EQUALS',
          threshold: true,
        } as unknown as LeafCondition,
        {
          input: twoFieldPost,
          org: { id: 'org-1' },
          getSignalContext: vi.fn(async () => ({ item: { itemId: 'item-1' } })),
          runSignal,
        } as unknown as RuleEvaluationContext,
      );

      expect(runSignal).toHaveBeenCalledWith(
        expect.objectContaining({ value, conditionInput: expected }),
      );
    },
  );

  test('passes no condition input to a signal without context', async () => {
    const runSignal = vi.fn(async (_input: Record<string, unknown>) => ({
      score: true,
      outputType: { scalarType: 'BOOLEAN' },
    }));
    await runLeafCondition(
      {
        input: { type: 'CONTENT_FIELD', name: 'text', contentTypeId: 'type' },
        signal: {
          id: jsonStringify({ type: SignalType.CUSTOM }),
          subcategory: undefined,
        },
        comparator: 'EQUALS',
        threshold: true,
      } as unknown as LeafCondition,
      {
        input: twoFieldPost,
        org: { id: 'org-1' },
        getSignalContext: vi.fn(async () => undefined),
        runSignal,
      } as unknown as RuleEvaluationContext,
    );

    expect(runSignal).toHaveBeenCalledTimes(1);
    expect(runSignal.mock.calls[0][0]).not.toHaveProperty('conditionInput');
  });

  test(
    'should return inapplicable if the condition references contentSubmission ' +
      "values, but there's no content, except if testing for IS_NOT_PROVIDED",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          // Generate conditions that reference contentSubmission values, but
          // don't use a custom Signal, since custom signals currently get a
          // different error.
          LeafConditionArbitrary(
            makeConditionInputReferencingContentArbitrary(),
          ).filter((it) => it.signal?.type !== SignalType.CUSTOM),
          async (condition) => {
            const res = await runLeafCondition(condition, {
              input: {},
              org: { id: 'dummy' },
              getSignal() {},
              runSignal() {},
            } as unknown as RuleEvaluationContext);

            expect(res).toEqual({
              outcome:
                condition.comparator === 'IS_NOT_PROVIDED'
                  ? ConditionCompletionOutcome.PASSED
                  : ConditionCompletionOutcome.INAPPLICABLE,
            });
          },
        ),
      );
    },
  );

  describe('with multiple input values', () => {
    // Regression: only the first value used to be considered, so a condition
    // that should pass on any value failed whenever the first value didn't
    // match.
    const policyCondition: LeafCondition = {
      input: { type: 'CONTENT_COOP_INPUT', name: CoopInput.POLICY_ID },
      comparator: 'EQUALS',
      threshold: 'wanted',
    };
    const contextWithPolicies = (policyIds: string[]) =>
      ({
        input: { policyIds },
        org: { id: 'dummy' },
      }) as unknown as RuleEvaluationContext;

    test.each([
      [['wanted', 'other'], ConditionCompletionOutcome.PASSED],
      [['other', 'wanted'], ConditionCompletionOutcome.PASSED],
      [['other', 'another'], ConditionCompletionOutcome.FAILED],
    ])(
      'passes on any matching value without a signal (%j)',
      async (policyIds, outcome) => {
        const res = await runLeafCondition(
          policyCondition,
          contextWithPolicies(policyIds),
        );
        expect(res.outcome).toBe(outcome);
      },
    );

    // NOT_EQUAL_TO means "no value equals the threshold", so it passes only
    // when every value differs.
    test.each([
      [['other', 'another'], ConditionCompletionOutcome.PASSED],
      [['unwanted', 'other'], ConditionCompletionOutcome.FAILED],
      [['other', 'unwanted'], ConditionCompletionOutcome.FAILED],
      [['unwanted'], ConditionCompletionOutcome.FAILED],
    ])(
      'passes "is not equal to" only when no value equals the threshold (%j)',
      async (policyIds, outcome) => {
        const res = await runLeafCondition(
          {
            input: { type: 'CONTENT_COOP_INPUT', name: CoopInput.POLICY_ID },
            comparator: 'NOT_EQUAL_TO',
            threshold: 'unwanted',
          },
          contextWithPolicies(policyIds),
        );
        expect(res.outcome).toBe(outcome);
      },
    );

    const tagsSubmission = (tags: string[]) =>
      ({
        submissionId: 'submission',
        itemId: 'item',
        data: { tags },
        itemType: {
          id: 'type',
          kind: 'CONTENT',
          name: 'Post',
          schema: [
            {
              name: 'tags',
              type: 'ARRAY',
              required: false,
              container: {
                containerType: 'ARRAY',
                keyScalarType: null,
                valueScalarType: 'STRING',
              },
            },
          ],
          schemaFieldRoles: {},
        },
      }) as unknown as ItemSubmission;

    const scoreCondition: LeafCondition = {
      input: { type: 'CONTENT_FIELD', name: 'tags', contentTypeId: 'type' },
      signal: {
        id: jsonStringify({ type: 'TEXT_MATCHING_CONTAINS_TEXT' }),
        type: 'TEXT_MATCHING_CONTAINS_TEXT',
      },
      comparator: 'GREATER_THAN',
      threshold: 0.5,
    };
    const scores: Record<string, number> = { low: 0.1, high: 0.9, mid: 0.3 };
    const contextWithTags = (tags: string[]) =>
      ({
        input: tagsSubmission(tags),
        org: { id: 'dummy' },
        getSignalContext: async () => undefined,
        runSignal: async ({ value }: { value: { value: string } }) => ({
          score: scores[value.value],
          outputType: { scalarType: 'NUMBER' },
        }),
      }) as unknown as RuleEvaluationContext;

    test('passes when a later value passes the signal threshold', async () => {
      const res = await runLeafCondition(
        scoreCondition,
        contextWithTags(['low', 'high']),
      );
      expect(res).toMatchObject({
        outcome: ConditionCompletionOutcome.PASSED,
        score: '0.9',
      });
    });

    test('reports the first failure when no value passes', async () => {
      const res = await runLeafCondition(
        scoreCondition,
        contextWithTags(['mid', 'low']),
      );
      expect(res).toMatchObject({
        outcome: ConditionCompletionOutcome.FAILED,
        score: '0.3',
      });
    });
  });
});
