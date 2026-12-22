# Security releases

A security release is a release that ships a fix for a vulnerability in Coop or in one of its dependencies. It differs from [Creating a release](releases.md#creating-a-release) in its release branch, and adds steps for keeping details private, publishing an advisory and notifying adopters. ROOST's overall process is on the [Security](https://community.roost.tools/software-development-practices/security) page of the community repo.

A security release is a patch release `x.y.z` of the latest minor version, cut from its `release/x.y` branch with only the security fixes, so adopters get them without other unreleased changes on `main`. We do not currently backport changes to or release patches for versions other than the latest.

## Before you start

New repository advisories in triage or draft are posted to the private security Discord channel by `security-advisory-notify.yml`, which checks every 15 minutes. Dependency and image findings come from [Vulnerability scanning](vulnerability-scanning.md).

- [ ] Every vulnerability going into the release has been triaged privately: the reported one, and every upstream advisory fixed by a dependency update in the release (see [Finding a release's security fixes](#finding-a-releases-security-fixes)), including Dependabot alerts that closed when their fix merged. For each, record which released versions ship it.
- [ ] The release has at least one draft Coop [security advisory](https://github.com/roostorg/coop/security/advisories/new): one for each confirmed reported vulnerability, and for the upstream advisories fixed by a dependency update that a maintainer picks. Each is scored for how Coop uses the affected code rather than copied from the upstream score. The release notes list upstream advisories without a Coop advisory under **Other security updates**, without saying whether they affect Coop.

Reachability and exploitability details stay in the draft advisory or the private triage queue until the fix is released. Never put them in a public issue, PR, commit message or release note.

This page starts from fixes already merged to `main`. The steps run in this order: backport the fixes to `release/x.y`, publish the release, publish the advisories, and announce.

### Finding a release's security fixes

Security fixes carry the `security-update` label: Dependabot PRs that fix a published advisory get it automatically, and authors or maintainers add it to manual fixes and to Docker image updates other than `node`, which the labeling workflow skips. Only fixes already merged to `main`, or merged from an advisory fork, are eligible for a security release; open PRs wait for the next release.

Set these variables first, in the shell you use for the whole release. Every command on this page uses them, so each can be pasted as it is; in a new shell, set them again:

```bash
LAST=$(gh release view --repo roostorg/coop --json tagName --jq .tagName)
X_Y=${LAST%.*}
NEXT="$X_Y.$(( ${LAST##*.} + 1 ))"
SINCE=$(gh release view "$LAST" --repo roostorg/coop --json publishedAt --jq .publishedAt)
echo "Latest release: $LAST, next: $NEXT, branch: release/$X_Y, fixes since: $SINCE"
```

`gh release view` without a tag returns the release marked **Latest**, which is the one being patched: for `1.3.2`, `LAST` is `1.3.1` and `NEXT` is `1.3.2`. In the text, `x.y.z` is `$NEXT`, `x.y.(z-1)` is `$LAST` and `x.y` is `$X_Y`. Fixes merged before `$LAST` were triaged for it, and any not backported then were left out on purpose.

Then work through every item:

1. **Label the security fixes that are missing the label.** Manual fixes are labeled by hand, so a fix can be missing its label. List the PRs merged to `main` since the latest release without the label:

   ```bash
   gh pr list --repo roostorg/coop --state merged --base main --search "merged:>=$SINCE -label:security-update" --limit 200 --json number,title
   ```

   Label each security fix in the list:

   ```bash
   gh pr edit <number> --repo roostorg/coop --add-label security-update
   ```

2. **Label the PRs that fixed Dependabot alerts.** Only Dependabot PRs that fix a published advisory are labeled automatically, so an alert can be closed by an unlabeled PR: a version update, a bump in a group, or a manual upgrade. List the alerts fixed since the latest release, with their severity, package, alert page and advisory page:

   ```bash
   gh api --paginate "repos/roostorg/coop/dependabot/alerts?state=fixed&per_page=100" --jq ".[] | select(.fixed_at >= \"$SINCE\") | [.security_advisory.severity, .dependency.package.name, .html_url, \"https://github.com/advisories/\" + .security_advisory.ghsa_id] | @tsv"
   ```

   For each package, find the PR that changed it, and label it as in item 1 if it has no label:

   ```bash
   gh pr list --repo roostorg/coop --state merged --base main --search "merged:>=$SINCE <package>"
   ```

   Each of these advisories is fixed by the release, so it goes into the triage in [Before you start](#before-you-start).

3. **List the labeled fixes.** These are the release's candidates:

   ```bash
   gh pr list --repo roostorg/coop --state merged --base main --label security-update --search "merged:>=$SINCE" --limit 200
   ```

4. **Leave out fixes already backported.** Some of the candidates may already be on `release/x.y`, waiting for this release. Check that the branch exists:

   ```bash
   git ls-remote --exit-code --heads origin "release/$X_Y" || echo "Release branch release/$X_Y doesn't exist"
   ```

   - If it prints that the branch doesn't exist, nothing has been backported yet. You create the branch in step 1.
   - Otherwise, compare the candidates with what `release/x.y` has gained since `$LAST`, by the commits cherry-picked to it, its merged PRs and its lockfile. A squash-merged backport has no cherry-pick line; the PR list finds it, and its description names the source PR or commit.

     ```bash
     git fetch origin
     git log "$LAST..origin/release/$X_Y" --grep 'cherry picked from commit' --format='%h %s'
     gh pr list --repo roostorg/coop --state merged --base "release/$X_Y" --search "merged:>=$SINCE" --limit 200 --json number,title,body --jq '.[] | [.number, .title, .body] | @tsv'
     git diff "origin/release/$X_Y" origin/main -- pnpm-lock.yaml
     ```

## 1. Backport to `release/x.y`

Every fix lands on `main` first and reaches `release/x.y` as a cherry-pick with `git cherry-pick -x`, through a PR. Run these from a clone with `origin` up to date (`git fetch origin`).

The [Security backports](security-backports.md) workflow does items 2 and 5 for `security-update` PRs merged to `main`: it keeps one running draft backport PR per release with every clean cherry-pick, and opens a separate draft PR for a fix that changes several direct dependencies. It copies each source PR's `## Release notes` section, credited to that PR and its author; add the section to a merged Dependabot PR first, as in step 2, and rerun the workflow. In that separate PR, keep only the security update (item 3) before marking it ready. Do items 2 and 5 by hand for a fix it reports it can't backport, a rebase-merged PR with several commits (it cherry-picks only the last commit), a private-fork fix, and a fix without the `security-update` label, such as a release-workflow fix.

1. **Create the release branch, if it doesn't exist.** Create it once per minor version, from its first release tag. Only the ruleset's bypass actors can push it:

   ```bash
   git switch -c "release/$X_Y" "$X_Y.0"
   git push origin "release/$X_Y"
   ```

2. **Cherry-pick the fixes that apply cleanly.** Clean cherry-picks of the commits that the candidate PRs' merges put on `main` were already reviewed there, so they share one backport PR per release. Put the candidates' numbers in `PRS`, oldest merge first:

   ```bash
   PRS=$(gh pr list --repo roostorg/coop --state merged --base main --label security-update --search "merged:>=$SINCE" --limit 200 --json number,mergedAt --jq 'sort_by(.mergedAt) | map(.number) | join(" ")')
   echo "$PRS"
   ```

   To leave a PR out, such as one that [Finding a release's security fixes](#finding-a-releases-security-fixes) showed was backported by a squash merge, set `PRS` again without it, e.g. `PRS="1694 1737"`. Then cherry-pick them onto a new branch:

   ```bash
   if git switch -c "backport-$NEXT" "origin/release/$X_Y"; then
     SKIPPED=""
     for pr in $PRS; do
       sha=$(gh pr view "$pr" --repo roostorg/coop --json mergeCommit --jq .mergeCommit.oid)
       if git log "origin/release/$X_Y" --grep "cherry picked from commit $sha" --format=%h | grep -q .; then
         echo "#$pr is already backported"
         continue
       fi
       git cherry-pick -x "$sha" >/dev/null 2>&1 && echo "#$pr cherry-picked" || { git cherry-pick --abort; SKIPPED="$SKIPPED $pr"; }
     done
     echo "Backport these in their own PRs:$SKIPPED"
   fi
   ```

   The loop runs only if the branch is new: if `backport-$NEXT` exists from an earlier run, delete it (`git branch -D "backport-$NEXT"`) or rename it first. It skips PRs already cherry-picked to `release/x.y`. A cherry-pick that conflicts is undone and listed at the end, for its own PR (item 3).

   Expect conflicts: `main` has moved on since `x.y.0`, and a fix often edits lines that changes not being backported also touched. For example, a Docker image digest bump on top of an earlier, non-security bump of the same image; a lockfile whose neighbouring entries differ; or a runtime upgrade to a new major version, such as Node 24 to 26, where the branch needs the latest patch of its own major version instead. `gh pr view` gives the commit that a PR's squash merge put on `main`; a PR merged with **Rebase and merge** put each of its commits on `main`, and `gh pr view` gives only the last one, so backport it by hand.

   - If a fix adds or bumps a dependency, the backport takes that change with it, with the same specifier and version as `main`. Check its license and known CVEs as usual, and list the change under **Upgrade notes** if deployers need to know about it.
   - A release runs the workflow files at its tag, so also cherry-pick any fixes to the release workflows on `main`, such as `publish-docker.yaml`.

3. **Give each other backport its own PR.** A backport that doesn't map exactly to a `main` commit gets reviewed on its own:

   - one update split out of a Dependabot group (backport only the security update);
   - a lockfile regenerated with `pnpm update`;
   - a cherry-pick with conflicts resolved by hand; resolve `pnpm-lock.yaml` as in [Cherry-picking deterministically](#cherry-picking-deterministically);
   - a fix merged from a private fork (item 4).

4. **Backport a private-fork fix straight away.** It lands on `main` as one commit titled "Merge commit from fork", and the fix is public from that merge. Cherry-pick it in its own public backport PR, not bundled with other backports, resolving any conflicts as in a version reviewed privately in the fork, if there is one. Publish the release once it merges.

   - Title it `fix(<scope>): backport <sha> to release/x.y`: the commit's own title doesn't pass the PR title check. Say nothing about the vulnerability beyond its release note.
   - Write its release note in the PR's `## Release notes` section, linking only the advisory (see step 2).

5. **Open each backport PR against `release/x.y`.** `gh` defaults to `main`, so set the base:

   ```bash
   gh pr create --base "release/$X_Y"
   ```

   Fill in the PR template: name the PRs or commits it backports, and copy the lines of their `## Release notes` sections for the updates it backports into its own, including when the lockfile is regenerated. Add the section to a merged Dependabot PR first, as in step 2. Label it `security-update`, and `has-release-notes` if its section has notes.

   A hand backport of a `security-update` PR gets its own PR, never item 2's shared one. Push it as `backport/<n>-to-release/x.y`, so that the workflow recognizes it, and open the PR straight away; if a run opens the PR for the pushed branch first, edit that one. End its section with the `original-credit` line from the workflow's comment on the source PR, or write one in this form, with `[@<app>[bot]](https://github.com/apps/<app>)` in place of `[@<author>](https://github.com/<author>)` for a bot author such as Dependabot:

   ```markdown
   <!-- original-credit: [#<n>](https://github.com/roostorg/coop/pull/<n>) by [@<author>](https://github.com/<author>) -->
   ```

6. **Merge each backport PR with Rebase and merge, chosen by hand.** The workflow keeps adding fixes to its PR while it is open, so check its list again right before merging. Merge commits are disabled in this repository, and a squash merge uses the PR title with an empty body, which drops the `(cherry picked from commit …)` line that marks a commit as backported. Only the ruleset's bypass actors can merge, and GitHub doesn't stop them from squashing.

About `release/x.y`:

- A ruleset on `release/*` requires a PR for every change, lists rebase as the only merge method, requires the server, client, codegen, integration and E2E checks to pass, and blocks force pushes and branch deletion. Only its bypass actors can create or update the branch, and they can bypass every rule, including the merge method.
- It keeps the `CHANGELOG.md` of its `x.y.0` tag. Its release notes go only in the GitHub release: don't add entries to its `CHANGELOG.md`, and don't forward-port any to `main`.
- `@roostorg/coop-types` and `@roostorg/db-migrator` only publish from `main` (see step 4), so a fix in `types/` or `migrator/` reaches npm only through `main`. Publishing either package from `release/x.y` would move its npm `latest` backwards; the workflows do not support it, so ask a maintainer.

### Cherry-picking deterministically

Dependency updates usually conflict in `pnpm-lock.yaml`. Resolve them so the branch keeps its own versions of everything except the packages being fixed:

1. Take the branch's lockfile, `git checkout --ours pnpm-lock.yaml`, and its `package.json` versions for anything outside the fix.
2. Set the fixed packages to the same specifier and version as `main`, then run `pnpm install` to update the lockfile for them alone.
3. Run `pnpm install --frozen-lockfile`, and confirm that `pnpm install` leaves `pnpm-lock.yaml` unchanged (`git diff --exit-code pnpm-lock.yaml`).
4. Check that only the intended packages changed versions, and that none resolved to a version newer than `main`'s, e.g. `git diff "origin/release/$X_Y" -- pnpm-lock.yaml`.

For a fix that only changes `pnpm-lock.yaml`, regenerating on the branch is simpler than resolving the cherry-pick:

```bash
pnpm update -r <package>... --lockfile-only --no-save
```

`pnpm update <package>@<version>` fails for a transitive dependency, so run it without a version; it resolves the newest version that has cleared `minimumReleaseAge`, which can be newer than `main`'s. Confirm each package resolved to exactly `main`'s version. If it did not, add a temporary entry to `overrides` in `pnpm-workspace.yaml` pinning `main`'s version, run the update again, then remove the entry and confirm `pnpm install --frozen-lockfile` still passes. Then run steps 3 and 4 above, and end the commit message with `(cherry picked from commit <sha on main>)` by hand, as `git cherry-pick -x` would, so that [Finding a release's security fixes](#finding-a-releases-security-fixes) sees it as backported.

## 2. Write the release notes

Each fix's release note goes in its PR description's `## Release notes` section, one line per fix, in the formats from [`AGENTS.md`](https://github.com/roostorg/coop/blob/main/AGENTS.md#release-notes). Release Drafter collects these into the draft release for `main` and adds the PR and author links:

```markdown
## Release notes

- Prevent <impact> ([GHSA-xxxx-xxxx-xxxx](https://github.com/roostorg/coop/security/advisories/GHSA-xxxx-xxxx-xxxx))
- Update <package> to <x.y.z> to fix <issue> ([CVE-…](https://github.com/advisories/GHSA-…))
```

The release itself gets notes written from the [release notes template](#release-notes-template), using these entries as source material:

- The [Security backports](security-backports.md) workflow keeps a draft release for `x.y.z` targeting `release/x.y`. Release Drafter builds it from the `## Release notes` sections of the backport PRs merged to `release/x.y` since `x.y.(z-1)`, crediting each entry to its `main` PR and author, or to the backport PR for a private-fork fix, and regenerates it on every run. Copy its text into the notes file for step 3, which publishes this draft with the file's text; edits to the draft itself are lost when it is regenerated.
- Release Drafter only collects PRs with a `## Release notes` section, and Dependabot PRs have none. Add one to the merged Dependabot PR's description in the format above, so that its backport PR can copy it (step 1); Release Drafter's autolabeler adds `has-release-notes` and Release Drafter adds the entry to the draft release for `main`.
- A fix from a private fork has no PR in this repository, so its entry is written by hand and links only the advisory:

```markdown
- Prevent <impact> ([GHSA-xxxx-xxxx-xxxx](https://github.com/roostorg/coop/security/advisories/GHSA-xxxx-xxxx-xxxx))
```

If the fix touches `types/` or `migrator/`, bump `version` in `types/package.json` or `migrator/package.json` in the same PR; npm publishing is skipped when the version already exists.

## 3. Tag and publish the release

First check that `release/x.y` holds exactly the reviewed backports, whatever merge method was used: its tree must match the heads of the backport PRs merged since `$LAST`, merged together. The two lines it prints must match:

```bash
BACKPORT_PRS=$(gh pr list --repo roostorg/coop --state merged --base "release/$X_Y" --search "merged:>=$SINCE" --limit 200 --json number,mergedAt --jq 'sort_by(.mergedAt) | map(.number) | join(" ")')
REVIEWED=""
for pr in $BACKPORT_PRS; do
  git fetch -q origin "pull/$pr/head"
  head=$(git rev-parse FETCH_HEAD)
  if [ -z "$REVIEWED" ]; then
    REVIEWED=$head
  else
    REVIEWED=$(git commit-tree -p "$REVIEWED" -p "$head" -m reviewed "$(git merge-tree --write-tree "$REVIEWED" "$head")")
  fi
done
git fetch -q origin
echo "reviewed PRs: $(git rev-parse "$REVIEWED^{tree}")"
echo "release/$X_Y: $(git rev-parse "origin/release/$X_Y^{tree}")"
```

Then check that no draft release other than the workflow's draft for `release/x.y` uses the tag or title `x.y.z`; the draft release for `main` may name the next patch version:

```bash
gh release list --repo roostorg/coop --json tagName,name,isDraft
```

If the draft for `main` holds `x.y.z`, rename it immediately before publishing, and run `gh release list` again just before you publish: each PR merged to `main` reruns Release Drafter, which sets the name back. Because Release Drafter for `main` ignores releases that target `release/x.y`, the draft for `main` can keep naming `x.y.z` after you publish it; set its version when publishing it, as in [Creating a release](releases.md#creating-a-release). Then publish the workflow's draft with the notes file in one command, so that a workflow run can't replace the notes in between; the web UI's target defaults to `main`:

```bash
gh release edit "$NEXT" --repo roostorg/coop --draft=false --target "release/$X_Y" --title "Coop $NEXT" --notes-file notes.md
```

`--notes-file` publishes only the file's text, so check that it ends with the **Full Changelog** compare link from the template.

If `gh release edit` fails, for example with HTTP 500, check whether it published the release and created the tag before retrying:

```bash
gh release list --repo roostorg/coop --limit 3 --json tagName,isDraft
git ls-remote --tags origin "$NEXT"
```

Publishing the release triggers the following at once, so the notes must be final before you publish:

- `.github/workflows/publish-docker.yaml` on the `release` event, which pushes the `x.y.z`, `x.y` and commit SHA tags of each image, and moves `latest` only when `x.y.z` is the highest stable release tag.
- `.github/workflows/mdbook.yml` on the tag push, which adds the docs snapshot for the release.
- `.github/workflows/discord-bot.yml` on the `release` event, which announces the release on Discord.

`@roostorg/coop-types` and `@roostorg/db-migrator` are not published by a release; they publish only from pushes to `main` that change `types/` or `migrator/` (see step 4).

### Release notes template

```markdown
> [!IMPORTANT]
> **This release addresses <a security advisory | N security advisories>**: [GHSA-xxxx-xxxx-xxxx](https://github.com/roostorg/coop/security/advisories/GHSA-xxxx-xxxx-xxxx) (<Severity>, CVSS <n.n>). <Upgrade wording>. For security announcements, we encourage adopters to subscribe to the [security-announce@roost.tools mailing list](https://groups.google.com/a/roost.tools/g/security-announce).

<One paragraph per advisory: the affected component, the upstream CVE if any, the affected versions, and the fixed version.>

<The risk, in one or two sentences, without exploitation details.>

Thanks to @<reporter> for reporting <GHSA-xxxx-xxxx-xxxx>.

## Other security updates

- **<package>** <x.y.z> fixes [CVE-…](https://github.com/advisories/GHSA-…) (<Severity>) ([#123](https://github.com/roostorg/coop/pull/123))

## Upgrade notes

- Images: `ghcr.io/roostorg/coop-server:x.y.z`, `coop-worker:x.y.z`, `coop-client:x.y.z` and `coop-migrations:x.y.z`.

**Full Changelog**: https://github.com/roostorg/coop/compare/x.y.(z-1)...x.y.z
```

List every upstream advisory fixed by a dependency update that has no Coop advisory under **Other security updates**, without saying whether it affects Coop: reachability stays private (see [Before you start](#before-you-start)). A backport resolved by hand can change behavior beyond the fix; list any such change under **Upgrade notes**. Leave out sections that do not apply, and the thanks line for an advisory with no reporter. `<Upgrade wording>` is a one-sentence recommendation, e.g. "We recommend you upgrade."

## 4. Confirm artifacts published

- [ ] The **Publish Docker Images** run for the tag succeeded. If it failed and rerunning it doesn't help, run the workflow on the tag, which publishes the same image tags but attaches no SBOMs to the release:

  ```bash
  gh workflow run publish-docker.yaml --repo roostorg/coop --ref "$NEXT" -f version="$NEXT"
  ```

  Check that the four images exist:

  ```bash
  for image in coop-server coop-worker coop-client coop-migrations; do docker buildx imagetools inspect "ghcr.io/roostorg/$image:$NEXT" | head -3; done
  ```

  The run's tag list includes `latest` only if `x.y.z` is the highest stable release, and when it does, `x.y.z`, `x.y` and `latest` share one digest.

- [ ] The release has a `<image>-x.y.z.cdx.json` SBOM asset for each image, as in [Vulnerability scanning](vulnerability-scanning.md#sboms).
- [ ] The fix is inside `coop-server` and `coop-worker` at `x.y.z`, checked against the previous release `x.y.(z-1)` as a control, which should still show the old code or version. For a code fix, count the compiled files that still contain a string the fix removed (0 at `x.y.z`); for a dependency, read the installed version:

  ```bash
  for version in "$NEXT" "$LAST"; do docker run --rm --entrypoint sh "ghcr.io/roostorg/coop-server:$version" -c 'grep -rl "<removed string>" /app --include=*.js | grep -v node_modules | wc -l'; done
  for version in "$NEXT" "$LAST"; do docker run --rm --entrypoint sh "ghcr.io/roostorg/coop-server:$version" -c 'find /app -path "*/node_modules/<package>/package.json" -exec grep -H "\"version\"" {} +'; done
  ```

- [ ] If a shipped dependency or base image was fixed, the new images no longer contain the vulnerable version, using the image scan or SBOM attached to the release where available.
- [ ] If `types/` or `migrator/` changed, the **Publish Packages** run on `main` succeeded and `pnpm view @roostorg/coop-types version` or `pnpm view @roostorg/db-migrator version` shows the new version.

## 5. Publish the advisory

Publish each Coop advisory after the release, so that its patched version exists.

### Advisory template

- **Title:** `<Impact> via <vector>`, with the upstream package in parentheses for a dependency, e.g. `Denial of service via malformed request bodies (<package>)`.
- **Affected product:** ecosystem left empty, package `@roostorg/coop`, affected versions `< x.y.z` (narrower if older versions are not affected), patched versions `x.y.z`. Set these and the severity in the draft before step 3; a draft can be saved with them blank.
- **Severity:** CVSS scored for how Coop uses the affected code.
- **Description**: don't describe related components the release does not fix; if one needs its own fix, give it its own advisory. Use these sections:
  - `### Summary`: one or two sentences.
  - `### Details`: the affected component and why Coop is affected.
  - `### Proof of concept`: the steps in prose. No exploit code.
  - `### Impact`: who can exploit it and what they get.
  - `### Patches`: the fixed version and the fixing change.
  - `### Workarounds`: mitigations for deployments that cannot upgrade yet, or "None".
  - `### References`: the upstream advisory and CVE, the release, and the fix.

### CVEs

- Request a CVE for a vulnerability in Coop's own code. For an upstream dependency issue, reference the upstream CVE instead of requesting a new one.
- Requesting a CVE sends the advisory's content to GitHub for review, so request it from the draft advisory only once the draft passes the content checks in [Before publishing](#before-publishing), and before publishing it. GitHub usually reviews requests within 72 hours. Requesting does not make the advisory public, and GitHub publishes the CVE when the advisory is published. GitHub does not document requesting a CVE after publication, so request it while the advisory is a draft.
- Don't hold the release, the advisory or the announcement for the CVE. If it is assigned after publication, edit the GitHub release notes to add it next to the advisory. The email links the advisory page, which shows the CVE, so it need not be resent.

### Before publishing

- [ ] The description is rewritten in the template's form, including References; a reporter's draft is source material, not the published text.
- [ ] Affected and patched versions match the release.
- [ ] Severity and CVSS score are consistent with the Impact section, and the CWE is set.
- [ ] Credits are listed and every credited person has accepted.
- [ ] Then, for a vulnerability in Coop's own code, a CVE is requested from the draft (see [CVEs](#cves)).
- [ ] The release notes link the advisory.

## 6. Notify

### security-announce@roost.tools

Post to [security-announce@roost.tools](https://groups.google.com/a/roost.tools/g/security-announce) once the release and its advisories are published. A sent email cannot be corrected, so keep it to the facts in the template below. Workarounds, impact details and upgrade caveats go in the release notes and the advisory, which can be edited.

### Email template

```text
Subject: Security advisory for Coop: User action required

This is a security advisory for vulnerabilities discovered in the Coop project. Patches have been applied in the latest Coop release, version x.y.z. <Upgrade wording>.

The following vulnerabilities affect versions earlier than x.y.z:

* [GHSA-xxxx-xxxx-xxxx](https://github.com/roostorg/coop/security/advisories/GHSA-xxxx-xxxx-xxxx) (<Severity>, CVSS <n.n>)

Release notes: https://github.com/roostorg/coop/releases/tag/x.y.z
```

Keep the email to these lines, with one bullet per advisory: no workarounds or impact details, and no remediation beyond the upgrade recommendation. `<Upgrade wording>` is as in step 3.

## 7. Check the draft release for `main`

Release Drafter regenerates the draft release for `main` whenever a PR to `main` is merged or a merged PR's description is edited, listing PRs labelled `security-update` under **Security**. It considers only drafts and releases that target `main` (`filter-by-commitish`), so the draft keeps listing fixes that shipped in `x.y.z`. Because it regenerates, it also restores entries removed by hand. Remove them when publishing the next release from `main`.

## Checklist

- [ ] Every vulnerability in the release triaged privately; Coop advisories drafted
- [ ] Fixes backported to `release/x.y`; cherry-picks leave the lockfile unchanged under `pnpm install`
- [ ] Release notes written, in each fix PR and for the release
- [ ] Release `x.y.z` published from `release/x.y`
- [ ] Images (and npm packages, if changed) confirmed published
- [ ] Advisories published after the pre-publish checks
- [ ] security-announce posted
