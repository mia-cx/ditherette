import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	colorSpace,
	ditherSettings,
	outputSettings,
	updateDitherSettings,
	updateOutputSettings
} from './app';
import { wplaceFile } from '$lib/placement';
import type { ProcessedImage } from '$lib/processing/types';
import {
	anchorSelected,
	batch,
	batchOutputs,
	canvasOrigin,
	closeBatch,
	loadPositions,
	openBatch,
	selectBatchItem,
	setOwnSettings,
	staleOutputs,
	startBatch
} from './batch';
import { effectLayers } from './effects';

// Selecting an image schedules processing; these tests cover settings, not output.
vi.mock('$lib/processing/client', { spy: true });

/** A file as a folder picker returns it, with its path inside the folder. */
function inFolder(path: string, body: BlobPart, type: string) {
	const file = new File([body], path.split('/').at(-1)!, { type });
	Object.defineProperty(file, 'webkitRelativePath', { value: path });
	return file;
}

async function png(path: string, width = 4, height = 2) {
	const canvas = new OffscreenCanvas(width, height);
	canvas.getContext('2d')!.fillRect(0, 0, width, height);
	return inFolder(path, await canvas.convertToBlob({ type: 'image/png' }), 'image/png');
}

const celeste = (rooms: Record<string, { x: number; y: number }>) => ({
	chapters: [
		{
			id: 'city',
			sides: [
				{
					id: 'a',
					rooms: Object.fromEntries(
						Object.entries(rooms).map(([room, position]) => [room, { canvas: { position } }])
					)
				}
			]
		}
	]
});

let stop: () => void;

beforeEach(() => {
	colorSpace.set('oklab');
	updateDitherSettings({ algorithm: 'none', strength: 100 });
	effectLayers.set([]);
	stop = startBatch();
});

afterEach(async () => {
	stop();
	await closeBatch();
});

it('shares edits across following images and keeps own settings to their image', async () => {
	await openBatch([
		await png('celeste/room-10.png'),
		await png('celeste/room-2.png'),
		inFolder('celeste/notes.txt', 'room order', 'text/plain')
	]);
	const [first, second] = batch.get()!.items;
	// Natural order, images only.
	expect(batch.get()!.items.map((item) => item.path)).toEqual([
		'celeste/room-2.png',
		'celeste/room-10.png'
	]);

	updateDitherSettings({ strength: 60 });
	await selectBatchItem(second!.id);
	expect(ditherSettings.get().strength).toBe(60);

	setOwnSettings(true);
	updateDitherSettings({ algorithm: 'bayer-4' });
	await selectBatchItem(first!.id);
	expect(ditherSettings.get().algorithm).toBe('none');

	await selectBatchItem(second!.id);
	expect(ditherSettings.get()).toMatchObject({ algorithm: 'bayer-4', strength: 60 });

	setOwnSettings(false);
	expect(ditherSettings.get().algorithm).toBe('none');
});

it('marks out of date only the kept outputs an edit reaches', async () => {
	await openBatch([await png('rooms/1.png'), await png('rooms/2.png'), await png('rooms/3.png')]);
	const [first, second, third] = batch.get()!.items;
	await selectBatchItem(third!.id);
	setOwnSettings(true);
	await selectBatchItem(first!.id);
	const kept = { width: 4, height: 2 } as ProcessedImage;
	const keepAll = () => {
		batchOutputs.set(new Map([first!, second!, third!].map((item) => [item.id, kept])));
		staleOutputs.set(new Set());
	};

	// A defaults edit reaches every image, including what an image with its own settings inherits.
	keepAll();
	updateDitherSettings({ strength: 30 });
	expect(staleOutputs.get()).toEqual(new Set([first!.id, second!.id, third!.id]));

	// An edit on an image with its own settings reaches only that image.
	await selectBatchItem(third!.id);
	keepAll();
	updateDitherSettings({ strength: 70 });
	expect(staleOutputs.get()).toEqual(new Set([third!.id]));
	// Outputs stay for the group view to show while they re-render.
	expect(batchOutputs.get().size).toBe(3);
});

