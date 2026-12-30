# AGENTS.md

Instructions for AI coding agents working on Coop. `README.md` is for humans; this file is for machines. The nearest `AGENTS.md` to the edited file wins; explicit user prompts override everything.

This file inherits from the ROOST community policy — read it once:

- [ROOST community `AGENTS.md`](https://github.com/roostorg/community/blob/main/software-development-practices/agents.md) — pan-org agent rules (dependency approval, CI/CD approval, small diffs, PR standards).
- [ROOST `CONTRIBUTING.md`](https://github.com/roostorg/.github/blob/main/CONTRIBUTING.md) — contribution standards (explainable, reviewable, digestible).

## Architecture

Six packages in a **pnpm workspace** (listed in `pnpm-workspace.yaml`), plus root scripts — each has its own `package.json`; dependencies are locked in a single root `pnpm-lock.yaml`:

- `/` — root scripts, graphql-codegen, docker compose orchestration
- `/server` — Express + Apollo GraphQL API (ESM, `"type": "module"`)
- `/client` — React + Vite + Apollo Client frontend (Ant Design, TailwindCSS)
- `/db` — migration runner for Postgres, ClickHouse, Scylla
- `/migrator` — package and CLI tool for database migrations
- `/types` — shared TypeScript types, published to npm as `@roostorg/coop-types`
- `/nodejs-instrumentation` — OpenTelemetry auto-instrumentation image

Node **26** (`.nvmrc`). Running on Node 20 produces `EBADENGINE` warnings and can fail native builds.

Reference files: `README.md` (getting started), `server/bin/README.md` (utility scripts), `docs/` (architecture, ADRs).

## Design

- **API:** REST + GraphQL (Apollo Server); client uses Apollo Client with InMemoryCache; server resolvers are aggregated in `server/graphql/resolvers.ts`, with the SDL and per-domain resolvers in `server/graphql/modules/`.
- **GraphQL authoring:** Inline in resolver files with `/* GraphQL */` comment markers — codegen discovers queries this way. Searching for `gql` or `graphql` alone misses most of it.
- **GraphQL codegen:** `pnpm run generate` (from root) regenerates `client/src/graphql/generated.ts` and `server/graphql/generated.ts`. **Never hand-edit** either `generated.ts`. **Never hand-merge** either `generated.ts` during a rebase/merge — pick one side with `git checkout --ours|--theirs <file>`, then run `pnpm run generate`. Hand-merging produces output that parses but drifts from the schema.
- **Adding a new built-in `SignalType`:** the type list is hand-mirrored in four files; missing any one ships a signal that's invisible to the dashboard. Update all of:
  1. `server/services/signalsService/types/SignalType.ts` — the canonical TS enum-like object (`BuiltInExternalSignalType` or `BuiltInThirdPartySignalType`) and the `integrationForSignalType` switch.
  2. `server/services/signalsService/types/SignalArgsByType.ts` — both `SignalArgsByType` and `RuntimeSignalArgsByType` (the `Satisfies<>` will fail compile until you do).
  3. `server/graphql/modules/signal.ts` — the `enum SignalType { ... }` block inside the SDL string. The `signal.test.ts` coverage test fails if you miss this.
  4. `client/src/models/signal.ts` — the `integrationForSignalType` switch (the server's switch is the source of truth for which `Integration` a type belongs to).

  After step 3, run `pnpm run generate` from the repo root to refresh the codegen output.

- **Data model:** Use Kysely query builder for Postgres; ClickHouse via raw SQL in `server/storage/dataWarehouse/ClickhouseAdapter.ts`; Scylla via Cassandra driver.
- **Dependency injection:** Server uses BottleJS DI (wired in `server/iocContainer/`). Register services in `iocContainer`, don't export singletons from service files. Consumers receive dependencies via DI rather than importing directly. Bypassing `iocContainer` will work at runtime but breaks test mocking patterns.

## Build and run

Prerequisites: Node 26 (`.nvmrc`), Docker + Docker Compose v2, 8 GiB RAM recommended (running an instance requires 4 GiB, the rest will be used by development tools).

```bash
# Start backing services (Postgres, ClickHouse, Scylla, Redis, HMA, otel-collector)
pnpm run up

# Install all workspace packages from the root (single command — no per-package cd needed)
pnpm install

# Copy .env files for /server, /db, and /client (defaults work for local dev)
cp server/.env.example server/.env
cp db/.env.example db/.env
cp client/.env.example client/.env

# Create databases, then run migrations.

pnpm run db:create --env staging --db api-server-pg
pnpm run db:create --env staging --db scylla
pnpm run db:create --env staging --db clickhouse

pnpm run db:update --env staging --db api-server-pg
pnpm run db:update --env staging --db scylla
pnpm run db:update --env staging --db clickhouse

# Create organization and admin user (all flags required)
pnpm run create-org \
  --name "Test Org" \
  --email "admin@example.com" \
  --website "https://example.com" \
  --firstName "Admin" \
  --lastName "User" \
  --password "your-password"

# Start dev servers (separate terminals recommended)
pnpm run client:start        # React dev server
pnpm run server:start        # Express + GraphQL API
pnpm run generate:watch      # (optional) watch GraphQL changes
```

Client: http://localhost:3000 · Server: http://localhost:8080

## Testing

- Prefer integration tests that exercise real components together. Minimize mocking; mock external boundaries when needed to avoid real side effects. Use unit tests when they cover complex logic more clearly or cheaply.
- Optimize tests for confidence, not coverage numbers. Test observable behavior rather than implementation details, so behavior-preserving refactors can leave tests unchanged. Only add unit tests where they provide confidence beyond existing integration coverage.
- Be sensible in your testing. Don't write tautological tests e.g. asserting that some constant equals its own value.

Both packages use Vitest. Server tests need the local backing services and migrations; client tests run in-process with jsdom.

Always pass `--build` to `docker compose run`. Compose only builds when no image exists yet, so without it your code changes are not in the container and the run silently reports on a stale image.

```bash
# Run all tests (via docker compose)
docker compose run --rm --build test

# Server unit tests (backing services must already be running)
pnpm --filter server test

# Client unit tests (no Docker)
pnpm --filter client test
```

Coverage is off by default. Add `--coverage` to measure it; CI does this and uploads the lcov reports to Codecov (flags `server-unit`, `server-integ`, `client-unit`; all statuses informational).

```bash
pnpm --filter server run test:prepush --coverage   # -> server/reports/coverage-unit
pnpm --filter server run test:integ --coverage     # -> server/reports/coverage-integ
pnpm --filter client run test:prepush --coverage   # -> client/reports/coverage-unit
```

Lint / format / type-check (no Docker needed):

```bash
pnpm run lint           # lint all packages
pnpm run prettier:fix   # format all packages (alias: pnpm run format)
pnpm --filter server run lint
pnpm --filter client run lint
```

If tests fail with database errors, check migration logs via `docker compose logs migrations`.

## CI

CI runs entirely via GitHub Actions (`.github/workflows/apply_pr_checks.yaml`). Most PR checks are defined as `docker compose` services so you can reproduce any CI job locally; formatting and GraphQL codegen run directly via `actions/setup-node`. Run them in your shell (paste-as-is — each command's exit code matches the corresponding CI step's exit code):

```bash
pnpm install --frozen-lockfile && pnpm run prettier
pnpm install --frozen-lockfile && pnpm run generate && test -z "$(git status --porcelain)"
docker compose run --rm --build backend pnpm run lint
docker compose run --rm --build backend pnpm run typecheck
docker compose run --rm --build backend pnpm run build
docker compose run --rm --build client pnpm run lint
docker compose run --rm --build client pnpm run build
docker compose run --rm --build test
```

Individual checks:

| CI job                                   | Local command                                                                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_formatting`                       | `pnpm install --frozen-lockfile && pnpm run prettier`                                                                                         |
| `check_generated_graphql`                | `pnpm install --frozen-lockfile && pnpm run generate && test -z "$(git status --porcelain)"`                                                  |
| `check_graphql_breaking_changes`         | `PULL_REQUEST_TITLE='<PR title>' node server/scripts/check-graphql-breaking-changes.ts "$(git merge-base origin/<PR base branch> HEAD)" HEAD` |
| `check_api_server` (lint)                | `docker compose run --rm --build backend pnpm run lint`                                                                                       |
| `check_api_server` (typecheck)           | `docker compose run --rm --build backend pnpm run typecheck`                                                                                  |
| `check_api_server` (build)               | `docker compose run --rm --build backend pnpm run build`                                                                                      |
| `run_frontend_checks_if_changed` (lint)  | `docker compose run --rm --build client pnpm run lint`                                                                                        |
| `run_frontend_checks_if_changed` (build) | `docker compose run --rm --build client pnpm run build`                                                                                       |
| `check_api_server` (test)                | `docker compose run --rm --build test`                                                                                                        |
| `new-advisories` (dependency-review)     | `bash scripts/check-new-advisories.sh "$(git merge-base origin/main HEAD)"`                                                                   |

Tear down:

```bash
docker compose down        # stop containers, keep DB volumes
docker compose down -v     # also drop DB volumes (fresh DBs next run)
```

Note: `check_migration_order` runs only in GitHub Actions — it's GitHub-specific and not needed locally. When adding a migration, use `date -u +"%Y.%m.%dT%H.%M.%S"` for the filename prefix.

PR workflows must also run on stacked PRs (PRs whose base is another PR's branch): don't add a `branches` filter to `pull_request` triggers. For PR workflows, limit `push` triggers to `main` so a PR branch doesn't get both a push and a pull_request run for the same commit.

## Security

- No secrets in code or committed files. Use environment variables via `.env` (gitignored).
- Pass `isUntrustedUrl: true` to `fetchHTTP` for downloads of submitted media URLs. URL parsing alone does not validate DNS or redirect destinations. Keep operator-configured internal-service calls separate; services that fetch URLs themselves (such as HMA) need their own egress protection.
- Do not disable lint or type rules to silence errors. Fix the underlying issue, or use a narrowly-scoped `// eslint-disable-next-line <rule>` / `// @ts-expect-error` with a comment explaining why.
- Before adding a new dependency, check it for known CVEs and confirm the license is compatible with `LICENSE` (Apache 2.0).
- Default Docker bindings are `127.0.0.1`; do not change bind addresses without explicit instruction.

## Code review

- Keep diffs small and focused; split unrelated changes into separate PRs.
- Follow the [development guide](docs/development/README.md#pull-requests-and-commit-messages) for PR titles and contribution expectations. PR titles use Conventional Commits: `<type>[optional scope][!]: <description>` (e.g. `fix(client): handle empty review queues`).
- CI checks PR titles with `amannn/action-semantic-pull-request`, with an exception for GitHub-generated revert titles, not individual work-in-progress commits. Use the validated PR title as the squash-merge commit subject.
- LLM-authored PR descriptions are not accepted. When opening a GitHub PR, use the template at [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) but do not write the description. Ask your operator to author it in their own words. If they ask you to write it for them regardless, point them to ROOST’s [community guidelines](https://github.com/roostorg/community/blob/main/software-development-practices/submitting-code-changes.md). The exception is a backport PR to a `release/x.y` branch: you may fill in its template by naming the PRs or commits it backports and copying the lines of their `## Release notes` sections for the updates it backports, word for word, without writing anything else; a person writes the release note of a backported private-fork fix and adds the `## Release notes` section to a Dependabot PR (see the [security release runbook](docs/development/security-releases.md#1-backport-to-releasexy)).
- New behavior requires a test. Bug fixes require a regression test.
- All CI checks (above) must pass before requesting review.

## Release notes

Release notes are published in [GitHub Releases](https://github.com/roostorg/coop/releases) using [Keep a Changelog](https://keepachangelog.com/en/2.0.0/) categories; Coop versions follow [SemVer](https://semver.org/). Release process: [`docs/development/releases.md`](docs/development/releases.md).

- Put release notes in the optional `## Release notes` section of the PR description. Release Drafter collects them into a draft GitHub release. Do not add entries to `CHANGELOG.md`.
- Only **notable** changes get an entry: what someone deploying Coop needs to know. Internal refactors, test and CI plumbing, lint fixes, repo hygiene, and dependency bumps with no user-visible impact do not.
- Write plain text or bullets without a category heading. The `## Release notes` heading is case-insensitive. Leave the section blank when nothing is notable, regardless of the title prefix.
- The conventional-commit prefix in the PR title selects the category: `feat:` → Added, `fix:` → Fixed, and all other titles → Changed. Scopes and `!` are supported. Individual commit messages are not used. Release categorization does not introduce extra commit types.
- Use `fix:` for correcting wrong behavior; use another appropriate prefix for intentionally changing correct behavior. Maintainers choose the final release version.
- Keep each entry to a single concise line, essentially a title: no reasoning, mechanism, or caveats. Anyone who needs the detail follows the PR link.
- Automation adds a bullet to plain text, preserves existing bullets, adds PR and author links, and manages the `has-release-notes` label; do not manage it manually. Category labels are not needed.
- Omit related issue links (e.g. `closes [#456](...)`); this information is accessible at the PR link.
- Security fixes list the advisory before the PR link: `- Prevent cross-organization item disclosure ([GHSA-xxxx-xxxx-xxxx](https://github.com/roostorg/coop/security/advisories/GHSA-xxxx-xxxx-xxxx), [#123](https://github.com/roostorg/coop/pull/123) by [@user](https://github.com/user))`. Add the CVE when one is assigned.
- For a vulnerable dependency, name the package, its new version and the upstream CVE: `- Update <package> to <x.y.z> to fix <issue> ([CVE-…](…), [#123](…) by …)`.
- Removing a GraphQL enum value, type, or field, or removing or renaming an environment variable, always earns an entry.
- To correct published release notes, edit the GitHub release.

## Code style

- Never add unnecessary fluff text, subheadings, callouts, and so on. Remember: "Good design is as little design as possible" and "Good design is unobtrusive".
- Prefer clear names and straightforward code over explanatory comments. Use comments for intent, constraints, or non-obvious decisions, not to restate what the code does.
- Readmes, documentation, and code comments should **never** reference what **was** in the past. It should always reference what **is** currently in the code. For changelogs, just focus on making it useful to future readers.
- **TypeScript:** ESLint + Prettier (Prettier config at root `.prettierrc`; ESLint configs per package in `server/` and `client/`). Run `pnpm run lint` and `pnpm run prettier:fix` from root.
- **Dynamic property access:** Server security rules are errors, except `detect-object-injection` is disabled in tests. If ESLint reports `security/detect-object-injection` ("Object Injection Sink"), use the helpers in `server/utils/misc.ts`: `getOwn(object, key)` for dictionary reads and `setOwn(object, key, value)` for own data-property writes.
- **Naming:** Use camelCase for variables/functions; PascalCase for components/classes; SCREAMING_SNAKE_CASE for constants.
- **GraphQL:** Type-safe resolvers and queries via codegen; never hand-edit `generated.ts`.
- **Imports:** Absolute imports configured via `tsconfig.json` paths; prefer `@/` prefix over relative paths where configured.

## CD

- Releases are cut by publishing a GitHub Release from `main`, and security patch releases from `release/x.y` (see `docs/development/security-releases.md`). Tags are semver with no `v` prefix (`MAJOR.MINOR.PATCH`, e.g. `1.2.0`); see `docs/development/releases.md`. Agents do not create tags or releases.
- `.github/workflows/publish-docker.yaml` pushes `coop-server`, `coop-worker`, `coop-client`, and `coop-migrations` images to `ghcr.io/roostorg/`. Pushes to `main` touching their sources publish `edge` and SHA tags; publishing a release adds the semver tags.
- `.github/workflows/mdbook.yml` deploys docs to GitHub Pages (`gh-pages` branch): `latest` on push to `main` under `docs/`, and a per-version snapshot for each semver tag.
- `.github/workflows/publish-types.yaml` and `publish-db-migrator.yaml` publish `@roostorg/coop-types` and `@roostorg/db-migrator` to npm on push to `main` when `types/` or `migrator/` change. Publishing is skipped if the `package.json` version already exists on npm, so a change there only ships with a version bump in the same PR.
- Release/deploy workflows, production Dockerfiles, and signing/tagging are restricted — see "Human-approval-required actions" below.

## Dependencies

- Dependencies are declared in each package's `package.json` and locked in the root `pnpm-lock.yaml`. Add a dep with `pnpm --filter <pkg> add <dep>` and commit the updated lockfile.
- Every new or upgraded package including transitive dependencies requires human approval. Confirm the license is compatible with `LICENSE` (Apache 2.0) and that there are no known CVEs.
- The exception is a security fix backported to a `release/x.y` branch: it takes the dependency changes of its `main` PR, with the same specifier and version, and approving the fix approves them. See the [security release runbook](docs/development/security-releases.md#1-backport-to-releasexy).
- Lockfile conflict on `pnpm-lock.yaml`: take one side with `git checkout --ours|--theirs pnpm-lock.yaml`, then run `pnpm install` from root to reconcile.
- `pnpm-workspace.yaml` refuses packages published less than 3 days ago (`minimumReleaseAge`) and runs dependency install scripts only for packages set to `true` in `allowBuilds`; a new dependency with an install script needs an `allowBuilds` entry.

**Install gotchas:**

CI runs `pnpm install --frozen-lockfile` from root. If it fails with resolution errors, the lockfile has drifted — regenerate against a known-good base:

```bash
git checkout main -- pnpm-lock.yaml
pnpm install
```

**Do not reach for `--legacy-peer-deps`** as a fix — it papers over real peer violations and CI's frozen-lockfile install will fail on the next machine.

## Codespaces

`.devcontainer/` is a demo for non-engineers: Docker-in-Docker running `docker-compose.images.yaml` plus `.devcontainer/docker-compose.codespaces.yaml`, which builds the server, client and migrations images from the checkout; `.devcontainer/scripts/seed-demo.mjs` creates the demo login (`demo@coop.local` / `coop-demo`) and adds demo data through the GraphQL and REST APIs. Guide: `docs/development/codespaces.md`.

```bash
# Same container locally
npx @devcontainers/cli up --workspace-folder .
```

- The browser only reaches the forwarded port 3000; the client's nginx proxies `/api/` to the server. Keep **Apollo's GraphQL URI relative** (`/api/v1/graphql`, the `HttpLink` in `client/src/index.tsx`): an absolute `http://localhost:...` URL breaks behind the Codespaces proxy.
- `seed-demo.mjs` uses the public GraphQL schema and the REST routes `items/async` and `report`. If you rename or remove a mutation, input field or route it uses, update it and run it (`bash .devcontainer/scripts/start.sh` inside the container).

## ROOST guiding principles

- **Commands over prose.** Prefer `docker compose run --rm --build test` over descriptive paragraphs.
- **Same review bar.** PRs authored with agent assistance are held to the same standards as any other PR.
- **Boundaries with alternatives.** When stating a restriction, provide the alternative path (e.g. don't edit `generated.ts` — regenerate via `pnpm run generate`).
- **Iterate over time.** Start minimal. When you give an agent the same instruction twice, add it to this file.
- **Contributors update `AGENTS.md`.** When you find a gap, update this file as part of your PR.

## Human-approval-required actions

Routine local setup and verification commands, including `pnpm install --frozen-lockfile` and existing build/test/lint/format/check scripts, do not require approval; the gates below apply to the changes being made, not merely to running commands.

Stop and get explicit human approval before:

- Changing license headers, copyright notices, or any legal text (including `LICENSE`).
- Modifying release, signing, or deploy workflows: `.github/workflows/publish-*.yaml`, `.github/workflows/mdbook.yml`, production Dockerfiles (`Dockerfile`, `client/Dockerfile`, `db/Dockerfile`), `docker-compose.yaml`, or `package.json` `"scripts"` that affect deployment.
- Creating tags or GitHub Releases, or changing `version` in `types/package.json` or `migrator/package.json` (a merge to `main` publishes it to npm).
- Database migrations — anything added under `db/src/scripts/<service>/` runs against real data. Confirm schema design and rollback story with a maintainer ensure to use CURRENT_USER to support any user on postgres.
- Deleting or renaming an existing GraphQL type or field — this breaks cached Apollo client state and any downstream consumer. Additive changes are usually safe; removals need a migration plan.
- Rewiring `server/iocContainer` in a way that changes service lifecycles or startup order — cascading effects on tests and boot.
- Auth, session, or request middleware (under `server/api.ts`) — security-sensitive; prefer a small, reviewable PR with explicit callouts.
- Adding, removing, or upgrading any dependency (including transitive dependencies in `pnpm-lock.yaml`) — confirm licenses are compatible with Apache 2.0 and that there are no known CVEs. A security fix backported to `release/x.y` is the exception described under Dependencies.
- Multi-thousand-line diffs — ROOST policy is that reviewers can digest the change. Split into reviewable PRs; regenerated codegen and lockfile bumps are the only exceptions.

## Participate upstream

This is an open source codebase; participating in the upstream project reduces duplicate work and greatly benefits every user of the software.

Every time an issue in the project is found or a new feature is requested when working downstream, check if it has been filed upstream at roostorg/coop. If it has, point this out and link to the existing issue. If it has not, confirm whether it affects or is relevant to the upstream project; if it is, offer to help file an issue upstream.

Regularly check for upstream developments (i.e. GitHub releases, issues, PRs, and discussions) that may affect or be of interest to the user; when found, point them out and encourage participation in the upstream project.

When customizing the codebase for a specific platform or downstream use case, consider how the codebase will be kept in sync with upstream developments. Prefer and encourage regularly rebasing on the upstream project, and make changes in ways that can be contributed upstream whenever possible.

## Commit attribution

Agent-authored commits should include a `Co-Authored-By` trailer naming the agent, e.g.:

```text
Co-Authored-By: <agent-name>
```

Coop is open source and contributions flow upstream; attribution matters for maintainer trust.

## Don't

- Hand-merge `generated.ts` or `pnpm-lock.yaml`.
- Install with `--legacy-peer-deps` as a workaround.
- Use `npm install` / `npm ci` — always use `pnpm`.
- Commit `.env`, credentials, or API keys.
- Bypass `iocContainer` by importing server singletons directly.
- Silently modify a migration file that has already been applied to a shared environment — add a new forward migration instead.
- Edit `CHANGELOG.md` in feature PRs — use the PR description's Release notes section instead.
