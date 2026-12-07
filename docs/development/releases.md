# Releases

Coop follows a lightweight release process so downstream users can depend on version tags (e.g. `1.0.1`) instead of commit hashes. The process may evolve as project usage grows. There is currently no fixed release cadence; generally, releases are made when:

- Downstream users need an updated stable version tag,
- Meaningful changes have accumulated and CI is green, and/or
- A [security advisory](https://github.com/roostorg/coop/security/) is addressed

We do not currently backport changes to or release patches for versions other than the latest.

## Versioning

Coop uses [Semantic Versioning (SemVer)](https://semver.org/) following the MAJOR.MINOR.PATCH version format. In brief:

- **Patch releases** (x.y.**Z**): backward-compatible fixes or small improvements
- **Minor releases** (x.**Y**.z): new functionality or substantial improvements; changes to public API are backward-compatible
- **Major releases** (**X**.y.z): backward-incompatible changes to public API, or major feature or user interface overhauls

## Creating a release

Before cutting a release, ensure:

- [ ] **CI is passing** for the `main` branch
- [ ] **You understand the correct version** according to SemVer
- [ ] **The draft release notes include all notable changes**
- [ ] **Security advisories fixed in this release** have their patched version set to `x.y.z` and are linked from their release notes

Then:

1. Open the draft in **GitHub → Releases** and review its notes. Release Drafter's proposed version is a suggestion; choose the correct version according to SemVer. Leave the tag, title and target as they are: step 2 sets the tag and title.
2. In **Actions → Publish Docker Images → Run workflow**, run the workflow from `main` with **release** set to `x.y.z` (no `v` prefix). It builds the images from the head of `main`, sets the draft's tag to `x.y.z` and its title to `Coop x.y.z`, and attaches a CycloneDX SBOM for each image.
3. Check that the draft's tag is `x.y.z` and it has exactly four `.cdx.json` assets, all named for `x.y.z`. Don't edit the tag from here on, and don't merge anything to `main` until the release is published: publishing would then tag a different commit, so the merge's **Draft release notes** run removes the SBOMs, and that run can start several minutes after the merge. If something was merged, or **Draft release notes** ran for any other reason, wait for it to finish and run step 2 again.
4. Check **Create a discussion for this release** for at least major and minor releases.
5. **Publish** the release.
6. Confirm the **Publish Docker Images** workflow succeeds and the version-tagged images exist. It tags the images built in step 2 instead of rebuilding them.

### If publishing fails

Re-running a failed job that tags or scans images is safe. If the workflow stops with "Nothing was tagged", the release is published without version-tagged images, and re-running hits the same check. Usually something was merged or the draft's tag changed after step 2. Build and tag the images from the release's tag instead: in **Actions → Publish Docker Images → Run workflow**, pick the tag `x.y.z` and set **version** to `x.y.z`. The release's attached SBOMs then describe images that `x.y.z` doesn't point to, because releases can't be changed once published. Note that in the release notes, and use the images' SBOM attestations (see [SBOMs](vulnerability-scanning.md#sboms)), which match.

Publishing a release triggers automations:

- **Docker images**: adds the version tags to the `coop-server`, `coop-worker`, `coop-client`, and `coop-migrations` images built in step 2, each with SBOM and provenance attestations. A release published without step 2 has its images built at that point and has no SBOMs attached; its images still carry their SBOM attestations.
- **SBOMs**: the linux/amd64 CycloneDX SBOMs attached in step 2 (`<image>-x.y.z.cdx.json`) stay on the release; each image also carries its SBOM as a signed attestation
- **Image scans**: scans each image with Trivy and reports findings to code scanning, which is visible only to maintainers; findings never block publishing. See [Vulnerability scanning](vulnerability-scanning.md)
- **Docs**: adds a folder for the release to the [index](https://roostorg.github.io/coop/) with a snapshot of the docs

`@roostorg/coop-types` and `@roostorg/db-migrator` are not released this way; they publish to npm from `main` whenever `types/**` or `migrator/**` changes.