it('opens only the images it can read and keeps the open folder when the first fails', async () => {
	await openBatch([inFolder('art/a.svg', '<svg/>', 'image/svg+xml'), await png('art/b.png')]);
	expect(batch.get()!.items.map((item) => item.path)).toEqual(['art/b.png']);

	await expect(
		openBatch([inFolder('broken/a.png', 'not a png', 'image/png'), await png('broken/b.png')])
	).rejects.toThrow('broken/a.png');
	expect(batch.get()!.name).toBe('art');
});

it('keeps the shared scale when a capped image changes another setting', async () => {
	await openBatch([await png('rooms/small.png'), await png('rooms/wide.png', 10_000, 1)]);
	updateOutputSettings({ scaleFactor: 2 });
	await selectBatchItem(batch.get()!.items[1]!.id);
	// 10,000 pixels wide caps the scale at 16,384 / 10,000 for this image only.
	expect(outputSettings.get().scaleFactor).toBeLessThan(2);

	updateDitherSettings({ strength: 40 });
	expect(batch.get()!.defaults).toMatchObject({
		output: { scaleFactor: 2 },
		dither: { strength: 40 }
	});
});

it('places every image in a group from one image placed on the map', async () => {
	await openBatch([await png('celeste/city/a/1.png'), await png('celeste/city/a/2.png')]);
	updateOutputSettings({ scaleFactor: 0.5 });
	expect(loadPositions(celeste({ '1': { x: 0, y: 0 }, '2': { x: 240, y: -184 } }))).toEqual({
		placed: 2,
		ambiguous: false
	});

	const [first, second] = batch.get()!.items;
	await selectBatchItem(second!.id);
	// Room 2 was placed with its top-left corner at canvas pixel (326_673, 1_784_172).
	anchorSelected(wplaceFile('2', '', { width: 2, height: 1 }, { x: 326_673, y: 1_784_172 }));

	// Half scale: room 1 sits 120 left of and 92 below room 2.
	expect(canvasOrigin(first!, batch.get()!)).toEqual({ x: 326_553, y: 1_784_264 });

	// Rescaling the group keeps room 2 where it was placed.
	updateOutputSettings({ scaleFactor: 1 });
	expect(canvasOrigin(second!, batch.get()!)).toEqual({ x: 326_673, y: 1_784_172 });
	expect(canvasOrigin(first!, batch.get()!)).toEqual({ x: 326_433, y: 1_784_356 });

	// Positions for another folder change nothing.
	expect(loadPositions({ 'elsewhere/9': { x: 0, y: 0 } }).placed).toBe(0);
	expect(canvasOrigin(first!, batch.get()!)).toEqual({ x: 326_433, y: 1_784_356 });
});

it('stretches every following image, and spaces its group by the same amount', async () => {
	await openBatch([await png('rooms/1.png'), await png('rooms/2.png', 8, 6)]);
	loadPositions({ 'rooms/1': { x: 0, y: 0 }, 'rooms/2': { x: 100, y: 50 } });
	const [first, second] = batch.get()!.items;
	anchorSelected(wplaceFile('1', '', { width: 4, height: 2 }, { x: 1000, y: 1000 }));
	updateOutputSettings({ lockAspect: false, scaleFactor: 2, stretch: 1.5 });

	await selectBatchItem(second!.id);
	expect(outputSettings.get()).toMatchObject({ width: 24, height: 12, lockAspect: false });
	expect(canvasOrigin(second!, batch.get()!)).toEqual({ x: 1300, y: 1100 });
	expect(canvasOrigin(first!, batch.get()!)).toEqual({ x: 1000, y: 1000 });
});

it("drops an image's own stretch when the folder locks the aspect ratio again", async () => {
	await openBatch([await png('rooms/1.png'), await png('rooms/2.png')]);
	const [first, second] = batch.get()!.items;
	updateOutputSettings({ lockAspect: false, scaleFactor: 1 });
	await selectBatchItem(second!.id);
	setOwnSettings(true);
	updateOutputSettings({ stretch: 2 });
	await selectBatchItem(first!.id);
	updateOutputSettings({ lockAspect: true, stretch: 1 });

	await selectBatchItem(second!.id);
	expect(outputSettings.get()).toMatchObject({ width: 4, height: 2, lockAspect: true });
});
