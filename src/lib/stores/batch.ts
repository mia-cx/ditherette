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
import { scaledOutputSize } from '$lib/processing/types';
import {
	colorSpace,
	ditherSettings,
	outputSettings,
	processedImage,
	processingError,
	selectedPalette,
	sourceMeta,
	updateOutputSettings
} from './app';
import { effectLayers, type EffectLayer } from './effects';
import {
	IMAGE_EXTENSION,
	fitsCanvas,
	parsePositions,
	positionsFor,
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

/** Where one image of a group sits on the map: the canvas pixel of the source pixel it starts at. */
export type Anchor = { canvas: Point; source: Point };

export type Batch = {
	name: string;
	defaults: BatchSettings;
	items: BatchItem[];
	selected: string;
	/** Each placed group's anchor, from a `.wplace` export of one of its images. */
	anchors?: Record<string, Anchor>;
};

const IMAGE_TYPE = /^image\/(png|jpeg|webp|gif)$/;

export const batch = persistentAtom<Batch | null>('ditherette:batch', null, {
	encode: JSON.stringify,
	decode: (encoded) => {
		try {
			const saved = JSON.parse(encoded) as Batch | null;
			if (!saved) return null;
			// Batches saved before stretching existed have none, which means 1.
			const output = { stretch: 1, ...saved.defaults.output };
			return { ...saved, defaults: { ...saved.defaults, output } };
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
/** Each image's latest finished output, for the group view. */
export const batchOutputs = atom<ReadonlyMap<string, ProcessedImage>>(new Map());
/** Images whose kept output predates an edit that reaches them; the group view still shows it, dimmed. */
export const staleOutputs = atom<ReadonlySet<string>>(new Set());
/** The position group Preview shows in place of a single image. */
export const viewedGroup = atom<string | undefined>();
/** Progress while the group view renders the images with no current output. */
export const groupRender = atom<{ done: number; total: number } | undefined>();

/** The item whose settings the editor shows; edits route to it only while this matches. */
let loadedId: string | undefined;
/** Set while the editor's stores are written for a batch, so those writes aren't edits. */
let applying = false;
let selectGeneration = 0;
/** The running export; closing or replacing the folder stops it before it can download. */
let activeExport: AbortController | undefined;
/** The running group render. */
let activeGroupRender: AbortController | undefined;
/** Stops a group render without reloading the selected image, because something else takes over. */
const HANDED_OVER = Symbol('handed over');

const same = (left: unknown, right: unknown) =>
	left === right || JSON.stringify(left) === JSON.stringify(right);

function editorSettings(): BatchSettings {
	const { width, height, crop, ...output } = outputSettings.get();
	return {
		output: { stretch: 1, ...output },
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
	const output = { ...defaults.output, ...overrides.output };
	return {
		// The lock and the stretch can come from different places, and a locked image has no stretch.
		output: output.lockAspect ? { ...output, stretch: 1 } : output,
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
	// A size limit can cap this image's scale; an unrelated edit must not save the capped scale.
	const requested = settingsFor(item, current.defaults).output.scaleFactor;
	const capped = (base: CropRect | undefined) => {
		const size = base ?? sourceMeta.get();
		return size && scaledOutputSize(size, requested, settings.output.stretch).scaleFactor;
	};
	if ([item.crop, crop].map(capped).includes(settings.output.scaleFactor))
		settings.output.scaleFactor = requested;
	const items = current.items.map((candidate) =>
		candidate === item
			? {
					...item,
					crop,
					overrides: item.overrides && overridesFrom(settings, current.defaults)
				}
			: candidate
	);
	const defaultsMoved = !item.overrides && !same(settings, current.defaults);
	batch.set({ ...current, items, defaults: item.overrides ? current.defaults : settings });
	// Defaults reach every image, including the settings an image with its own settings inherits.
	dateOutputs(defaultsMoved ? current.items.map(({ id }) => id) : [item.id]);
}

/** Mark the kept outputs of `ids` out of date, now that their settings changed. */
function dateOutputs(ids: Iterable<string>) {
	const outputs = batchOutputs.get();
	const stale = new Set(staleOutputs.get());
	for (const id of ids) if (outputs.has(id)) stale.add(id);
	if (stale.size !== staleOutputs.get().size) staleOutputs.set(stale);
}

/** Forget every kept output, as when the folder changes. */
function clearOutputs() {
	batchOutputs.set(new Map());
	staleOutputs.set(new Set());
}

/** Write `item`'s settings into the editor, sized for the source on screen. */
function applySettings(item: BatchItem, defaults: BatchSettings) {
	const settings = settingsFor(item, defaults);
	const base = item.crop ?? sourceMeta.get();
	updateOutputSettings({
		...settings.output,
		crop: item.crop,
		...(base && scaledOutputSize(base, settings.output.scaleFactor, settings.output.stretch))
	});
	ditherSettings.set(settings.dither);
	colorSpace.set(settings.colorSpace);
	effectLayers.set(settings.effects);
}

/**
 * Load `item`'s image into the editor, then `commit` the batch that shows it and apply the image's
 * settings. When the image fails to load, or a newer selection wins, the batch and the editor keep
 * what they showed. Resolves true once the editor holds the image.
 */
async function show(item: BatchItem, file: Blob, commit: () => Batch) {
	const generation = ++selectGeneration;
	const previous = loadedId;
	loadedId = undefined;
	applying = true;
	try {
		await setSourceFile(new File([file], item.path.split('/').at(-1) ?? item.path, file));
		if (generation !== selectGeneration) return false;
		// A new source resets the size and crop, so the image's settings go in after it.
		applySettings(item, commit().defaults);
		loadedId = item.id;
		return true;
	} catch (error) {
		if (generation === selectGeneration) loadedId = previous;
		if (isSourceSuperseded(error)) return false;
		const reason = error instanceof Error ? ` ${error.message}` : '';
		throw new Error(`Couldn't open ${item.path}.${reason}`, { cause: error });
	} finally {
		if (generation === selectGeneration) applying = false;
	}
}

/** Show `id` in the editor with its settings. Resolves true once the editor holds it. */
export async function selectBatchItem(id: string) {
	const item = batch.get()?.items.find((candidate) => candidate.id === id);
	const file = batchFiles.get().get(id);
	if (!item || !file) return false;
	return show(item, file, () => {
		// Closing the folder starts a newer selection, so the batch is still open here.
		const next = { ...batch.get()!, selected: id };
		batch.set(next);
		return next;
	});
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
 * Open every PNG, JPEG, WebP and GIF in `files` as one batch, in natural path order, and show the
 * first. The editor's current settings become the defaults. When the first image fails to load,
 * the open folder stays.
 */
export async function openBatch(files: readonly File[]) {
	const images = files
		.filter((file) => IMAGE_TYPE.test(file.type) || IMAGE_EXTENSION.test(file.name))
		.map((file) => ({ file, path: file.webkitRelativePath || file.name }))
		.sort((left, right) =>
			left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' })
		);
	if (!images.length) throw new Error('That folder has no PNG, JPEG, WebP or GIF images.');
	const items = images.map(({ path }) => ({ id: newId(), path }));
	const blobs = new Map(items.map((item, index) => [item.id, images[index]!.file as Blob]));
	const root = images[0]!.path.split('/');
	const settings = editorSettings();
	const opened: Batch = {
		name: root.length > 1 ? root[0]! : 'Batch',
		// The image on screen may be stretched; a folder starts in proportion, like any new source.
		defaults: { ...settings, output: { ...settings.output, lockAspect: true, stretch: 1 } },
		items,
		selected: items[0]!.id
	};
	const shown = await show(items[0]!, images[0]!.file, () => {
		activeExport?.abort(new Error('Another folder opened.'));
		leaveGroup({ handOver: true });
		clearOutputs();
		batchFiles.set(blobs);
		batch.set(opened);
		return opened;
	});
	if (shown) await saveBatchFiles(blobs);
}

/**
 * Give every image the position a positions file names for its path, replacing earlier positions
 * and anchors. Returns how many images it placed, and whether some fit several groups equally;
 * when none match, the batch keeps what it had.
 */
export function loadPositions(value: unknown) {
	const current = batch.get();
	if (!current) return { placed: 0, ambiguous: false };
	const { found, ambiguous } = positionsFor(
		parsePositions(value),
		current.items.map((item) => item.path)
	);
	const items = current.items.map((item, index) => ({ ...item, position: found[index] }));
	const placed = items.filter((item) => item.position).length;
	if (placed) batch.set({ ...current, items, anchors: {} });
	return { placed, ambiguous };
}

/** The source pixel an image's output starts at, in its group's coordinates; a crop moves it. */
function sourceCorner(item: BatchItem): Point | undefined {
	if (!item.position) return undefined;
	return { x: item.position.x + (item.crop?.x ?? 0), y: item.position.y + (item.crop?.y ?? 0) };
}

/** Output pixels per source pixel on each axis at the default settings, which place every group. */
export function groupScale({ defaults: { output } }: Batch): Point {
	return { x: output.scaleFactor * (output.stretch ?? 1), y: output.scaleFactor };
}

/**
 * The canvas pixel of an image's top-left corner, once its group is anchored. Groups follow the
 * default scale, measured from the anchor, so the anchoring image stays where it was placed.
 */
export function canvasOrigin(item: BatchItem, current: Batch): Point | undefined {
	const corner = sourceCorner(item);
	const anchor = item.position && current.anchors?.[item.position.group];
	if (!corner || !anchor) return undefined;
	const scale = groupScale(current);
	const toCanvas = (axis: 'x' | 'y') =>
		anchor.canvas[axis] +
		Math.round(corner[axis] * scale[axis]) -
		Math.round(anchor.source[axis] * scale[axis]);
	return { x: toCanvas('x'), y: toCanvas('y') };
}

/** Whether `item` has its own scale or stretch, so it no longer lines up with its group. */
export function hasOwnScale(item: BatchItem, { defaults }: Batch) {
	const { output } = settingsFor(item, defaults);
	return (
		output.scaleFactor !== defaults.output.scaleFactor || output.stretch !== defaults.output.stretch
	);
}

/** Anchor the selected image's group where a `.wplace` export of that image sits on the map. */
export function anchorSelected(file: unknown) {
	const current = batch.get();
	const item = selectedBatchItem.get();
	if (!current || !item) return;
	const source = sourceCorner(item);
	if (!source || !item.position) throw new Error('Load positions that include this image first.');
	const canvas = wplaceOrigin(file);
	batch.set({
		...current,
		anchors: { ...current.anchors, [item.position.group]: { canvas, source } }
	});
}

/**
 * Unique output paths without extension. Images that share a name keep their source extension,
 * and any name still taken gets a number.
 */
function outputBases(items: readonly BatchItem[]) {
	const bases = items.map((item) => item.path.replace(IMAGE_EXTENSION, ''));
	const counts = new Map<string, number>();
	for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
	const used = new Set<string>();
	return bases.map((base, index) => {
		const stem = counts.get(base)! > 1 ? items[index]!.path : base;
		let name = stem;
		for (let copy = 2; used.has(name); copy++) name = `${stem} (${copy})`;
		used.add(name);
		return name;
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
	activeExport?.abort(new Error('The folder closed.'));
	leaveGroup({ handOver: true });
	selectGeneration++;
	loadedId = undefined;
	applying = false;
	batch.set(null);
	batchFiles.set(new Map());
	clearOutputs();
	await clearBatchFiles();
}

/** Stop rendering the viewed group; the editor goes back to the selected image unless `reason` hands it over. */
export function stopGroupRender(reason: unknown = new Error('Stopped.')) {
	activeGroupRender?.abort(reason);
}

/**
 * Go back from the group view to the selected image. Pass `handOver` when the caller loads an
 * image of its own next, so the selected one doesn't reload over it.
 */
export function leaveGroup({ handOver = false } = {}) {
	viewedGroup.set(undefined);
	if (activeGroupRender) return stopGroupRender(handOver ? HANDED_OVER : undefined);
	// A running export owns the editor and returns to the selection itself.
	if (handOver || activeExport) return;
	const selected = batch.get()?.selected;
	if (selected && loadedId !== selected) void selectBatchItem(selected);
}

/**
 * Show `group` in Preview, then render each of its images with no current output. Each passes
 * through the editor as in export, without changing the selection, which the editor shows again
 * once rendering ends.
 */
export async function viewGroup(group: string) {
	stopGroupRender(HANDED_OVER);
	viewedGroup.set(group);
	const current = batch.get();
	if (!current || activeExport) return;
	const outputs = batchOutputs.get();
	const stale = staleOutputs.get();
	const missing = current.items.filter(
		(item) => item.position?.group === group && (!outputs.has(item.id) || stale.has(item.id))
	);
	const controller = new AbortController();
	activeGroupRender = controller;
	groupRender.set(missing.length ? { done: 0, total: missing.length } : undefined);
	try {
		for (const [index, item] of missing.entries()) {
			if (controller.signal.aborted) break;
			const file = batchFiles.get().get(item.id);
			try {
				// Committing the batch unchanged keeps the selection, so edits made meanwhile aren't routed here.
				if (file && (await show(item, file, () => batch.get()!)))
					await settledOutput(controller.signal);
			} catch {
				// A room that fails to render stays blank; the rest still render.
				if (controller.signal.aborted) break;
			}
			groupRender.set({ done: index + 1, total: missing.length });
		}
	} finally {
		if (activeGroupRender === controller) {
			activeGroupRender = undefined;
			groupRender.set(undefined);
		}
		const selected = batch.get()?.selected;
		if (controller.signal.reason !== HANDED_OVER && selected && loadedId !== selected)
			await selectBatchItem(selected);
	}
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
 * group is anchored also gets a `.wplace` file at its place on the map, when it still lines up with
 * its group and fits on the canvas. Returns the paths that failed, and the anchored paths that got
 * no `.wplace` file; the rest still export. Closing or replacing the folder cancels the export.
 */
export async function exportBatch(signal: AbortSignal) {
	const current = batch.get();
	if (!current) return { failed: [], unplaced: [] };
	const returnTo = current.selected;
	stopGroupRender(HANDED_OVER);
	const controller = new AbortController();
	activeExport = controller;
	const stop = AbortSignal.any([signal, controller.signal]);
	const bases = outputBases(current.items);
	const files: { path: string; blob: Blob }[] = [];
	const failed: string[] = [];
	const unplaced: string[] = [];
	const total = current.items.length;
	batchExport.set({ done: 0, total });
	try {
		for (const [index, item] of current.items.entries()) {
			stop.throwIfAborted();
			try {
				if (!(await selectBatchItem(item.id))) throw new Error(`Could not open ${item.path}.`);
				const image = await settledOutput(stop);
				const blob = await encodeIndexedPngOffThread(image, stop);
				const base = bases[index]!;
				files.push({ path: `${base}.png`, blob });
				const origin = canvasOrigin(item, current);
				if (origin) {
					const size = { width: image.width, height: image.height };
					// On the group's grid an image spans from its rounded left edge to its rounded right
					// edge at the default scale; any other size overlaps its neighbours or leaves gaps.
					const scale = groupScale(current);
					const source = item.crop ?? sourceMeta.get();
					const corner = sourceCorner(item)!;
					const span = (axis: 'x' | 'y', length: number) =>
						Math.round((corner[axis] + length) * scale[axis]) -
						Math.round(corner[axis] * scale[axis]);
					const onGrid =
						source &&
						size.width === span('x', source.width) &&
						size.height === span('y', source.height);
					if (!onGrid || !fitsCanvas(origin, size)) unplaced.push(item.path);
					else {
						const template = wplaceFile(base, await dataUrl(blob), size, origin);
						files.push({ path: `${base}.wplace`, blob: new Blob([JSON.stringify(template)]) });
					}
				}
			} catch (error) {
				if (stop.aborted) throw error;
				failed.push(item.path);
			}
			batchExport.set({ done: index + 1, total });
		}
		const zip = await zipStored(files);
		// Cancelling while the archive assembles still stops the download.
		stop.throwIfAborted();
		downloadBlob(zip, `${current.name}-ditherette.zip`);
		return { failed, unplaced };
	} finally {
		if (activeExport === controller) activeExport = undefined;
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
	stops.push(
		// Keep each finished output for the group view.
		exportable.subscribe((ready) => {
			const image = processedImage.get();
			if (!ready || !image || !loadedId) return;
			batchOutputs.set(new Map(batchOutputs.get()).set(loadedId, image));
			const stale = new Set(staleOutputs.get());
			if (stale.delete(loadedId)) staleOutputs.set(stale);
		}),
		// The palette is editor-wide, so a change dates every output.
		selectedPalette.listen(() => dateOutputs(batchOutputs.get().keys()))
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
