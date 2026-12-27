import { describe, expect, it, vi } from 'vitest';

import {
  evaluateSchemaChange,
  extractGraphQLSDL,
  reportResult,
} from './check-graphql-breaking-changes.js';

function captureReporter() {
  return {
    reporter: {
      log: vi.fn<(message: string) => void>(),
      error: vi.fn<(message: string) => void>(),
    },
  };
}

const baseSchema = [
  /* GraphQL */ `
    type Query {
      keep: String
      old: String
      rotate(input: RotateApiKeyInput): String
    }

    input RotateApiKeyInput {
      name: String
      description: String
    }
  `,
];

function breakingResult(title: string) {
  return evaluateSchemaChange(
    baseSchema,
    [
      'type Query { keep: String rotate(input: RotateApiKeyInput): String } input RotateApiKeyInput { id: ID! }',
    ],
    title,
  );
}

describe('GraphQL breaking change check', () => {
  it('reports a removed field as breaking', () => {
    const headSchema = [
      `
        type Query {
          keep: String
          rotate(input: RotateApiKeyInput): String
        }

        input RotateApiKeyInput {
          name: String
          description: String
        }
      `,
    ];

    const result = evaluateSchemaChange(
      baseSchema,
      headSchema,
      'fix: remove old field',
    );

    expect(result.status).toBe('fail');
    expect(result.breakingChanges).toContainEqual(
      expect.objectContaining({
        type: 'FIELD_REMOVED',
        description: 'Query.old was removed.',
      }),
    );
  });

  it('reports a newly required input field as breaking', () => {
    const headSchema = [
      `
        type Query {
          keep: String
          old: String
          rotate(input: RotateApiKeyInput): String
        }

        input RotateApiKeyInput {
          name: String
          description: String
          id: ID!
        }
      `,
    ];

    const result = evaluateSchemaChange(
      baseSchema,
      headSchema,
      'feat: require id',
    );

    expect(result.breakingChanges).toContainEqual(
      expect.objectContaining({
        type: 'REQUIRED_INPUT_FIELD_ADDED',
        description:
          'A required field id on input type RotateApiKeyInput was added.',
      }),
    );
    expect(result.status).toBe('fail');
  });

  it('passes additive schema changes', () => {
    const headSchema = [
      `
        type Query {
          keep: String
          old: String
          rotate(input: RotateApiKeyInput): String
          added: String
        }

        input RotateApiKeyInput {
          name: String
          description: String
        }
      `,
    ];

    const result = evaluateSchemaChange(
      baseSchema,
      headSchema,
      'feat: add a field',
    );

    expect(result).toEqual({ breakingChanges: [], status: 'pass' });
  });

  it('accepts breaking changes when the title marks them with !', () => {
    const result = evaluateSchemaChange(
      baseSchema,
      [
        'type Query { keep: String rotate(input: RotateApiKeyInput): String } input RotateApiKeyInput { id: ID! }',
      ],
      'feat(server)!: require API key ID',
    );

    expect(result.status).toBe('acknowledged');
    expect(result.breakingChanges.length).toBeGreaterThan(0);
  });

  it('rejects breaking changes when the title does not mark them with !', () => {
    const result = evaluateSchemaChange(
      baseSchema,
      [
        'type Query { keep: String rotate(input: RotateApiKeyInput): String } input RotateApiKeyInput { id: ID! }',
      ],
      'feat(server): require API key ID',
    );

    expect(result.status).toBe('fail');
    expect(result.breakingChanges.length).toBeGreaterThan(0);
  });

  it('extracts only AST templates preceded by the GraphQL marker', () => {
    const source = `
      const schema = /* GraphQL */ \`type Query { ok: Boolean }\`;
      const example = \`this is not SDL\`;
    `;

    expect(extractGraphQLSDL(source, 'schema.ts')).toEqual([
      'type Query { ok: Boolean }',
    ]);
  });

  it('fails with a clear message when marked GraphQL is unreadable', () => {
    expect(() =>
      evaluateSchemaChange(
        ['type Query {'],
        ['type Query { ok: Boolean }'],
        'feat: broken SDL',
      ),
    ).toThrow(/Could not parse or build GraphQL schema at git ref base/);
  });

  it('returns 0 and reports no breaking changes', () => {
    const output = captureReporter();

    expect(
      reportResult({ breakingChanges: [], status: 'pass' }, output.reporter),
    ).toBe(0);
    expect(output.reporter.log).toHaveBeenCalledWith(
      'No breaking GraphQL schema changes detected.',
    );
    expect(output.reporter.error).not.toHaveBeenCalled();
  });

  it('returns 0 and lists acknowledged breaking changes', () => {
    const output = captureReporter();

    expect(
      reportResult(
        breakingResult('feat!: require API key ID'),
        output.reporter,
      ),
    ).toBe(0);
    expect(output.reporter.log).toHaveBeenCalledWith(
      expect.stringContaining('Breaking GraphQL schema changes'),
    );
    expect(output.reporter.log).toHaveBeenCalledWith(
      expect.stringContaining(' was removed.'),
    );
    expect(output.reporter.log).toHaveBeenCalledWith(
      'The PR title marks these breaking changes with !.',
    );
  });

  it('returns 1 and lists unacknowledged changes with the fix', () => {
    const output = captureReporter();

    expect(
      reportResult(breakingResult('feat: require API key ID'), output.reporter),
    ).toBe(1);
    expect(output.reporter.log).toHaveBeenCalledWith(
      expect.stringContaining('Breaking GraphQL schema changes'),
    );
    expect(output.reporter.log).toHaveBeenCalledWith(
      expect.stringContaining(' was removed.'),
    );
    expect(output.reporter.error).toHaveBeenCalledWith(
      expect.stringContaining('add ! before the colon in the PR title'),
    );
    expect(output.reporter.error).toHaveBeenCalledWith(
      expect.stringContaining('revert!: ...'),
    );
  });

  it('returns 1 and reports an error', () => {
    const output = captureReporter();

    expect(
      reportResult(
        { error: new Error('schema could not be read') },
        output.reporter,
      ),
    ).toBe(1);
    expect(output.reporter.error).toHaveBeenCalledWith(
      'schema could not be read',
    );
  });

  it('accepts feat!: without a scope', () => {
    expect(
      evaluateSchemaChange(
        baseSchema,
        [
          'type Query { keep: String rotate(input: RotateApiKeyInput): String } input RotateApiKeyInput { id: ID! }',
        ],
        'feat!: require API key ID',
      ).status,
    ).toBe('acknowledged');
  });
});
