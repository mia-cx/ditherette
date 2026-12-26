import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createDitherette, DitheretteError } from '../dist/index.js';
import { createScalarBindings } from '../dist/wasm/scalar/ditherette_wasm.factory.js';
import { initializeProcessor } from '../dist/scalar.js';

// Node is a development fixture host, not a supported public runtime.
const bytes = await readFile(
	new URL('../dist/wasm/scalar/ditherette_wasm_bg.wasm', import.meta.url)
);
const module = await WebAssembly.compile(bytes);
const privateBindings = createScalarBindings();
await privateBindings.default({ module_or_path: module });
const overhead = privateBindings.privateMemoryOverhead();
const request = (data = new Uint8Array([17, 31, 47, 127])) => ({
	version: 1,
	source: { width: 1, height: 1, data },
	output: { width: 2, height: 1, resize: { algorithm: 'nearest', anchor: 'center' } }
});
const diagnostic = (code, path) => (error) =>
	error instanceof DitheretteError && error.code === code && error.path === path;

test('Adaptive row workers share full-image coverage across RGBA, indexed and mixing calls', async () => {
	// Proves changing the row schedule preserves cold and reused Adaptive results.
	const source = {
		width: 79,
		height: 59,
		data: Uint8Array.from({ length: 79 * 59 * 4 }, (_, i) =>
			i % 4 === 3 ? [0, 127, 255][(i >>> 2) % 3] : 40 + Math.floor(((i >>> 2) % 79) * 1.5)
		)
	};
	const palette = [
		{ kind: 'color', rgb: [0, 0, 0] },
		{ kind: 'color', rgb: [255, 255, 255] },
		{ kind: 'transparent' }
	];
	const placement = { mode: 'smooth-area-v1', sampleSize: 20, contrastThreshold: 0.12 };
	for (const tiling of [
		{ height: 1, workers: 1 },
		{ height: 7, workers: 4 }
	]) {
		const whole = await createDitherette({ wasm: module, tiling: false });
		const tiled = await createDitherette({ wasm: module, tiling });
		try {
			for (const strength of [0.3, 0.7]) {
				const perturb = {
					field: { algorithm: 'bayer', size: '16' },
					space: 'oklab',
					strength,
					placement
				};
				const base = {
					version: 1,
					source,
					palette,
					alpha: { mode: 'preserve', threshold: 128 },
					matching: 'oklab-euclidean'
				};
				assert.deepEqual(
					tiled.perturb({ version: 1, source, perturb }),
					whole.perturb({ version: 1, source, perturb })
				);
				for (const dither of [
					{ family: 'separable', perturb },
					{ family: 'yliluoma', size: '4', placement }
				]) {
					assert.deepEqual(
						tiled.ditherAndQuantize({ ...base, dither }),
						whole.ditherAndQuantize({ ...base, dither })
					);
					const input = {
						source,
						palette,
						recipe: {
							version: 1,
							output: {
								width: 67,
								height: 53,
								resize: { algorithm: 'bilinear', anchor: 'center' }
							},
							alpha: base.alpha,
							match: base.matching,
							dither
						}
					};
					assert.deepEqual(tiled.process(input), whole.process(input));
				}
			}
			// Mixtures also need a cold proof: the earlier RGBA call must not
			// be necessary to seed their source-only coverage.
			const cold = await createDitherette({ wasm: module, tiling });
			try {
				const input = {
					version: 1,
					source,
					palette,
					alpha: { mode: 'preserve', threshold: 128 },
					matching: 'oklab-euclidean',
					dither: { family: 'yliluoma', size: '4', placement }
				};
				assert.deepEqual(cold.ditherAndQuantize(input), whole.ditherAndQuantize(input));
			} finally {
				cold.dispose();
			}
		} finally {
			tiled.dispose();
			whole.dispose();
		}
	}
});

