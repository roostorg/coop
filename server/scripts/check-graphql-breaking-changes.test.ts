import { describe, expect, it } from 'vitest';

import {
  evaluateSchemaChange,
  extractGraphQLSDL,
  readSchemasAtRef,
} from './check-graphql-breaking-changes.js';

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

  it('fails with a clear message when a schema ref cannot be read', () => {
    expect(() => readSchemasAtRef('not-a-real-schema-ref')).toThrow(
      /Could not read GraphQL schema files at git ref not-a-real-schema-ref/,
    );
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
});
