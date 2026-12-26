import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { outputSettings, previewSettings } from '$lib/stores/app';
import { batch, batchOutputs, viewedGroup } from '$lib/stores/batch';
import type { ProcessedImage } from '$lib/processing/types';
import '../layout.css';
import GroupPreview from './GroupPreview.svelte';

afterEach(() => {
	batch.set(null);
	batchOutputs.set(new Map());
	viewedGroup.set(undefined);
});

it('shows a stretched group in the shape and spacing it exports', async () => {
	const { width, height, crop, ...output } = outputSettings.get();
	const room = (id: string, x: number) => ({
		id,
		path: `${id}.png`,
		crop: { x: 0, y: 0, width: 10, height: 10 },
		position: { group: 'map', x, y: 0 }
	});
	batch.set({
		name: 'rooms',
		selected: 'a',
		items: [room('a', 0), room('b', 10)],
		defaults: {
			output: { ...output, lockAspect: false, scaleFactor: 1, stretch: 2 },
			dither: {} as never,
			colorSpace: 'oklab',
			effects: []
		}
	});
	const image: ProcessedImage = {
		width: 20,
		height: 10,
		indices: new Uint8Array(200),
		palette: [
			{ name: 'Ink', key: '#000000', rgb: { r: 0, g: 0, b: 0 }, kind: 'free', enabled: true }
		],
		transparentIndex: -1,
		warnings: [],
		settingsHash: 'group',
		updatedAt: 1
	};
	batchOutputs.set(
		new Map([
			['a', image],
			['b', image]
		])
	);
	previewSettings.set({ mode: 'side-by-side' });
	viewedGroup.set('map');
	await render(GroupPreview);
	const boxes = () =>
		[...document.querySelectorAll('canvas')].map((c) => c.getBoundingClientRect());
	await expect.poll(() => boxes().length).toBe(2);
	await expect.poll(() => boxes()[0]!.width / boxes()[0]!.height).toBeCloseTo(2, 3);
	const [first, second] = boxes();
	// The rooms touch: room b starts where the stretched room a ends.
	expect(second!.left).toBeCloseTo(first!.right, 1);
});
