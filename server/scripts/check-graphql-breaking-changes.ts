#!/usr/bin/env node
/* eslint-disable no-console */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeTypeDefs } from '@graphql-tools/merge';
import { buildASTSchema, findBreakingChanges, parse } from 'graphql';
// This script runs in CI with server devDependencies installed.
// eslint-disable-next-line import/no-extraneous-dependencies
import ts from 'typescript';

type BreakingChange = ReturnType<typeof findBreakingChanges>[number];
type SchemaChangeResult = {
  breakingChanges: BreakingChange[];
  status: 'pass' | 'acknowledged' | 'fail';
};
type CheckResult = SchemaChangeResult | { error: unknown };
type Reporter = Pick<Console, 'log' | 'error'>;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GRAPHQL_ROOT = 'server/graphql';

function commandOutput(args: string[], ref: string, repoRoot: string): string {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not read GraphQL schema files at git ref ${ref}: ${detail}`,
    );
  }
}

function hasGraphQLMarker(sourceFile: ts.SourceFile, node: ts.Node): boolean {
  return sourceFile.text
    .slice(node.getFullStart(), node.getStart())
    .includes('/* GraphQL */');
}

export function extractGraphQLSDL(source: string, fileName: string): string[] {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const parseDiagnostics = (
    sourceFile as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }
  ).parseDiagnostics;

  if (parseDiagnostics.length > 0) {
    const diagnostic = parseDiagnostics[0];
    const position = diagnostic.start ?? 0;
    const { line, character } =
      sourceFile.getLineAndCharacterOfPosition(position);
    const message = ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      '\n',
    );
    throw new Error(`${fileName}:${line + 1}:${character + 1}: ${message}`);
  }

  const definitions: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isNoSubstitutionTemplateLiteral(node) &&
      hasGraphQLMarker(sourceFile, node)
    ) {
      definitions.push(node.text);
    } else if (
      ts.isTemplateExpression(node) &&
      hasGraphQLMarker(sourceFile, node)
    ) {
      throw new Error(
        `${fileName}: GraphQL templates must not contain TypeScript substitutions`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return definitions;
}

export function readSchemasAtRef(ref: string, repoRoot = REPO_ROOT): string[] {
  const fileList = commandOutput(
    ['ls-tree', '-r', '-z', '--name-only', ref, '--', GRAPHQL_ROOT],
    ref,
    repoRoot,
  );
  const paths = fileList
    .split('\0')
    .filter(
      (path) =>
        path.startsWith(`${GRAPHQL_ROOT}/`) &&
        path.endsWith('.ts') &&
        !path.endsWith('.test.ts') &&
        !path.endsWith('generated.ts'),
    )
    .sort();

  const definitions = paths.flatMap((path) => {
    const source = commandOutput(['show', `${ref}:${path}`], ref, repoRoot);
    try {
      return extractGraphQLSDL(source, path);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not parse GraphQL schema at git ref ${ref}: ${detail}`,
      );
    }
  });

  if (definitions.length === 0) {
    throw new Error(
      `No /* GraphQL */ template strings found at git ref ${ref}`,
    );
  }
  return definitions;
}

function buildSchema(definitions: string[], ref: string) {
  try {
    const documents = definitions.map((definition) => parse(definition));
    const merged = mergeTypeDefs(documents);
    return buildASTSchema(merged);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not parse or build GraphQL schema at git ref ${ref}: ${detail}`,
    );
  }
}

export function hasBreakingTitle(title: string): boolean {
  const colonIndex = title.indexOf(':');
  if (colonIndex < 0) return false;

  const header = title.slice(0, colonIndex);
  if (!header.endsWith('!')) return false;

  const prefix = header.slice(0, -1);
  const scopeStart = prefix.indexOf('(');
  const type = scopeStart < 0 ? prefix : prefix.slice(0, scopeStart);
  if (
    type.length === 0 ||
    ![...type].every((character) => character >= 'a' && character <= 'z')
  ) {
    return false;
  }

  if (scopeStart < 0) return true;
  const scope = prefix.slice(scopeStart + 1, -1);
  return prefix.endsWith(')') && scope.length > 0;
}

export function compareSchemas(
  baseDefinitions: string[],
  headDefinitions: string[],
): BreakingChange[] {
  const baseSchema = buildSchema(baseDefinitions, 'base');
  const headSchema = buildSchema(headDefinitions, 'head');
  return findBreakingChanges(baseSchema, headSchema);
}

export function evaluateSchemaChange(
  baseDefinitions: string[],
  headDefinitions: string[],
  title: string,
): SchemaChangeResult {
  const breakingChanges = compareSchemas(baseDefinitions, headDefinitions);
  if (breakingChanges.length === 0) return { breakingChanges, status: 'pass' };
  return {
    breakingChanges,
    status: hasBreakingTitle(title) ? 'acknowledged' : 'fail',
  };
}

export function reportResult(
  result: CheckResult,
  reporter: Reporter = console,
): number {
  if ('error' in result) {
    const detail =
      result.error instanceof Error
        ? result.error.message
        : String(result.error);
    reporter.error(detail);
    return 1;
  }

  if (result.breakingChanges.length === 0) {
    reporter.log('No breaking GraphQL schema changes detected.');
    return 0;
  }

  reporter.log(
    `Breaking GraphQL schema changes (${result.breakingChanges.length}):`,
  );
  for (const change of result.breakingChanges) {
    reporter.log(`- ${change.type}: ${change.description}`);
  }

  if (result.status === 'acknowledged') {
    reporter.log('The PR title marks these breaking changes with !.');
    return 0;
  }

  reporter.error(
    'Failing this check: add ! before the colon in the PR title and explain the impact and migration in the PR description. Use revert!: ... instead of GitHub\'s default Revert "..." title for a breaking revert.',
  );
  return 1;
}

export function compareGitRefs(
  baseRef: string,
  headRef: string,
  title: string,
  repoRoot = REPO_ROOT,
) {
  return evaluateSchemaChange(
    readSchemasAtRef(baseRef, repoRoot),
    readSchemasAtRef(headRef, repoRoot),
    title,
  );
}

export function main(args = process.argv.slice(2)): number {
  const [baseRef, headRef] = args;
  const title = process.env.PULL_REQUEST_TITLE;
  if (!baseRef || !headRef) {
    console.error(
      'Usage: PULL_REQUEST_TITLE="<title>" node check-graphql-breaking-changes.ts <base-ref> <head-ref>',
    );
    return 2;
  }
  if (title === undefined) {
    console.error('PULL_REQUEST_TITLE must contain the pull request title.');
    return 2;
  }

  try {
    return reportResult(compareGitRefs(baseRef, headRef, title));
  } catch (error) {
    return reportResult({ error });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
