# Releases

Add a changeset with `pnpm changeset` for each release-worthy change. Changesets manages package versions and changelogs. Main deploys to staging; each merged Changesets release deploys to production.

## Website delivery

Both environments deploy through [website-deploy.yml](../.github/workflows/website-deploy.yml). It checks out the exact SHA, builds the website, applies that environment's D1 migrations, then deploys with Wrangler's matching environment. Each environment has its own concurrency group, and every candidate waits its turn in it, so an older rerun cannot cancel a newer pending deploy. Running deployments finish without cancellation. Each candidate checks its freshness before building and again immediately before migrations. A failed migration stops the deploy.

- **Staging**: [CI](../.github/workflows/ci.yml) deploys every push to `main`, and manual CI runs on `main`, to https://staging.ditherette.mia.cx once `CI result` passes. PR events, forks and other branches cannot deploy. A commit that is no longer current main fails without touching staging.
- **Production**: [release.yml](../.github/workflows/release.yml) deploys the merge of `changeset-release/main` to https://ditherette.mia.cx. The release must pass [release validation](../.github/workflows/release-validation.yml), either fresh or reused from the release PR when the trees match. This includes package conformance, website types and tests, a production build, and browser tests. Failed or cancelled validation cannot authorize delivery. The job requires main to still carry the same website and npm versions, so only a newer release supersedes it. Ordinary main commits after a release do not.

Production deploys whenever a release merges, including website-only releases and releases whose npm publication is held. Deployments identify their source commit in GitHub's `staging` and `production` deployment history.

## npm releases

On main, [release.yml](../.github/workflows/release.yml) opens or updates `changeset-release/main`. Merging that PR authorizes only the package versions it increases. A website-only release leaves npm unchanged. Changesets patches the website consumer when its npm dependency changes, while keeping separate version numbers.

The merged release runs fresh conformance unless successful release-PR validation covers the identical tree. npm publication builds and tests its exact archive, verifies source identity, size limits, and recorded release holds, then publishes through OIDC. Successful publication creates the npm version tag and GitHub release.

Ordinary pushes, tags, unrelated PR merges, and unchanged npm versions cannot publish to npm. Unconsumed changesets defer their affected npm release until the next release PR. Temporary Actions artifacts retain verification evidence.

Release planning runs for every push without a shared queue. Release-PR updates and npm publication are serialized separately. PR updates read the latest main; superseded npm versions fail their version check.

## First-release setup

- Allow GitHub Actions to create pull requests in repository settings. Changesets uses the built-in `GITHUB_TOKEN`, so release PRs come from `github-actions[bot]`. Use **Approve workflows** on the release PR to start its checks. Release validation has no separate environment approval.
- The org-level `CLOUDFLARE_API_TOKEN` deploys both environments. It needs Workers Scripts and D1 edit access, plus Workers Routes edit on `mia.cx` so Wrangler can attach each environment's custom domain. The `production` GitHub environment only accepts `main`; Actions creates `staging` on its first deploy.
- Configure the `npm-publish` GitHub environment and npm trusted publishing for `mia-cx/ditherette`, calling workflow `release.yml`. The npm publisher's environment field is optional; if set, use `npm-publish`. npm validates the calling workflow when a reusable workflow publishes. No npm token is stored in this pipeline.
- The first candidate uses an approved local npm bootstrap without provenance because trusted publishing needs the package to exist first. Build and verify the exact archive before publishing it under `rc`. Configure trusted publishing before an ordinary release.
- `packages/ditherette/release-policy.json` records the reviewed package size and any release holds. Its baseline is the measured 1.0.2 archive, and the 10% size-growth gate stays in place. Publication fails while any hold is recorded.

## Release candidates

The first npm candidate is `0.1.0-rc.0`, published only under `rc`. npm candidate publication does not deploy the website. The stable Changesets workflow refuses automatic npm publication while the npm version is an RC. Promotion to the corresponding ordinary version is supported.

The first candidate's reviewed package baseline is 1,358,336 raw bytes, 467,608 gzip bytes, and 315,843 brotli bytes. This is 14.1%, 14.6%, and 13.8% above the earlier baseline after the performance work. The scalar Wasm is 447,703 raw bytes; the optional threaded Wasm is 625,739 raw bytes. Future builds retain the 10% growth gate against this reviewed baseline.

The RC scope is scalar processing by default, with optional threads experimental. The retained WebKit threaded-cleanup limitation remains documented. Ordinary releases record no hold for it. The first candidate's one-time local publication omits provenance with Mia's approval; ordinary publication still requires it.

## Website retries

For a failed staging deployment, rerun the failed CI jobs, or start **CI** on `main` after a workflow fix: `gh workflow run ci.yml --ref main`. An old CI rerun cannot deploy after main advances.

For a failed production deployment, rerun the failed jobs of the release merge's **Release** run. A newer release replaces it instead. `retry_release_commit` never deploys the website. To roll production back, revert on main and merge a new release.

D1 migrations run before every deploy. If migrations fail, deployment stops. A retry applies outstanding migrations before deploying again.

## npm retries

Rerun the original failed workflow when its workflow definition needs no changes. After a workflow fix, start **Release** on `main` with `retry_release_commit` set to the original release merge's full commit SHA. This uses the updated workflow while building the named release source.

Each npm release checks that main still has the same npm version before publication. A superseded version fails. npm reruns skip publication only when registry integrity matches the exact tested archive; mismatches and registry errors fail.

`retry_release_commit` retries npm publication only. Source, package/crate version, provenance, size checks and recorded release holds still apply.

The [Changesets action documentation](https://github.com/changesets/action/tree/ae32849d5ba541f9ae29e40e22a623bc13562f51) defines the pinned v2 inputs. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) documents workflow identity and initial setup.
