import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { colorSpace, ditherSettings, updateDitherSettings } from './app';
import { batch, closeBatch, openBatch, selectBatchItem, setOwnSettings, startBatch } from './batch';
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