test('explicit row bands and whole-image processing preserve resize and indexed output', async () => {
	// Proves clients can select either schedule without changing image semantics.
	const source = {
		width: 37,
		height: 19,
		data: Uint8Array.from({ length: 37 * 19 * 4 }, (_, i) => (i * 41 + (i >> 2)) & 255)
	};
	const cpu = await createDitherette({ wasm: module, tiling: 'disabled' });
	try {
		const resized = {
			version: 1,
			source,
			output: {
				width: 23,
				height: 11,
				resize: { algorithm: 'lanczos3', anchor: 'bottom-right', support: 'scale-aware' }
			},
			onProgress() {}
		};
		const indexed = {
			version: 1,
			source,
			palette: [
				{ kind: 'color', rgb: [0, 0, 0] },
				{ kind: 'color', rgb: [255, 255, 255] },
				{ kind: 'transparent' }
			],
			alpha: { mode: 'preserve', threshold: 128 },
			matching: 'oklab-euclidean',
			dither: {
				family: 'separable',
				perturb: {
					field: { algorithm: 'bayer', size: '16' },
					space: 'oklab',
					strength: 0.3,
					placement: { mode: 'everywhere' }
				}
			},
			onProgress() {}
		};
		for (const tiling of [
			true,
			false,
			'auto',
			{ height: 1, workers: 1 },
			{ height: 7, workers: 8 }
		]) {
			const tiled = await createDitherette({ wasm: module, tiling });
			try {
				assert.deepEqual(tiled.resize(resized), cpu.resize(resized));
				assert.deepEqual(tiled.ditherAndQuantize(indexed), cpu.ditherAndQuantize(indexed));
				const mixing = {
					...indexed,
					dither: { family: 'yliluoma', size: '4', placement: { mode: 'everywhere' } }
				};
				assert.deepEqual(tiled.ditherAndQuantize(mixing), cpu.ditherAndQuantize(mixing));
			} finally {
				tiled.dispose();
			}
		}
	} finally {
		cpu.dispose();
	}
	for (const tiling of [
		null,
		0,
		{ height: 0 },
		{ height: 32769 },
		{ height: 4, workers: 9 },
		{ height: 4, workers: null }
	])
		await assert.rejects(
			createDitherette({ wasm: module, tiling }),
			(error) => error.code === 'invalid-settings' && error.path.startsWith('tiling')
		);
});

// A 1x1 -> 2x1 nearest resize owns its preparation record, 12 pixel bytes and 12 map bytes.
// Identity has no preparation now. Probe a real resize; other filter formulas stay independent.
const resizeOverhead = await (async () => {
	let low = overhead;
	let high = overhead + 1024;
	while (low < high) {
		const limit = Math.floor((low + high) / 2);
		const processor = await createDitherette({ wasm: module, memoryLimitBytes: limit });
		try {
			const value = request();
			value.onProgress = () => {}; // Keep full Wasm storage in this budget probe.
			processor.resize(value);
			high = limit;
		} catch (error) {
			assert.ok(diagnostic('memory-limit', 'memoryLimitBytes')(error));
			low = limit + 1;
		} finally {
			processor.dispose();
		}
	}
	return low - 24;
})();

test('identity resize returns the input object and aliases its bytes', async () => {
	const value = request();
	value.output.width = 1;
	const processor = await createDitherette({ wasm: module, memoryLimitBytes: overhead + 4 });
	try {
		const result = processor.resize(value);
		assert.equal(result, value.source);
		result.data.fill(0);
		assert.deepEqual([...value.source.data], [0, 0, 0, 0]);
		assert.deepEqual(processor.resize(value).data, value.source.data);
		value.source.data[0] = 99;
		assert.equal(processor.resize(value).data[0], 99);
	} finally {
		processor.dispose();
	}
});

