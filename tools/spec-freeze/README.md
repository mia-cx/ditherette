# Frozen reference

`checkpoint.json` names the complete S17 reference at commit
`cef2b60a635fd43c3b8e7cb880b5c92fe77d640b`. Its content identity survives rebases.
The checkpoint is recorded, never recalculated from a PR parent.
The retention branch `reference/ditherette-v1` keeps that named commit reachable
through implementation-stack rebases. Its mutable tip is not a source of trust;
validation uses the recorded full SHA and content digest.

The top-level checkpoint keeps the original 106-file digest
`17ba3be371e8491de2cb3faf51aef474868fd93391f8c77850a755b92cddbebe`.
Its amendment records seven exact additions or replacements from merged S03,
S11, and S14 fixes. The resulting 110-file closure has digest
`a5f90b9b3b864c4826748646818bbe1c903de958811f4c5af3345082cf5ad47d`.
Validation checks the original inventory, each recorded before/after entry, and
the amended digest. An unrelated downstream file cannot enter the closure.

## Reference extensions

Later reference domains, such as `src/spec/effects`, enter through ordered
`extensions` records. Each record lists exact additions and replacements plus the
resulting closure digest. An extension may add files, replace files added by an
earlier extension, and replace `src/spec/mod.rs` to register its modules. That
replacement must equal the v1 bytes plus `pub mod <name>;` lines for names v1
does not use, so it cannot reroute a v1 module. An extension cannot change or
delete any other v1 file. Validation therefore still returns
the amended v1 identity, and v1 conformance artifacts stay valid.

