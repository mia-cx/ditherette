import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { colorSpace, ditherSettings, updateDitherSettings, updateOutputSettings } from './app';
import { wplaceFile } from '$lib/placement';
import {
	anchorSelected,
	batch,
	canvasOrigin,
	closeBatch,
	loadPositions,
	openBatch,
	selectBatchItem,
	setOwnSettings,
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

async function png(path: string) {
	const canvas = new OffscreenCanvas(4, 2);
	canvas.getContext('2d')!.fillRect(0, 0, 4, 2);
	return inFolder(path, await canvas.convertToBlob({ type: 'image/png' }), 'image/png');
}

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

it('places every image in a group from one image placed on the map', async () => {
	await openBatch([await png('celeste/city/a/1.png'), await png('celeste/city/a/2.png')]);
	updateOutputSettings({ scaleFactor: 0.5 });
	const placed = loadPositions({
		chapters: [
			{
				id: 'city',
				sides: [
					{
						id: 'a',
						rooms: {
							'1': { canvas: { position: { x: 0, y: 0 } } },
							'2': { canvas: { position: { x: 240, y: -184 } } }
						}
					}
				]
			}
		]
	});
	expect(placed).toBe(2);

	const [first, second] = batch.get()!.items;
	await selectBatchItem(second!.id);
	// Room 2 was placed with its top-left corner at canvas pixel (326_673, 1_784_172).
	anchorSelected(wplaceFile('2', '', { width: 2, height: 1 }, { x: 326_673, y: 1_784_172 }));

	// Half scale: room 1 sits 120 left of and 92 below room 2.
	expect(canvasOrigin(first!, batch.get()!)).toEqual({ x: 326_553, y: 1_784_264 });
});