test('identity bypass validates requests and preserves lifecycle without entering Wasm', () => {
	const processor = initializeProcessor(
		{
			privateInitialize: () => 0,
			privateDispose: () => 0,
			privateResize: () => assert.fail('identity must not enter Wasm')
		},
		1
	);
	const value = request(new Uint8Array([9, 17, 31, 47, 127, 9]).subarray(1, 5));
	value.output.width = 1;
	for (const algorithm of [
		'nearest',
		'area',
		'bilinear',
		'bicubic',
		'lanczos2',
		'lanczos3',
		'trilinear'
	]) {
		value.output.resize =
			algorithm === 'area'
				? { algorithm }
				: {
						algorithm,
						anchor: 'center',
						...(['bicubic', 'lanczos2', 'lanczos3'].includes(algorithm) ? { support: 'fixed' } : {})
					};
		assert.equal(processor.resize(value), value.source);
	}
	const events = [];
	value.onProgress = (event) => {
		events.push(event);
		assert.throws(() => processor.resize(value), diagnostic('reentrant-call', 'instance'));
		assert.throws(() => processor.dispose(), diagnostic('reentrant-call', 'instance'));
	};
	assert.equal(processor.resize(value), value.source);
	assert.deepEqual(events, [
		{ stage: 'prepare', completed: 0, total: 1 },
		{ stage: 'complete', completed: 1, total: 1 }
	]);
	value.onProgress = () => {
		throw new Error('callback failed');
	};
	assert.throws(() => processor.resize(value), diagnostic('callback', 'onProgress'));
	delete value.onProgress;
	assert.equal(processor.resize(value), value.source);
	assert.throws(
		() => processor.resize({ ...value, version: 0 }),
		diagnostic('invalid-request', 'version')
	);
	processor.dispose();
	assert.throws(() => processor.resize(value), diagnostic('disposed', 'instance'));
});

test('public trilinear preserves intermediate rounding within its exact budget', async () => {
	// Wasm mip headers for the two reduced levels (level 0 is the borrowed source), chain
	// bytes, f64 channels, axis tap plans (x 3 u32 starts + 6 16-byte taps, y 2 + 4),
	// and imported source/output capacities.
	const plans = 3 * 4 + 6 * 16 + 2 * 4 + 4 * 16;
	const capacity = 2 * 20 + 8 + 4 + 32 + plans + 16 + 4;
	const processor = await createDitherette({
		wasm: module,
		memoryLimitBytes: resizeOverhead + capacity
	});
	const short = await createDitherette({
		wasm: module,
		memoryLimitBytes: resizeOverhead + capacity - 1
	});
	const backing = new Uint8Array([99, ...new Uint8Array(12), 1, 1, 1, 1, 98]);
	const value = {
		version: 1,
		source: { width: 4, height: 1, data: backing.subarray(1, 17) },
		output: { width: 1, height: 1, resize: { algorithm: 'trilinear', anchor: 'center' } }
	};
	const original = [...backing];
	const result = processor.resize(value);
	assert.deepEqual([...result.data], [1, 1, 1, 1]);
	assert.throws(() => short.resize(value), diagnostic('memory-limit', 'memoryLimitBytes'));
	const small = { ...value, source: { width: 1, height: 1, data: new Uint8Array([7, 8, 9, 0]) } };
	assert.deepEqual([...short.resize(small).data], [7, 8, 9, 0]);
	processor.dispose();
	short.dispose();
	assert.deepEqual([...result.data], [1, 1, 1, 1]);
	assert.deepEqual([...backing], original);
});

test('public calls preserve inputs and durable outputs across growth, later calls, and disposal', async (t) => {
	const memories = [];
	const instantiate = WebAssembly.instantiate;
	t.mock.method(WebAssembly, 'instantiate', async (...args) => {
		const result = await instantiate(...args);
		memories.push(
			(result instanceof WebAssembly.Instance ? result : result.instance).exports.memory
		);
		return result;
	});
	const processor = await createDitherette({ wasm: module });
	const backing = new Uint8Array([9, 17, 31, 47, 127, 9]);
	const input = backing.subarray(1, 5);
	const output = processor.resize(request(input));
	assert.deepEqual(output, {
		width: 2,
		height: 1,
		data: new Uint8Array([17, 31, 47, 127, 17, 31, 47, 127])
	});
	assert.deepEqual(backing, new Uint8Array([9, 17, 31, 47, 127, 9]));
	assert.notEqual(output.data.buffer, input.buffer);
	assert.notEqual(output.data.buffer, memories[0].buffer);
	memories[0].grow(1);
	input[0] = 211;
	const later = processor.resize(request(input));
	assert.equal(later.data[0], 211);
	assert.equal(output.data[0], 17);
	later.data[0] = 2;
	assert.equal(processor.resize(request(input)).data[0], 211);
	processor.dispose();
	processor.dispose();
	assert.equal(output.data[0], 17);
	assert.throws(() => processor.resize(request()), diagnostic('disposed', 'instance'));
});

