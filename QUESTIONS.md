# Open questions

Questions from the hygiene pass of 2026-12-26 that only Mia can answer. "Go on all" answers yes to 1–5. An answered question leaves this file, and the file goes when it is empty.

## 1. Merge the faster CI (#551)?

[#551](https://github.com/mia-cx/ditherette/pull/551) splits the engine job into parts that run side by side, and stops a label from restarting a run. CI on an engine change takes 235 s instead of 433 s, and a website-only job 97 s instead of 238 s. All its checks pass and no review thread is open.

It waits because CI changes are high risk. Until it merges, every PR that gets a label starts CI twice.

**Recommended:** yes.

## 2. Delete about 25,300 lines nothing uses?

Eight readers looked for unused code, and three separate checkers tried to prove each find wrong. These survived. Each group becomes its own PR, takes its tests along, and merges when green.

| Group                                                   | Lines | Risk        |
| ------------------------------------------------------- | ----: | ----------- |
| The first Wasm prototype, `crates/ditherette-wasm-old`  | 9,045 | low         |
| Unused UI components and page code, plus 5 npm packages | 7,185 | low         |
| Rust and GPU code that production never calls           | 3,115 | half medium |
| Finished benchmark experiments                          | 2,842 | low         |
| The tiling-sweep benchmark                              | 1,603 | medium      |
| Unused scripts and workflow parts                       |   887 | low         |
| Unused parts of the site library and npm package        |   598 | half medium |

The tiling-sweep benchmark sounds like something the planned worker and tile tuning (#448) needs. The checker found that it doesn't.

**Recommended:** yes to all. You can also name the groups to keep.

## 3. Also delete five unused UI components that `SPEC.md` recommends?

Nothing uses the table, tabs, tooltip, resizable and sonner folders in `src/lib/components/ui`: 511 lines and 3 npm packages (paneforge, svelte-sonner, mode-watcher). They are separate from question 2 because `SPEC.md` still tells people to build with them, so the spec would change too. Each can be added back with one shadcn-svelte command.

**Recommended:** yes.

## 4. Close six issues and combine eight Dependabot PRs?

Each issue gets a comment with the reason:

- #359, npm release holds: done. The hold is cleared and 1.0.3 is on npm.
- #360, Lanczos resize in Firefox: too small. It is about 7 ms slower than the JavaScript version, and every fix tried so far was rejected.
- #365, GPU effects across browsers: #366 already asks for it.
- #394, PNG export timing: #367 already asks for it. Its details move there first.
- #395, frozen-file check race: too small. It needs a hostile process already inside the CI job.
- #490, Rust and GitHub Actions updates: replaced by the newer Dependabot PRs.

The eight PRs (#527, #528, #529, #536, #537, #538, #539, #540) become one tested PR, and close once it merges. Merging #528 without #529 would break the next release.

**Recommended:** yes.

## 5. Stop `rm` and `cp` asking for confirmation on Hephaestus?

The oh-my-zsh aliases make both commands ask first, and that hangs agents: one command stalled for 240 s. `~/.zshrc` already turns this off for `mv`. The change adds `cp` and `rm` to that line, so your own terminal stops asking too.

**Recommended:** yes, unless you rely on the prompts.

## 6. Add three more tools to the nightly NAS copy of agent transcripts?

The copy misses Devin (5.1 GB), Hermes (1.1 GB) and Cursor on Pegasus (0.6 GB). Nothing deletes them today, but each exists on one disk only.

**Recommended:** yes.

## 7. Build the axis switch for the non-square dither patterns next?

You promised it on Discord along with image stretching, which is merged. It would turn the 3×1, 4×1, 4×2 and 5×3 patterns on their side, so 3×1 becomes 1×3. Nothing is started.

**Recommended:** yes, after the hygiene work.