Record a reviewed domain with `node tools/spec-freeze/extend.mjs <name> <summary>`.
The resulting checkpoint edit is a policy change. The trusted-base check fails
until a maintainer approves it, as described in [Maintainer approval](#maintainer-approval).

## Shared dependency audit

The frozen closure includes every file under `src/spec` and `src/image` in
`crates/ditherette-wasm`, plus `examples/generate_blue_noise.rs`.

| Shared image files                          | Observable behavior protected                                                 |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| `dimensions.rs`, `stride.rs`, `validate.rs` | Dimension validation, overflow handling, exact buffer lengths, row addressing |
| `formats.rs`, `pixel.rs`                    | Channel counts, indices, storage types and defaults                           |
| `view.rs`, `owned.rs`                       | Pixel access, initialized allocations, strides, owned results                 |
| `contracts.rs`                              | Palette parsing, transparency, warning codes, result metadata                 |
| `mod.rs`, `rgba8.rs`                        | Shared exports and packed RGBA layout helpers                                 |

These files contain storage behavior, not color or matching algorithms. Both
families may use them, but neither may add semantic code beneath a shared helper.
Freezing the small image tree prevents an apparently infrastructural edit from
changing oracle results. New production storage belongs outside this frozen tree.

The full mode, kernel, control, adapter, and export inventory is frozen at
`src/spec/contract/inventory.md`. Blue-noise provenance includes its readable
generator, launcher, rank tile, analysis JSON, and specification.

## Reference build inputs

Reference code uses standard Rust, Serde derives, `serde_json`, and SHA-256 from
`sha2`. Their versions may move like any other dependency, without approval.
The freeze guards the reference source, not the libraries it builds against.
The guard still requires that every reference dependency and every resolved
procedural macro, with their transitive dependencies, comes from crates.io with
a lockfile checksum. A local or git crate could otherwise inject code that no
frozen file shows. Attribute names alone do not identify the macro behind an
imported alias.

Reference validation uses Rust 1.97.0, matching the pinned root toolchain and S02
package build. The guard also verifies the compiler commit and LLVM version.
The S06 benchmark provenance build script is unrelated to reference compilation
and remains allowed.

## Conformance identity

`checkpoint.json` retains the original identity and exposes the exact amended
identity returned by current validation. Both records contain `state: "frozen"`,
the full source revision, and the content artifact digest. The amended identity
also names the original artifact it changes. A conformance client may use S05
`ReferenceState::Frozen` only after validating this checkout against that record.
Registration alone does not prove a checkout is frozen. Existing pre-freeze/control
experiments remain pre-freeze; this does not promote them or any production candidate.

## Validation boundary

Run `node tools/spec-freeze/guard.mjs` for a local check. It verifies content,
compiler, actual core/benchmark dependency resolution, Rust syntax, and independent
native/Wasm compilation. The syntax check visits inactive `cfg` branches too.
The reference and production compile separately with their own modules plus the
frozen image tree. Production remains pure Rust; Wasm/JS adapters stay in `wasm`.
Neither semantic family may call back through `wasm` or `bench_subjects`.

Source redirection (`#[path]`, `include*`), environment-based source injection,
symlinks along guarded paths, and escaping macro definitions
(`macro_export`, `macro_use`) are forbidden.
Local macros and ordinary optimization attributes remain available. Rust, not a
custom resolver, handles imported aliases and helper dependencies. The real crate
root retains its audited module set, public module visibility, and explicit adapter reexports.
Root reexports accept only their exact audited feature gates and literal doc
strings, so procedural attributes cannot inject code outside isolated roots.
Semantic modules cannot declare foreign blocks or symbol-linking attributes.
Type-checking alone cannot prove where an external symbol resolves. Wasm adapter
imports remain allowed at the boundary, including `wasm-bindgen` extern blocks.
Explicit `no_mangle`, `export_name`, `link_name`, and `link` attributes are forbidden throughout source,
including adapters, because they can interpose native arithmetic symbols.
Raw identifier spellings receive the same checks. Wasm binding imports need none
of these explicit symbol attributes. Inline, global, and naked assembly macros
also require a reviewed policy change.
Adapters accept audited procedural attributes and derives; new expanders require
policy review. `wasm.rs` and its submodules may call production, never spec or
benchmark subjects. Benchmark adapters retain their two-family comparison role.
Macros that generate attributes require policy review because they can hide a
module path behind substituted tokens.

The two real Cargo manifests retain their approved profiles. Core release uses
`opt-level = "s"`; benchmark release uses Cargo's defaults. Inherited debug
overflow checks and release wrapping remain distinct, as specified by the legacy
diagnostic adapters. Candidate flags, wrappers, build scripts, patches, or Cargo
configuration cannot become hidden inputs to the validation compiler.

The guard policy is separate from the frozen reference. A new production
dependency, module-root arrangement, or source-generation mechanism may require a
policy extension. Review that extension explicitly against a trusted policy
checkout while keeping the checkpoint bytes unchanged. It cannot authorize a
reference edit or select a replacement digest through an ordinary candidate PR.

## CI trust and bootstrap

The read-only `pull_request` workflow checks out the exact base SHA separately.
It executes the base's guard and reads the base's checkpoint against candidate
files. That guard rejects candidate changes to its executable policy, checkpoint,
syntax checker source and manifest, or tests. Lockfiles, including the syntax
checker's, the crate manifests and the workflow file may change without
approval, so dependency and action updates pass. The syntax manifest uses
compatible version ranges and Dependabot updates only its lockfile, so a major
version bump of the checker's parser still needs approval. The isolated
reference builds use the exact versions in the core lockfile. A candidate cannot bless changed spec bytes
by updating hashes or moving its parent. Audit prose may change independently.

S18 itself has no base policy. Its one bootstrap exception requires the exact
validated S17 base SHA and reports that human review is required. It runs the new
policy as a test, not as an independent proof that the policy is trustworthy.
Subsequent bases missing the policy fail closed. No privileged
`pull_request_target` job executes candidate code.

## Maintainer approval

A reviewed policy change, such as an extension record, passes once a maintainer
approves its exact digest. The failing check prints the comment to post:

```text
/approve-freeze sha256:<policy digest>
```

A comment counts only when its whole body is the approval line and its author has the
admin or maintain role on this repository. Organization membership alone is not enough.
The digest covers the candidate's policy files, checkpoint, syntax checker source
and manifest, and tests. Any later edit to those files changes the digest and needs a
fresh approval. Re-run the `Frozen reference` check after commenting.

With an approved digest, the trusted base guard reads the candidate's checkpoint
instead of its own. The base guard still does the checking,
so the candidate's code never judges itself.

The PR that introduces this approval path cannot approve itself: its base guard
has no `--approved` option. It merges once with a failing check, on a
maintainer's decision.

Repository administrators must require the `Frozen reference` check and protect
workflow/policy changes. An ordinary PR workflow cannot stop its own deletion or
replacement with a same-named no-op check. The trusted-base comparison detects
such edits only when the trusted checker actually runs. This implementation does
not configure repository rules, activate default-branch workflows, or claim that
an unmerged stack has those protections enabled.

To validate a candidate with a trusted checkout locally:

```sh
node /absolute/trusted/tools/spec-freeze/guard.mjs --root /absolute/candidate --trusted-root /absolute/trusted
```

The checker uses installed Rust 1.97.0 and rejects host/repository Cargo config
files that could redirect its compiler. Cargo's downloaded registry and compiler
binaries remain trusted build infrastructure. A matching source checkpoint is
not a claim about an arbitrary binary built elsewhere with different flags.
Fresh conformance/performance artifacts must retain their actual build identity.

Run `node --test tools/spec-freeze/guard.test.mjs` to exercise temporary mutations.
Each fixture cleans up in `finally` and rechecks the original frozen content.
The JSON feature fixture updates only temporary lockfiles and may download its
additional registry dependencies. It never runs a benchmark.