test('public area and bilinear preserve hidden RGB, alpha and exact budgets', async () => {
	for (const [algorithm, capacity] of [
		['area', 12],
		['bilinear', 116]
	]) {
		// Bilinear adds two 12-byte Vec headers and five 16-byte taps in Wasm32.
		const resize = algorithm === 'area' ? { algorithm } : { algorithm, anchor: 'center' };
		const backing = new Uint8Array([9, 200, 0, 100, 0, 0, 100, 200, 255, 9]);
		const value = {
			version: 1,
			source: { width: 2, height: 1, data: backing.subarray(1, 9) },
			output: { width: 1, height: 1, resize }
		};
		const processor = await createDitherette({
			wasm: module,
			memoryLimitBytes: resizeOverhead + capacity
		});
		const output = processor.resize(value);
		assert.deepEqual([...output.data], [100, 50, 150, 128]);
		assert.deepEqual([...backing], [9, 200, 0, 100, 0, 0, 100, 200, 255, 9]);
		processor.dispose();
		assert.deepEqual([...output.data], [100, 50, 150, 128]);
		const short = await createDitherette({
			wasm: module,
			memoryLimitBytes: resizeOverhead + capacity - 1
		});
		assert.throws(() => short.resize(value), diagnostic('memory-limit', 'memoryLimitBytes'));
		const smaller = request();
		smaller.output.width = 1;
		assert.deepEqual([...short.resize(smaller).data], [17, 31, 47, 127]);
		short.dispose();
	}
});

test('one exact capacity budget succeeds and one byte less rejects without poisoning the instance', async () => {
	// 12 pixel bytes plus two Wasm usize x offsets and one u32 y coordinate.
	const capacity = 12 + 2 * 4 + 4;
	const exact = await createDitherette({
		wasm: module,
		memoryLimitBytes: resizeOverhead + capacity
	});
	assert.equal(exact.resize(request()).data.length, 8);
	exact.dispose();
	const short = await createDitherette({
		wasm: module,
		memoryLimitBytes: resizeOverhead + capacity - 1
	});
	assert.throws(() => short.resize(request()), diagnostic('memory-limit', 'memoryLimitBytes'));
	const smaller = request();
	smaller.output.width = 1;
	assert.equal(short.resize(smaller).data.length, 4);
	short.dispose();
	await assert.rejects(
		createDitherette({ wasm: module, memoryLimitBytes: overhead - 1 }),
		diagnostic('memory-limit', 'memoryLimitBytes')
	);
});

test('public convolution preserves alpha and output ownership with bounded preparation', async () => {
	for (const algorithm of ['bicubic', 'lanczos2', 'lanczos3']) {
		for (const support of ['fixed', 'scale-aware']) {
			const radius = algorithm === 'lanczos3' ? 3 : 2;
			// Two Wasm32 Vec headers, 16-byte aligned taps, and 12 input/output bytes.
			const xTaps = 2 * radius * (support === 'fixed' ? 1 : 2) + 2;
			const yTaps = 2 * radius + 2;
			const capacity = 12 + 2 * 12 + (xTaps + yTaps) * 16;
			const backing = new Uint8Array([9, 200, 0, 100, 0, 0, 100, 200, 255, 9]);
			const value = {
				version: 1,
				source: { width: 2, height: 1, data: backing.subarray(1, 9) },
				output: { width: 1, height: 1, resize: { algorithm, anchor: 'center', support } }
			};
			const processor = await createDitherette({
				wasm: module,
				memoryLimitBytes: resizeOverhead + capacity
			});
			const output = processor.resize(value);
			// The landed Wasm Lanczos3 accumulation rounds this half-byte downward for scale-aware support.
			const expected = [
				100,
				50,
				150,
				algorithm === 'lanczos3' && support === 'scale-aware' ? 127 : 128
			];
			assert.deepEqual([...output.data], expected, `${algorithm} ${support}`);
			assert.deepEqual([...backing], [9, 200, 0, 100, 0, 0, 100, 200, 255, 9]);
			processor.dispose();
			assert.deepEqual([...output.data], expected);
			const short = await createDitherette({
				wasm: module,
				memoryLimitBytes: resizeOverhead + capacity - 1
			});
			assert.throws(() => short.resize(value), diagnostic('memory-limit', 'memoryLimitBytes'));
			value.output.width = 2;
			assert.deepEqual([...short.resize(value).data], [...value.source.data]);
			short.dispose();
		}
	}
});

