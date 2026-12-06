import { atom, computed } from 'nanostores';
import { persistentAtom } from '@nanostores/persistent';
import { clearBatchFiles, loadBatchFiles, saveBatchFiles } from '$lib/processing/db';
import { exportable } from '$lib/processing/export';
import { downloadBlob } from '$lib/processing/png';
import { encodeIndexedPngOffThread } from '$lib/processing/png-worker';
import { isSourceSuperseded, setSourceFile } from '$lib/processing/source';
import { zipStored } from '$lib/processing/zip';
import type {
	ColorSpaceId,
	CropRect,
	DitherSettings,
	OutputSettings,
	ProcessedImage
} from '$lib/processing/types';
import { clampOutputScale, fitOutputSizeToBounds } from '$lib/processing/types';
import {
	colorSpace,
	ditherSettings,
	outputSettings,
	processedImage,
	processingError,
	sourceMeta,
	updateOutputSettings
} from './app';
import { effectLayers, type EffectLayer } from './effects';
import {
	parsePositions,
	positionFor,
	wplaceFile,
	wplaceOrigin,
	type GroupPoint,
	type Point
} from '$lib/placement';

/**
 * The settings a batch shares. Size follows each image through `scaleFactor`, and a crop only
 * fits the image it was drawn on, so neither belongs here. The palette stays editor-wide.
 */
export type BatchSettings = {
	output: Omit<OutputSettings, 'width' | 'height' | 'crop'>;
	dither: DitherSettings;
	colorSpace: ColorSpaceId;
	effects: EffectLayer[];
};

/** The settings an image changes from the batch defaults; everything else follows them. */
export type BatchOverrides = {
	output?: Partial<BatchSettings['output']>;
	dither?: Partial<DitherSettings>;
	colorSpace?: ColorSpaceId;
	effects?: EffectLayer[];
};

export type BatchItem = {
	readonly id: string;
	/** Path inside the opened folder; exports keep it. */
	readonly path: string;
	crop?: CropRect;
	/** Present once the image has its own settings, even before any of them differ. */
	overrides?: BatchOverrides;
	/** Where the image sits relative to the rest of its group, from a positions file. */
	position?: GroupPoint;
};

export type Batch = {
	name: string;
	defaults: BatchSettings;
	items: BatchItem[];
	selected: string;
	/** The canvas pixel of each anchored group's position (0, 0), at the default scale. */
	origins?: Record<string, Point>;
};

const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif)$/i;

export const batch = persistentAtom<Batch | null>('ditherette:batch', null, {
	encode: JSON.stringify,
	decode: (encoded) => {
		try {
			return JSON.parse(encoded) as Batch | null;
		} catch {
			return null;
		}
	}
});
/** The opened images by item id. They live in IndexedDB, so they load after the page does. */
export const batchFiles = atom<ReadonlyMap<string, Blob>>(new Map());
export const selectedBatchItem = computed(batch, (current) =>
	current?.items.find((item) => item.id === current.selected)
);
export const batchExport = atom<{ done: number; total: number } | undefined>();

/** The item whose settings the editor shows; edits route to it only while this matches. */
let loadedId: string | undefined;
/** Set while the editor's stores are written for a batch, so those writes aren't edits. */
let applying = false;
let selectGeneration = 0;

const same = (left: unknown, right: unknown) =>
	left === right || JSON.stringify(left) === JSON.stringify(right);

function editorSettings(): BatchSettings {
	const { width, height, crop, ...output } = outputSettings.get();
	return {
		output,
		dither: ditherSettings.get(),
		colorSpace: colorSpace.get(),
		effects: effectLayers.get()
	};
}

/** The keys of `value` that differ from `base`, or nothing when none do. */
function changedKeys<T extends object>(value: T, base: T): Partial<T> | undefined {
	const changed = Object.entries(value).filter(
		([key, entry]) => !same(entry, base[key as keyof T])
	);
	return changed.length ? (Object.fromEntries(changed) as Partial<T>) : undefined;
}

function overridesFrom(settings: BatchSettings, defaults: BatchSettings): BatchOverrides {
	return {
		output: changedKeys(settings.output, defaults.output),
		dither: changedKeys(settings.dither, defaults.dither),
		colorSpace: settings.colorSpace === defaults.colorSpace ? undefined : settings.colorSpace,
		effects: same(settings.effects, defaults.effects) ? undefined : settings.effects
	};
}

function settingsFor(item: BatchItem, defaults: BatchSettings): BatchSettings {
	const overrides = item.overrides ?? {};
	return {
		output: { ...defaults.output, ...overrides.output },
		dither: { ...defaults.dither, ...overrides.dither },
		colorSpace: overrides.colorSpace ?? defaults.colorSpace,
		effects: overrides.effects ?? defaults.effects
	};
}

function newId() {
	return Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');
}

