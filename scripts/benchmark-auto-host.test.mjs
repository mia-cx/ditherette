import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium, firefox } from 'playwright';
import { automaticCases, automaticTrial } from './benchmark-auto-host-cases.mjs';
import { stageHostAssets } from './benchmark-host-assets.mjs';
import { equalOutput } from './benchmark-public-page.mjs';
import { exchangeTrial, restrictContext, startAssetServer } from './benchmark-public-browser.mjs';

const bundlePath = process.env.DITHERETTE_BENCH_AUTO_BUNDLE;
const wasmEntry = (variant) => `package/dist/wasm/${variant}/ditherette_wasm_bg.wasm`;

test(
	'ordinary installed automatic policies match scalar public calls in Chromium and Firefox hosts',
	{
		skip:
			!bundlePath && 'Set DITHERETTE_BENCH_AUTO_BUNDLE to an ordinary public bundle-source.json.',
		timeout: 600_000
	},
	async (t) => {
		const bundle = JSON.parse(await readFile(bundlePath, 'utf8'));
		const provenance = JSON.parse(await readFile(bundle.provenance, 'utf8'));
		assert.equal(provenance.build_mode, 'public');
		// Both real package variants must exclude the developer override ABI.
		for (const variant of ['scalar', 'threads']) {
			const module = await WebAssembly.compile(
				await readFile(path.join(bundle.package, `dist/wasm/${variant}/ditherette_wasm_bg.wasm`))
			);
			assert.equal(
				WebAssembly.Module.exports(module).some((entry) => entry.name === 'privateExecutionPolicy'),
				false
			);
		}
		const root = await mkdtemp(path.join(tmpdir(), 'ditherette-auto-host-'));
		t.after(() => rm(root, { recursive: true, force: true }));
		const assets = await stageHostAssets(
			bundle,
			root,
			'benchmark-auto-host-fixture.mjs',
			wasmEntry('scalar')
		);
		for (const [engineName, engine] of Object.entries({ chromium, firefox })) {
			await t.test(engineName, async (engineTest) => {
				const browser = await engine.launch({
					headless: true,
					executablePath:
						process.env[`DITHERETTE_BENCH_AUTO_${engineName.toUpperCase()}_EXECUTABLE`]
				});
				try {
					for (const fixture of automaticCases) {
						await engineTest.test(fixture.name, async () => {
							const results = [];
							for (const role of ['accepted', 'candidate']) {
								const roleAssets = {
									...assets,
									entries: {
										...assets.entries,
										wasm: wasmEntry(role === 'accepted' ? 'scalar' : 'threads')
									}
								};
								const trial = automaticTrial(roleAssets, fixture, role);
								const server = await startAssetServer(roleAssets, true, trial);
								let context;
								try {
									context = await browser.newContext({ serviceWorkers: 'block' });
									await restrictContext(context, server);
									const page = await context.newPage();
									await page.goto(server.url);
									const result = await exchangeTrial(
										page,
										server,
										'scripts/benchmark-auto-host-fixture.mjs',
										'host-worker'
									);
									assert.deepEqual(server.failures, []);
									assert.equal(result.execution, 'host-worker');
									assert.equal(result.isolated, true);
									assert.equal(result.instantiation_restored, true);
									assert.equal(
										result.created,
										result.terminated,
										'every initialized pool is disposed'
									);
									if (role === 'accepted') assert.equal(result.created, 0);
									else
										assert.ok(
											result.created >= 4,
											'required initialization must create at least two workers per instance'
										);
									assert.equal(result.events[0].stage, 'prepare');
									assert.equal(result.events.at(-1).stage, 'complete');
									for (const stage of fixture.stages)
										assert.ok(
											result.events.some((event) => event.stage === stage),
											`missing ${stage}`
										);
									assert.deepEqual(result.output.dimensions, fixture.output);
									if (fixture.composition)
										assert.ok(
											equalOutput(result.output, result.composition),
											'actual quantize(perturb) composition'
										);
									assert.equal(Object.hasOwn(result, 'sample_ns'), false);
									results.push(result.output);
								} finally {
									await context?.close();
									server.instance.closeAllConnections();
									await new Promise((resolve) => server.instance.close(resolve));
								}
							}
							// A bounded error avoids dumping megabytes of pixel arrays into the collector.
							assert.ok(
								equalOutput(results[0], results[1]),
								`${fixture.name}: automatic/scalar bytes or metadata differ`
							);
						});
					}
				} finally {
					await browser.close();
				}
			});
		}
	}
);
