# Supply-chain security

CI controls from F1.12 for this repository. The workflow is `.github/workflows/supply-chain.yml`.

**Status: built, not yet run on GitHub Actions.** Each tool was run locally and the decision scripts have unit
tests. Until the first green run on GitHub this is not "done". The agent crate (`agent/`) could not be built
locally because the host lacks `libelf` headers, so the Rust dependency update below was checked with
`cargo metadata --locked` and `cargo check -p reqwest` only.

## Controls

| Control | What it does | Blocks | Where |
|---|---|---|---|
| Actions pinned by SHA | Every external `uses:` carries the 40-character commit SHA and the version in a comment | Review | `ci.yml`, `supply-chain.yml` |
| Least privilege | `permissions: {}` at workflow level, `contents: read` per job, `persist-credentials: false` on checkout. Only `sbom-release` has `contents: write` | Review | both workflows |
| `npm audit` | High and critical advisories in `package-lock.json`, dev dependencies included | Yes | job `npm-audit` |
| `cargo audit` | RustSec vulnerabilities in `agent/Cargo.lock`. Warnings (unmaintained, unsound) are printed, not gated | Yes | job `cargo-audit` |
| Secret scan | gitleaks over the full history and the working tree, with `.gitleaks.toml` | Yes | job `secrets` |
| Licenses | Lockfile licenses against `.github/license-allowlist.txt` | Yes | job `licenses` |
| DCO | `Signed-off-by` on every commit of a pull request | Yes (PRs only) | job `dco`, `scripts/check-dco.sh` |
| SBOM | CycloneDX JSON from `syft`, uploaded as a run artifact and attached to each published release | n/a | jobs `sbom`, `sbom-release` |
| Expiring exceptions | A finding is tolerated only by an entry naming its id, reason, owner and expiry date | Yes | `.github/security-exceptions.yml`, `scripts/vuln_gate.py` |
| Dependabot | Weekly update PRs for actions, npm, cargo (`agent/`), terraform and `agent/Dockerfile.agent` | No | `.github/dependabot.yml` |

The workflow runs on pull requests to `main`, pushes to `main`, Mondays 06:29 UTC (new advisories without a code
change), published releases and manual dispatch. It does not use `pull_request_target`.

## The old secret scan scanned nothing

`.gitleaks.toml` had an `[allowlist]` but no `[extend] useDefault = true`. Without it gitleaks runs with no rules.
A seeded AWS key in `src/` was not reported with the old file (checked on 2026-12-09). The file now enables the
default rules, drops the whole-directory allowlist entries (`docs/`, `integrations/`, `.kiro/`) and allowlists only
three fake test keys, each by file and exact value. The `secrets-scan` job in `ci.yml` (unpinned
`gitleaks-action@v2`) moved here as "Secret scan (gitleaks)" with a pinned, checksum-verified binary. If branch
protection requires `secrets-scan`, change it to the new job name.

## Known findings at the time of writing

`.github/security-exceptions.yml` lists 37 npm advisories (high and critical) found on `main`, grouped by how they
are fixed, all expiring 2027-01-31:

- Production, needs a major upgrade: `next` 14.x (12 advisories, 3 critical) and `zod` 3.x.
- Dev tooling, needs a major upgrade: `vitest` 1.x with `vite` and `tinypool`.
- Fixable now with `npm audit fix` (no major bump), including `next-auth` (critical, production): deferred only
  because open PR #9 edits `package-lock.json` and `package.json`. Run `npm audit fix` after #9 merges and delete
  the matching entries.

`agent/Cargo.lock` had 18 RustSec vulnerabilities (quinn-proto, quinn-udp, rustls, rustls-webpki, webpki-roots,
serde_json, url). All were fixed with `cargo update`, so the cargo exception list is empty.

## Tool versions

Versions and checksums are at the top of `supply-chain.yml`. Change a version and its checksum together.
gitleaks, syft and cargo-audit are release binaries verified by SHA-256 with `scripts/install-verified.sh`.
gitleaks and syft hashes match the upstream `checksums.txt`. RustSec publishes no checksum file for cargo-audit,
so its hash was taken from the release asset itself (trust on first use). Nothing is piped into a shell.

## Updating action SHAs

1. `git ls-remote https://github.com/OWNER/ACTION refs/tags/vX.Y.Z "refs/tags/vX.Y.Z^{}"`
2. Use the `^{}` line when it exists (annotated tag), otherwise the single line.
3. Write `uses: OWNER/ACTION@<sha40> # vX.Y.Z`. Dependabot normally does this.

Check: `grep -rn 'uses:' .github/workflows | grep -vE '@[0-9a-f]{40} # '` prints nothing.
`terraform-guard.yml` arrives with PR #9 and is not pinned yet. Pin it when that PR merges.

## Exceptions

`.github/security-exceptions.yml` is the only way to tolerate a finding. One entry per id and tool, no wildcards,
`expires` at most 90 days ahead. An expired entry fails the job even if the finding is gone. Delete an entry as
soon as the fix lands (the gate warns when an entry matches nothing).

## What this does not cover

- No Terraform or image scanning (Trivy, tfsec, checkov). Dependabot only watches provider and base-image versions.
- No artifact signing or SLSA provenance. The SBOM is not signed.
- `npm audit` and `cargo audit` see known advisories only. Malicious new releases are not detected.
- The Rust agent is not built or tested in CI at all (no Rust job exists). Only its lockfile is audited.
- DCO checks that the trailer matches the author or committer email. It does not verify identity.
- License data comes from the lockfile. `busboy` and `streamsearch` have no license field there and are overridden
  to MIT in the allowlist file after checking their `package.json`. Rust crate licenses are not checked.