function updateItem(id: string, change: (item: BatchItem) => BatchItem) {
	const current = batch.get();
	if (!current) return;
	batch.set({
		...current,
		items: current.items.map((item) => (item.id === id ? change(item) : item))
	});
}

/**
 * Record an editor edit: on an image with its own settings, as its overrides; otherwise, as the
 * new defaults every following image shares. A crop always stays with its image.
 */
function recordEdit() {
	const current = batch.get();
	if (applying || !current || loadedId !== current.selected) return;
	const item = current.items.find((candidate) => candidate.id === loadedId);
	if (!item) return;
	const settings = editorSettings();
	const crop = outputSettings.get().crop;
	const items = current.items.map((candidate) =>
		candidate === item
			? {
					...item,
					crop,
					overrides: item.overrides && overridesFrom(settings, current.defaults)
				}
			: candidate
	);
	batch.set({ ...current, items, defaults: item.overrides ? current.defaults : settings });
}

/** The output size `scale` gives the source on screen, or its `crop`, as the Dimensions panel sizes it. */
function sizeFor(scale: number, crop: CropRect | undefined) {
	const base = crop ?? sourceMeta.get();
	if (!base) return {};
	const scaleFactor = clampOutputScale(scale, base.width, base.height);
	return {
		...fitOutputSizeToBounds(
			Math.max(1, Math.round(base.width * scaleFactor)),
			Math.max(1, Math.round(base.height * scaleFactor))
		),
		scaleFactor
	};
}

/** Write `item`'s settings into the editor, sized for the source on screen. */
function applySettings(item: BatchItem, defaults: BatchSettings) {
	const settings = settingsFor(item, defaults);
	updateOutputSettings({
		...settings.output,
		crop: item.crop,
		...sizeFor(settings.output.scaleFactor, item.crop)
	});
	ditherSettings.set(settings.dither);
	colorSpace.set(settings.colorSpace);
	effectLayers.set(settings.effects);
}

/** Show `id` in the editor with its settings. Resolves true once the editor holds it. */
export async function selectBatchItem(id: string) {
	const current = batch.get();
	const item = current?.items.find((candidate) => candidate.id === id);
	const file = batchFiles.get().get(id);
	if (!current || !item || !file) return false;
	const generation = ++selectGeneration;
	loadedId = undefined;
	batch.set({ ...current, selected: id });
	applying = true;
	try {
		await setSourceFile(new File([file], item.path.split('/').at(-1) ?? item.path, file));
		if (generation !== selectGeneration) return false;
		// A new source resets the size and crop, so the image's settings go in after it.
		applySettings(item, current.defaults);
		loadedId = id;
		return true;
	} catch (error) {
		if (isSourceSuperseded(error)) return false;
		throw error;
	} finally {
		if (generation === selectGeneration) applying = false;
	}
}

/** Give the selected image its own settings, or return it to the defaults. */
export function setOwnSettings(own: boolean) {
	const current = batch.get();
	const item = selectedBatchItem.get();
	if (!current || !item || own === Boolean(item.overrides)) return;
	if (own) return updateItem(item.id, (candidate) => ({ ...candidate, overrides: {} }));
	const { overrides, ...following } = item;
	updateItem(item.id, () => following);
	applying = true;
	try {
		applySettings(following, current.defaults);
	} finally {
		applying = false;
	}
}

/**
 * Open every image in `files` as one batch, in natural path order, and show the first. The
 * editor's current settings become the defaults.
 */
export async function openBatch(files: readonly File[]) {
	const images = files
		.filter((file) => file.type.startsWith('image/') || IMAGE_EXTENSION.test(file.name))
		.map((file) => ({ file, path: file.webkitRelativePath || file.name }))
		.sort((left, right) =>
			left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' })
		);
	if (!images.length) throw new Error('That folder has no PNG, JPEG, WebP or GIF images.');
	const items = images.map(({ path }) => ({ id: newId(), path }));
	const blobs = new Map(items.map((item, index) => [item.id, images[index]!.file as Blob]));
	await saveBatchFiles(blobs);
	const root = images[0]!.path.split('/');
	batchFiles.set(blobs);
	batch.set({
		name: root.length > 1 ? root[0]! : 'Batch',
		defaults: editorSettings(),
		items,
		selected: items[0]!.id
	});
	await selectBatchItem(items[0]!.id);
}

/**
 * Give every image the position a positions file names for its path, replacing earlier positions
 * and anchors. Returns how many images it placed.
 */
export function loadPositions(value: unknown) {
	const current = batch.get();
	if (!current) return 0;
	const positions = parsePositions(value);
	const items = current.items.map((item) => ({
		...item,
		position: positionFor(positions, item.path)
	}));
	batch.set({ ...current, items, origins: {} });
	return items.filter((item) => item.position).length;
}

