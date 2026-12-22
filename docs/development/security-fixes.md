# Fixing a security vulnerability

How to fix a vulnerability on `main` before it is released. Releasing the fix is covered in [Security releases](security-releases.md).

## Undisclosed vulnerability: private fork

Use this path for a vulnerability in Coop's own code, or any issue not yet public.

1. If you will open the second PR in item 4, create `release/x.y` first if it does not exist (see [Backport to `release/x.y`](security-releases.md#1-backport-to-releasexy)), so the fork includes it.
2. In the draft advisory, select **Start a temporary private fork**. Fine-grained personal access tokens cannot reach the fork, even with it added to the token. Use a short-lived classic token with the `repo` and `workflow` scopes, and revoke it once the PR is merged.
3. Bring the fork's `main` up to date. Its branches are a snapshot from when the fork was created, and **Sync fork** does not work on advisory forks, so push the upstream commit to it as a fast-forward, without force:

   ```bash
   git push https://github.com/roostorg/<fork>.git <upstream sha>:refs/heads/main
   ```

   Do the same for `release/x.y` if you open the second PR in item 4. The push is rejected without the `workflow` scope if the new commits change `.github/workflows/`.

4. Clone the fork and open a PR against its `main` with the fix and a regression test. If the fix does not cherry-pick cleanly to `release/x.y`, you can have the resolved version reviewed privately as a second PR against the fork's `release/x.y`, kept in sync with the first. Only the `main` PR is merged from the advisory, so before merging, export the other with `git format-patch` for the backport.
5. GitHub Actions does not run in temporary private forks. Run the [CI checks](https://github.com/roostorg/coop/blob/main/AGENTS.md#ci) locally and record the results in the PR. The required checks stay at "Expected — Waiting for status to be reported", so merging needs a branch protection bypass.
6. Before merging, update the fork's branches again as in item 3, rebase each PR onto its branch, and rerun the local CI checks. The fork checks mergeability against its own stale branch, so a PR it shows as mergeable can still conflict upstream. Force-pushing the rebase does not dismiss existing approvals, so ask for a new review.
7. Copy anything you need from the fork PR, such as review comments and CI results, into the draft advisory. GitHub deletes the fork when the PR is merged.
8. Once the PR is reviewed, select **Merge pull request** in the advisory. The fix is public from this point, so backport it straight away, as in the private-fork bullet of [Backport to `release/x.y`](security-releases.md#1-backport-to-releasexy), and publish the release once the backport merges.
9. The merge lands as one squashed commit titled "Merge commit from fork", with the PR's title only in the commit body, so `git log --oneline` does not show it as a security fix. Whoever merges it tells the release owner the commit SHA.

## Public upstream CVE: normal PR

Use this path when the vulnerability is already public, e.g. a CVE in a dependency or base image. Open a normal PR against `main` that bumps the dependency or pin, with a `fix` title (e.g. `fix(deps): update <package> to <x.y.z>`) and its release note in the PR description's `## Release notes` section, in the format from [Write the release notes](security-releases.md#2-write-the-release-notes), and label it `security-update`. The PR can name the upstream CVE, but not Coop-specific reachability or exploitability details.

If Dependabot has already opened the bump, use its PR, and add a `## Release notes` section to its description, as above, once it merges.
