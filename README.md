# Ditherette

<a href="https://0rwx.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://0rwx.com/static/AI-W-dark.svg">
    <img alt="AI:W" src="https://0rwx.com/static/AI-W-light.svg" height="48">
  </picture>
</a>

An image studio for dithering, in your browser. Try it at [ditherette.mia.cx](https://ditherette.mia.cx).

![The Ditherette editor, with the original beside its dithered output and panels for the algorithm and palette](https://raw.githubusercontent.com/mia-cx/mia-cx/main/vaults/work/ditherette-editor.webp)

I built it to make templates for [Wplace](https://wplace.live), a shared pixel canvas with a fixed set of colours. Pick the ones you own and it dithers with exactly those. Outside Wplace, it works with any palette you give it.

It converts whole folders too, and exports them as one ZIP of PNGs.

The image processing is written in Rust and compiled to WebAssembly, with a WebGPU version beside it. To use it in your own project, install [`ditherette`](https://www.npmjs.com/package/ditherette) from npm. Its [README](packages/ditherette/README.md) covers the API.

## Developing

Install dependencies and build the workspace processing package once before starting development:

```sh
pnpm install
pnpm package:build
pnpm dev
```

Rebuild the package after changing its wrapper or Rust implementation. See the
[package build prerequisites](packages/ditherette/README.md).

The scalar Wasm package processes all images. This path accepts integer crops and reports
unsupported fractional crops through the existing error display. It filters the
packed cropped image, so filter edges clamp to that crop.

After building the package, run its website integration fixtures with:

```sh
pnpm exec vitest run --project client src/lib/processing/package-pipeline.browser.spec.ts
```

## Building

To build the website for production:

```sh
pnpm build
```

The website build first builds the public workspace package. Standalone historical
benchmark tools retain their own staged scalar artifacts.

Preview the production build with `pnpm preview`.

## Threaded Wasm build prerequisites

`pnpm wasm:build:threads` requires `nightly-2024-08-02`, its `wasm32-unknown-unknown` target, and `rust-src`.
The root `rust-toolchain.toml` configures stable Rust; it does not provision this separate nightly.
Install these prerequisites once before running the threaded build:

```sh
rustup toolchain install nightly-2024-08-02 --profile minimal --component rust-src --target wasm32-unknown-unknown
```

`rust-src` is required by the threaded build's `-Z build-std=panic_abort,std`.