test('every indexed and field call enforces its exact budget before output and recovers from copy failures', async () => {
	const perturb = {
		field: { algorithm: 'bayer', size: '4' },
		space: 'srgb',
		strength: 0.5,
		placement: { mode: 'everywhere' }
	};
	const source = () => ({
		width: 2,
		height: 1,
		data: new Uint8Array([100, 100, 100, 255, 17, 31, 53, 255])
	});
	const indexed = (dither) => () => ({
		version: 1,
		source: source(),
		palette: [
			{ kind: 'color', rgb: [0, 0, 0] },
			{ kind: 'color', rgb: [255, 255, 255] }
		],
		alpha: { mode: 'preserve', threshold: 0 },
		matching: 'srgb-euclidean',
		...(dither ? { dither } : {})
	});
	const diffusion = {
		family: 'diffusion',
		kernel: 'floyd-steinberg',
		feedback: 'srgb-bytes',
		strength: 1,
		serpentine: false,
		placement: { mode: 'everywhere' }
	};
	// `copies` counts the input snapshot, then each durable buffer in the result.
	for (const [method, value, copies] of [
		['perturb', () => ({ version: 1, source: source(), perturb }), 2],
		['quantize', indexed(), 3],
		['ditherAndQuantize', indexed({ family: 'separable', perturb }), 3],
		['ditherAndQuantize', indexed(diffusion), 3]
	]) {
		const succeeds = async (memoryLimitBytes) => {
			let processor;
			try {
				processor = await createDitherette({ wasm: module, memoryLimitBytes });
				processor[method](value());
				return true;
			} catch (error) {
				assert.equal(error.code, 'memory-limit');
				return false;
			} finally {
				processor?.dispose();
			}
		};
		let low = 1,
			high = 100_000;
		while (low < high) {
			const middle = Math.floor((low + high) / 2);
			if (await succeeds(middle)) high = middle;
			else low = middle + 1;
		}
		const originalSet = Uint8Array.prototype.set;
		let calls = 0;
		/** Runs one call, throwing from copy number `failAt`. */
		const withCopyFailure = (processor, failAt) => {
			calls = 0;
			Uint8Array.prototype.set = function (...args) {
				if (++calls === failAt) throw new RangeError('copy');
				return Reflect.apply(originalSet, this, args);
			};
			try {
				return processor[method](value());
			} finally {
				Uint8Array.prototype.set = originalSet;
			}
		};
		const under = await createDitherette({ wasm: module, memoryLimitBytes: low - 1 });
		assert.throws(() => withCopyFailure(under), diagnostic('memory-limit', 'memoryLimitBytes'));
		assert.ok(calls <= 1, 'only the input snapshot may precede the budget check');
		under.dispose();
		const processor = await createDitherette({ wasm: module, memoryLimitBytes: low });
		const expected = processor[method](value());
		for (let failAt = 1; failAt <= copies; failAt++) {
			const changed = value();
			changed.source.data[0] ^= 1;
			processor[method](changed);
			assert.throws(
				() => withCopyFailure(processor, failAt),
				diagnostic('wasm-memory-unavailable', failAt === 1 ? 'source.data' : 'output')
			);
			assert.deepEqual(processor[method](value()), expected);
		}
		processor.dispose();
	}
});