/**
 * Where an image's top-left corner falls relative to its group's (0, 0), in output pixels. Positions
 * scale with the default scale, so the images keep fitting together; a crop moves the corner.
 */
function offsetOf(item: BatchItem, scale: number): Point | undefined {
	if (!item.position) return undefined;
	return {
		x: Math.round((item.position.x + (item.crop?.x ?? 0)) * scale),
		y: Math.round((item.position.y + (item.crop?.y ?? 0)) * scale)
	};
}

/** The canvas pixel of an image's top-left corner, once its group is anchored. */
export function canvasOrigin(item: BatchItem, current: Batch): Point | undefined {
	const offset = offsetOf(item, current.defaults.output.scaleFactor);
	const origin = item.position && current.origins?.[item.position.group];
	return offset && origin && { x: origin.x + offset.x, y: origin.y + offset.y };
}

/** Anchor the selected image's group where a `.wplace` export of that image sits on the map. */
export function anchorSelected(file: unknown) {
	const current = batch.get();
	const item = selectedBatchItem.get();
	if (!current || !item) return;
	const offset = offsetOf(item, current.defaults.output.scaleFactor);
	if (!offset || !item.position) throw new Error('Load positions that include this image first.');
	const placed = wplaceOrigin(file);
	batch.set({
		...current,
		origins: {
			...current.origins,
			[item.position.group]: { x: placed.x - offset.x, y: placed.y - offset.y }
		}
	});
}

function dataUrl(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

/** Close the batch. The editor keeps the image it shows, as a single image. */
export async function closeBatch() {
	selectGeneration++;
	loadedId = undefined;
	applying = false;
	batch.set(null);
	batchFiles.set(new Map());
	await clearBatchFiles();
}

/** The output for the settings now on screen, once processing reaches it. */
function settledOutput(signal: AbortSignal) {
	return new Promise<ProcessedImage>((resolve, reject) => {
		const stops: (() => void)[] = [];
		const finish = (result: ProcessedImage | Error) => {
			for (const stop of stops) stop();
			signal.removeEventListener('abort', abort);
			if (result instanceof Error) reject(result);
			else resolve(result);
		};
		const abort = () => finish(signal.reason ?? new Error('Export cancelled.'));
		signal.addEventListener('abort', abort, { once: true });
		stops.push(
			processingError.listen((message) => message && finish(new Error(message))),
			exportable.subscribe((ready) => {
				const image = processedImage.get();
				if (ready && image) queueMicrotask(() => finish(image));
			})
		);
	});
}

/**
 * Process every image with its settings and download the indexed PNGs as one zip, at their folder
 * paths. Each image passes through the editor, so the files match what it shows. An image whose
 * group is anchored also gets a `.wplace` file at its place on the map. Returns the paths that
 * failed; the rest still export.
 */
export async function exportBatch(signal: AbortSignal) {
	const current = batch.get();
	if (!current) return [];
	const returnTo = current.selected;
	const files: { path: string; blob: Blob }[] = [];
	const failed: string[] = [];
	batchExport.set({ done: 0, total: current.items.length });
	try {
		for (const item of current.items) {
			signal.throwIfAborted();
			try {
				if (!(await selectBatchItem(item.id))) throw new Error(`Could not open ${item.path}.`);
				const image = await settledOutput(signal);
				const blob = await encodeIndexedPngOffThread(image, signal);
				const base = item.path.replace(/\.[^./]+$/, '');
				files.push({ path: `${base}.png`, blob });
				const origin = canvasOrigin(item, current);
				if (origin) {
					const size = { width: image.width, height: image.height };
					const template = wplaceFile(base, await dataUrl(blob), size, origin);
					files.push({ path: `${base}.wplace`, blob: new Blob([JSON.stringify(template)]) });
				}
			} catch (error) {
				if (signal.aborted) throw error;
				failed.push(item.path);
			}
			batchExport.set({ done: files.length + failed.length, total: current.items.length });
		}
		downloadBlob(await zipStored(files), `${current.name}-ditherette.zip`);
		return failed;
	} finally {
		batchExport.set(undefined);
		if (batch.get()?.items.some((item) => item.id === returnTo)) await selectBatchItem(returnTo);
	}
}

/**
 * Load the saved batch files and start routing editor edits into the batch. The editor restores
 * the selected image and its settings on its own, so they are already in place.
 */
export function startBatch() {
	const stops = [outputSettings, ditherSettings, colorSpace, effectLayers].map((store) =>
		store.listen(recordEdit)
	);
	const saved = batch.get();
	if (saved)
		void loadBatchFiles().then((files) => {
			if (batch.get() !== saved) return;
			batchFiles.set(files);
			loadedId = saved.selected;
		});
	return () => {
		for (const stop of stops) stop();
		loadedId = undefined;
	};
}