test('nearest resize pins the source at each of the nine anchors', async () => {
	const processor = await createDitherette({ wasm: module });
	// Red holds each source pixel's index, inside a view with a guard byte on both sides.
	const backing = new Uint8Array(3 * 3 * 4 + 2).fill(255);
	for (let pixel = 0; pixel < 9; pixel++) backing[1 + pixel * 4] = pixel;
	const original = backing.slice();
	try {
		// On each axis, 3 to 2 pixels keeps 0,1 at the start, 0,2 at the centre and 1,2 at the end.
		for (const [anchor, pixels] of [
			['top-left', [0, 1, 3, 4]],
			['top', [0, 2, 3, 5]],
			['top-right', [1, 2, 4, 5]],
			['left', [0, 1, 6, 7]],
			['center', [0, 2, 6, 8]],
			['right', [1, 2, 7, 8]],
			['bottom-left', [3, 4, 6, 7]],
			['bottom', [3, 5, 6, 8]],
			['bottom-right', [4, 5, 7, 8]]
		]) {
			const { data } = processor.resize({
				version: 1,
				source: { width: 3, height: 3, data: backing.subarray(1, 37) },
				output: { width: 2, height: 2, resize: { algorithm: 'nearest', anchor } }
			});
			assert.deepEqual(
				[...data],
				pixels.flatMap((pixel) => [pixel, 255, 255, 255]),
				anchor
			);
		}
		assert.deepEqual(backing, original);
	} finally {
		processor.dispose();
	}
});

test('concurrent initialization, custom byte views, and reusable responses remain independent', async () => {
	const padded = new Uint8Array(bytes.length + 10);
	padded.set(bytes, 5);
	const response = new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });
	const [first, second, third, fourth, fifth] = await Promise.all([
		createDitherette({ wasm: padded.subarray(5, 5 + bytes.length) }),
		createDitherette({ wasm: module }),
		createDitherette({ wasm: response }),
		createDitherette({ wasm: response }),
		createDitherette({ wasm: new DataView(padded.buffer, 5, bytes.length) })
	]);
	assert.equal(response.bodyUsed, false);
	first.dispose();
	for (const processor of [second, third, fourth, fifth]) {
		assert.equal(processor.resize(request()).data[0], 17);
		processor.dispose();
	}
	const [failed, healthy] = await Promise.allSettled([
		createDitherette({ wasm: new Uint8Array([1, 2, 3]) }),
		createDitherette({ wasm: module })
	]);
	assert.equal(failed.status, 'rejected');
	assert.ok(diagnostic('initialization', 'wasm')(failed.reason));
	assert.equal(healthy.status, 'fulfilled');
	assert.equal(healthy.value.resize(request()).data[0], 17);
	healthy.value.dispose();
});

test('raw request failures and property-triggered recursion are structured before entering Wasm', async () => {
	const processor = await createDitherette({ wasm: module });
	const value = request();
	Object.defineProperty(value, 'version', {
		get() {
			assert.throws(() => processor.resize(request()), diagnostic('reentrant-call', 'instance'));
			assert.throws(() => processor.dispose(), diagnostic('reentrant-call', 'instance'));
			return 1;
		}
	});
	assert.equal(processor.resize(value).data.length, 8);
	for (const anchor of [['center'], { center: null }, null]) {
		const invalid = request();
		invalid.output.resize.anchor = anchor;
		assert.throws(
			() => processor.resize(invalid),
			diagnostic('invalid-settings', 'output.resize.anchor')
		);
	}
	const detached = request();
	structuredClone(detached.source.data.buffer, { transfer: [detached.source.data.buffer] });
	assert.throws(() => processor.resize(detached), diagnostic('invalid-image', 'source.data'));
	const callback = request();
	callback.onProgress = () => {
		throw new Error('fixture callback failure');
	};
	assert.throws(() => processor.resize(callback), diagnostic('callback', 'onProgress'));
	assert.equal(processor.resize(request()).data[0], 17);
	processor.dispose();
});

test('validated callbacks are read once and reject reentry while allowing recovery', async () => {
	const processor = await createDitherette({ wasm: module });
	const value = request();
	let reads = 0;
	const events = [];
	Object.defineProperty(value, 'onProgress', {
		enumerable: true,
		get() {
			reads++;
			return (event) => {
				events.push(event);
				assert.throws(() => processor.resize(request()), diagnostic('reentrant-call', 'instance'));
				assert.throws(() => processor.dispose(), diagnostic('reentrant-call', 'instance'));
			};
		}
	});
	assert.equal(processor.resize(value).data.length, 8);
	assert.equal(reads, 1);
	assert.equal(events.at(-1).stage, 'complete');
	assert.deepEqual(events.at(-1), { stage: 'complete', completed: 1, total: 1 });
	assert.throws(
		() =>
			processor.resize({
				...request(),
				onProgress(event) {
					if (event.stage === 'complete') throw new Error('completion failure');
				}
			}),
		diagnostic('callback', 'onProgress')
	);
	assert.equal(processor.resize(request()).data.length, 8);
	processor.dispose();
});

test('unsupported capabilities and invalid options do not silently select another public contract', async () => {
	await assert.rejects(
		createDitherette({ wasm: module, threads: 'required' }),
		diagnostic('capability', 'threads')
	);
	await assert.rejects(
		createDitherette({ wasm: module, memoryLimitBytes: 0 }),
		diagnostic('invalid-settings', 'memoryLimitBytes')
	);
	const preferred = await createDitherette({ wasm: module, threads: 'preferred' });
	assert.equal(preferred.resize(request()).data[0], 17);
	preferred.dispose();
});

test('thread selection checks blocking-wait permission without probing disabled calls', async (t) => {
	for (const [name, value] of [
		['crossOriginIsolated', true],
		[
			'Worker',
			class {
				constructor() {
					assert.fail('Incapable contexts must not create workers.');
				}
			}
		]
	]) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else delete globalThis[name];
		});
	}
	let probes = 0;
	t.mock.method(Atomics, 'wait', (view, index, expected, timeout) => {
		probes++;
		assert.ok(view.buffer instanceof SharedArrayBuffer);
		assert.deepEqual([view.length, index, expected, timeout], [1, 0, 0, 0]);
		throw new TypeError('Atomics.wait cannot be called in this context');
	});
	const disabled = await createDitherette({ wasm: module, threads: 'disabled' });
	disabled.dispose();
	assert.equal(probes, 0);
	await assert.rejects(
		createDitherette({ wasm: module, threads: 'required' }),
		diagnostic('capability', 'threads')
	);
	const preferred = await createDitherette({ wasm: module, threads: 'preferred' });
	assert.equal(preferred.resize(request()).data[0], 17);
	preferred.dispose();
	assert.equal(probes, 2);
});

test('unexpected initialization allocation failures are structured and do not poison later creates', async (t) => {
	const allocation = t.mock.method(WebAssembly, 'instantiate', async () => {
		throw new RangeError('injected browser allocation failure');
	});
	await assert.rejects(
		createDitherette({ wasm: module }),
		diagnostic('wasm-memory-unavailable', 'wasm')
	);
	allocation.mock.restore();
	const processor = await createDitherette({ wasm: module });
	assert.equal(processor.resize(request()).data.length, 8);
	processor.dispose();
});

test('caught input/result copy failures recover through the public boundary without externref growth', async (t) => {
	const copiedRequest = () => ({ ...request(), onProgress() {} });
	let raw;
	const instantiate = WebAssembly.instantiate;
	const capture = t.mock.method(WebAssembly, 'instantiate', async (...args) => {
		const result = await instantiate(...args);
		raw = (result instanceof WebAssembly.Instance ? result : result.instance).exports;
		return result;
	});
	const processor = await createDitherette({ wasm: module });
	capture.mock.restore();
	const capacity = raw.__wbindgen_externrefs.length;
	const previous = processor.resize(copiedRequest());
	for (const [phase, path] of [
		['input', 'source.data'],
		['result', 'output']
	]) {
		const changed = copiedRequest();
		changed.source.data[0] ^= 1;
		processor.resize(changed);
		const set = Uint8Array.prototype.set;
		const fault = t.mock.method(Uint8Array.prototype, 'set', function (...args) {
			const intoWasm = this.buffer === raw.memory.buffer;
			if (intoWasm === (phase === 'input')) {
				assert.throws(() => processor.resize(request()), diagnostic('reentrant-call', 'instance'));
				assert.throws(() => processor.dispose(), diagnostic('reentrant-call', 'instance'));
				throw new RangeError('injected copy failure');
			}
			return Reflect.apply(set, this, args);
		});
		for (let attempt = 0; attempt < 16; attempt++) {
			assert.throws(
				() => processor.resize(copiedRequest()),
				diagnostic('wasm-memory-unavailable', path)
			);
		}
		fault.mock.restore();
		assert.equal(processor.resize(copiedRequest()).data[0], 17);
		assert.equal(raw.__wbindgen_externrefs.length, capacity);
		assert.equal(previous.data[0], 17);
	}
	processor.dispose();
});
