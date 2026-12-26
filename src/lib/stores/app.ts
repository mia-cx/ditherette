import { computed, atom } from 'nanostores';
import { persistentAtom, persistentJSON } from '@nanostores/persistent';
import type { ScopeModel } from '$lib/scopes/colour';
import type { ScopeKind } from '$lib/scopes/scopes';
import { releaseLevels, type PreviewLevel } from '$lib/processing/output-preview';
import {
	TRANSPARENT_KEY,
	WPLACE,
	WPLACE_PALETTE_NAME,
	defaultEnabledState,
	enabledPalette,
	paletteColorEnabled,
	paletteEnabledKey,
	paletteMatteKey
} from '$lib/palette/wplace';
import {
	appendMetricsSample,
	summarizeTimingHistory,
	type ProcessingMetricsSample
} from '$lib/processing/metrics';
import type {
	ColorSpaceId,
	DitherSettings,
	OutputSettings,
	Palette,
	PaletteColor,
	ProcessedImage,
	SourceImageRecord
} from '$lib/processing/types';
import { MAX_ADAPTIVE_SAMPLE_SIZE } from '$lib/processing/types';

export const outputSettings = persistentJSON<OutputSettings>('ditherette:output', {
	width: 512,
	height: 512,
	lockAspect: true,
	resize: 'bilinear',
	alphaMode: 'preserve',
	alphaThreshold: 0,
	matteKey: '#FFFFFF',
	autoSizeOnUpload: false,
	scaleFactor: 1,
	stretch: 1
});

/** Whether exports post the anonymous settings-and-measurements event. */
export const shareExportData = persistentJSON<boolean>('ditherette:share-export-data', true);

const DEFAULT_DITHER_SETTINGS: DitherSettings = {
	algorithm: 'none',
	strength: 100,
	placement: 'everywhere',
	placementSampleSize: 64,
	placementContrastThreshold: 12,
	serpentine: true,
	seed: 0xc0ffee42,
	useColorSpace: false
};

/**
 * Shape a persisted dither object into current settings. Keys from removed settings are dropped,
 * `placement` falls back to the legacy `coverage` split like the panel once did, and missing or
 * non-finite area-placement controls become the defaults. The result always differs in identity
 * from anything saved before area placement, so stale adaptive outputs are regenerated.
 */
export function normalizeDitherSettings(value: unknown): DitherSettings {
	const stored: Record<string, unknown> =
		typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
	const coverage = stored.coverage;
	const placement = stored.placement;
	const sampleSize = stored.placementSampleSize;
	const contrast = stored.placementContrastThreshold;
	return {
		...DEFAULT_DITHER_SETTINGS,
		...(typeof stored.algorithm === 'string'
			? { algorithm: stored.algorithm as DitherSettings['algorithm'] }
			: {}),
		...(typeof stored.strength === 'number' ? { strength: stored.strength } : {}),
		placement:
			placement === 'everywhere' || placement === 'adaptive'
				? placement
				: coverage === 'full'
					? 'everywhere'
					: 'adaptive',
		placementSampleSize:
			typeof sampleSize === 'number' && Number.isFinite(sampleSize)
				? Math.min(MAX_ADAPTIVE_SAMPLE_SIZE, Math.max(4, Math.round(sampleSize)))
				: DEFAULT_DITHER_SETTINGS.placementSampleSize,
		placementContrastThreshold:
			typeof contrast === 'number' && Number.isFinite(contrast)
				? Math.min(100, Math.max(0, contrast))
				: DEFAULT_DITHER_SETTINGS.placementContrastThreshold,
		...(typeof stored.serpentine === 'boolean' ? { serpentine: stored.serpentine } : {}),
		...(typeof stored.seed === 'number' ? { seed: stored.seed } : {}),
		...(typeof stored.useColorSpace === 'boolean' ? { useColorSpace: stored.useColorSpace } : {}),
		...(coverage === 'full' || coverage === 'transitions' || coverage === 'edges'
			? { coverage }
			: {})
	};
}

export const ditherSettings = persistentAtom<DitherSettings>(
	'ditherette:dither',
	DEFAULT_DITHER_SETTINGS,
	{
		encode: JSON.stringify,
		decode: (raw) => {
			try {
				return normalizeDitherSettings(JSON.parse(raw));
			} catch {
				// Corrupted saved JSON must not prevent the editor from starting.
				return DEFAULT_DITHER_SETTINGS;
			}
		}
	}
);

export const colorSpace = persistentJSON<ColorSpaceId>('ditherette:color-space', 'oklab');

export type PreviewMode = 'side-by-side' | 'ab-reveal';
export type PreviewSettings = {
	mode?: PreviewMode;
	/** Show the Source half with the enabled effects applied. */
	sourceEffects?: boolean;
	revealValue?: number;
	zoom?: number;
	panX?: number;
	panY?: number;
	frameWidth?: number;
	frameHeight?: number;
	originX?: number;
	originY?: number;
};

export const previewSettings = persistentJSON<PreviewSettings>('ditherette:preview', {});
export const uiSettings = persistentJSON<{
	desktopDitherFiltersOpen?: boolean;
	controlAccordionSections?: string[];
	/** The Scopes window's scope, its colour model, and which pipeline stages it plots. */
	scopes?: {
		scope: ScopeKind;
		model: ScopeModel;
		source: boolean;
		effects?: boolean;
		output: boolean;
		vectorZoom: number;
	};
}>('ditherette:ui', {});
export const activePaletteName = persistentJSON<string>(
	'ditherette:active-palette',
	WPLACE_PALETTE_NAME
);
export const customPalettes = persistentJSON<Palette[]>('ditherette:custom-palettes', []);

export const MAX_TAGS_PER_COLOR = 16;
export const MAX_TAG_LENGTH = 32;
export const MAX_PALETTE_NAME_LENGTH = 64;
export const MAX_COLOR_NAME_LENGTH = 64;

export const paletteEnabled = persistentJSON<Record<string, boolean>>(
	'ditherette:palette-enabled',
	defaultEnabledState()
);

const TRANSPARENT_COLOR: PaletteColor = {
	name: 'Transparent',
	key: TRANSPARENT_KEY,
	kind: 'transparent'
};

function withTransparentSwatch(palette: Palette): Palette {
	const visible = palette.colors.filter((color) => color.key !== TRANSPARENT_KEY);
	return { ...palette, colors: [...visible, TRANSPARENT_COLOR] };
}

export const palettes = computed(customPalettes, (custom) => [
	WPLACE,
	...custom.map(withTransparentSwatch)
]);
export const activePalette = computed([activePaletteName, customPalettes], (name, custom) => {
	const palette = custom.find((item) => item.name === name);
	return palette ? withTransparentSwatch(palette) : WPLACE;
});
export const selectedPalette = computed([activePalette, paletteEnabled], (palette, enabled) =>
	enabledPalette(palette, enabled)
);

/**
 * `output` as processing applies it to `palette`. The matte key resolves against every colour of
 * the palette, hidden ones included, so a hidden exact colour keeps the disabled-matte fallback
 * instead of turning into its corrected Wplace partner.
 */
export function paletteOutputSettings(output: OutputSettings, palette: Palette): OutputSettings {
	const matteKey = paletteMatteKey(palette.colors, output.matteKey);
	return matteKey && matteKey !== output.matteKey ? { ...output, matteKey } : output;
}

export type SourceMeta = Omit<SourceImageRecord, 'blob'>;

export const sourceMeta = atom<SourceMeta | undefined>();
export const sourceObjectUrl = atom<string | undefined>();
export const sourceImageData = atom<ImageData | undefined>();
/** Set when the source needed canvas readback and this browser adds noise to it. */
export const sourceWarning = atom<string | undefined>();
export const processedImage = atom<ProcessedImage | undefined>();
/** The zoom levels of `image`, the processed output they belong to. Set with `setOutputPreview`. */
export const outputPreview = atom<{ image: ProcessedImage; levels: PreviewLevel[] } | undefined>();

/** Replace the output preview, releasing the levels it replaces. */
export function setOutputPreview(
	next: { image: ProcessedImage; levels: PreviewLevel[] } | undefined
) {
	const previous = outputPreview.get();
	if (previous && previous.levels !== next?.levels) releaseLevels(previous.levels);
	outputPreview.set(next);
}
// Levels belong to one output: when the output changes or clears without them, they go too.
processedImage.listen((image) => {
	if (outputPreview.get() && outputPreview.get()?.image !== image) setOutputPreview(undefined);
});
export const processingProgress = atom<
	| {
			stage: string;
			progress: number;
			completed?: number;
			total?: number;
	  }
	| undefined
>();
export const processingError = atom<string | undefined>();
export const currentProcessingMetrics = atom<ProcessingMetricsSample | undefined>();
export const processingMetricsHistory = atom<ProcessingMetricsSample[]>([]);
export const processingTimingSummary = computed(processingMetricsHistory, summarizeTimingHistory);

export function recordProcessingMetrics(sample: ProcessingMetricsSample) {
	currentProcessingMetrics.set(sample);
	processingMetricsHistory.set(appendMetricsSample(processingMetricsHistory.get(), sample));
}

export function clearProcessingMetrics() {
	currentProcessingMetrics.set(undefined);
	processingMetricsHistory.set([]);
}

export const hasImage = computed(sourceMeta, (source) => Boolean(source));
export const activeColorCount = computed(selectedPalette, (palette) => palette.length);

function shallowEqual<T extends object>(left: T, right: T) {
	const leftKeys = Object.keys(left) as Array<keyof T>;
	const rightKeys = Object.keys(right) as Array<keyof T>;
	return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key]);
}

function cropRectEqual(left: OutputSettings['crop'], right: OutputSettings['crop']) {
	if (!left || !right) return left === right;
	return (
		left.x === right.x &&
		left.y === right.y &&
		left.width === right.width &&
		left.height === right.height
	);
}

function outputSettingsEqual(left: OutputSettings, right: OutputSettings) {
	return (
		shallowEqual({ ...left, crop: undefined }, { ...right, crop: undefined }) &&
		cropRectEqual(left.crop, right.crop)
	);
}

function normalizeHex(hex: string) {
	const trimmed = hex.trim();
	const expanded = /^#[0-9a-fA-F]{3}$/.test(trimmed)
		? `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
		: trimmed;
	if (!/^#[0-9a-fA-F]{6}$/.test(expanded)) throw new Error('Use #RGB or #RRGGBB hex.');
	return expanded.toUpperCase();
}

function hexToRgb(hex: string) {
	return {
		r: Number.parseInt(hex.slice(1, 3), 16),
		g: Number.parseInt(hex.slice(3, 5), 16),
		b: Number.parseInt(hex.slice(5, 7), 16)
	};
}

function activeCustomPalette() {
	const palette = activePalette.get();
	if (palette.source !== 'custom')
		throw new Error('Duplicate or create a custom palette before editing.');
	return palette;
}

function paletteWithTransparent(palette: Palette) {
	return palette.source === 'custom' ? withTransparentSwatch(palette) : palette;
}

function normalizedPaletteEnabledState(
	custom: readonly Palette[],
	enabled: Record<string, boolean>
): Record<string, boolean> {
	return Object.fromEntries(
		[WPLACE, ...custom.map(paletteWithTransparent)].flatMap((palette) =>
			palette.colors.map((color) => [
				paletteEnabledKey(palette.name, color.key),
				paletteColorEnabled(enabled, palette.name, color.key)
			])
		)
	);
}

function setCustomPalettes(nextPalettes: Palette[], enabled = paletteEnabled.get()) {
	customPalettes.set(nextPalettes);
	paletteEnabled.set(normalizedPaletteEnabledState(nextPalettes, enabled));
}

function setCustomPalette(nextPalette: Palette) {
	setCustomPalettes(
		customPalettes
			.get()
			.map((palette) => (palette.name === nextPalette.name ? nextPalette : palette))
	);
}

function cleanPaletteName(name: string) {
	return name.trim().slice(0, MAX_PALETTE_NAME_LENGTH) || 'Custom palette';
}

function cleanColorName(name: string, fallback: string) {
	return name.trim().slice(0, MAX_COLOR_NAME_LENGTH) || fallback;
}

/** A free palette name from `baseName`, avoiding saved palettes and any `reserved` names. */
function uniquePaletteName(baseName: string, reserved: ReadonlySet<string> = new Set()) {
	const names = new Set([...palettes.get().map((palette) => palette.name), ...reserved]);
	const name = cleanPaletteName(baseName);
	if (!names.has(name)) return name;
	let suffix = 2;
	while (names.has(`${name} ${suffix}`)) suffix++;
	return `${name} ${suffix}`;
}

export function cleanPaletteTags(tags: readonly string[] = []) {
	return [...new Set(tags.map((tag) => tag.trim().slice(0, MAX_TAG_LENGTH)).filter(Boolean))].slice(
		0,
		MAX_TAGS_PER_COLOR
	);
}

function visibleCustomColor(name: string, hex: string, tags: readonly string[] = []): PaletteColor {
	const key = normalizeHex(hex);
	const clean = cleanPaletteTags(tags);
	return { name: cleanColorName(name, key), key, rgb: hexToRgb(key), kind: 'custom', tags: clean };
}

function currentOutputSettings() {
	const settings = { ...outputSettings.get() } as OutputSettings & { fit?: unknown };
	delete settings.fit;
	return settings;
}

export function updateOutputSettings(patch: Partial<OutputSettings>) {
	const current = currentOutputSettings();
	const next = { ...current, ...patch };
	if (outputSettingsEqual(current, next)) return;
	// Crop changes alter the source frame itself, so the previous output should not be displayed.
	if ('crop' in patch && !cropRectEqual(current.crop, next.crop)) processedImage.set(undefined);
	outputSettings.set(next);
}

export function updateDitherSettings(patch: Partial<DitherSettings>) {
	const next = { ...ditherSettings.get(), ...patch };
	if (!shallowEqual(ditherSettings.get(), next)) ditherSettings.set(next);
}

export function updatePreviewSettings(patch: Partial<PreviewSettings>) {
	const next = { ...previewSettings.get(), ...patch };
	if (!shallowEqual(previewSettings.get(), next)) previewSettings.set(next);
}

export function setPaletteColorEnabled(
	key: string,
	enabled: boolean,
	paletteName = activePalette.get().name
) {
	const stateKey = paletteEnabledKey(paletteName, key);
	if (paletteColorEnabled(paletteEnabled.get(), paletteName, key) === enabled) return;
	paletteEnabled.set({ ...paletteEnabled.get(), [stateKey]: enabled });
}

export function setAllPaletteColors(enabled: boolean) {
	const palette = activePalette.get();
	paletteEnabled.set({
		...paletteEnabled.get(),
		...Object.fromEntries(
			palette.colors.map((color) => [paletteEnabledKey(palette.name, color.key), enabled])
		)
	});
}

export function togglePaletteColors() {
	const palette = activePalette.get();
	const current = paletteEnabled.get();
	paletteEnabled.set({
		...current,
		...Object.fromEntries(
			palette.colors.map((color) => {
				const key = paletteEnabledKey(palette.name, color.key);
				return [key, !paletteColorEnabled(current, palette.name, color.key)];
			})
		)
	});
}

export function duplicateActivePalette(name = `${activePalette.get().name} Copy`) {
	const source = activePalette.get();
	const nextName = uniquePaletteName(name);
	const currentEnabled = paletteEnabled.get();
	const nextPalette: Palette = {
		name: nextName,
		source: 'custom',
		colors: source.colors.map((color) => ({
			...color,
			kind: color.kind === 'transparent' ? 'transparent' : 'custom'
		}))
	};
	setCustomPalettes([...customPalettes.get(), nextPalette], {
		...currentEnabled,
		...Object.fromEntries(
			nextPalette.colors.map((color) => [
				paletteEnabledKey(nextName, color.key),
				paletteColorEnabled(currentEnabled, source.name, color.key)
			])
		)
	});
	activePaletteName.set(nextName);
	return nextPalette;
}

export function createCustomPalette(name: string) {
	const nextName = uniquePaletteName(name);
	const nextPalette: Palette = {
		name: nextName,
		source: 'custom',
		colors: [{ name: 'Transparent', key: TRANSPARENT_KEY, kind: 'transparent' }]
	};
	setCustomPalettes([...customPalettes.get(), nextPalette]);
	activePaletteName.set(nextName);
	setPaletteColorEnabled(TRANSPARENT_KEY, true, nextName);
	return nextPalette;
}

export function addColorToActivePalette(name: string, hex: string, tags: readonly string[] = []) {
	const palette = activeCustomPalette();
	if (palette.colors.length >= 256) throw new Error('Palettes can contain at most 256 colours.');
	const color = visibleCustomColor(name, hex, tags);
	if (palette.colors.some((existing) => existing.key === color.key))
		throw new Error(`${color.key} already exists in this palette.`);
	setCustomPalette({
		...palette,
		colors: [
			...palette.colors.filter((c) => c.key !== TRANSPARENT_KEY),
			color,
			...palette.colors.filter((c) => c.key === TRANSPARENT_KEY)
		]
	});
	setPaletteColorEnabled(color.key, true, palette.name);
	return color;
}

export function duplicateActivePaletteColor(
	key: string,
	name: string,
	hex: string,
	tags: readonly string[] = []
) {
	const palette = activeCustomPalette();
	const current = palette.colors.find((color) => color.key === key);
	if (!current || current.kind === 'transparent')
		throw new Error('Only custom visible colours can be duplicated.');
	return addColorToActivePalette(name, hex, tags);
}

export function editActivePaletteColor(
	key: string,
	name: string,
	hex: string,
	tags: readonly string[] = []
) {
	const palette = activeCustomPalette();
	const current = palette.colors.find((color) => color.key === key);
	if (!current || current.kind === 'transparent')
		throw new Error('Only custom visible colours can be edited.');
	const nextColor = visibleCustomColor(name, hex, tags);
	if (nextColor.key !== key && palette.colors.some((color) => color.key === nextColor.key))
		throw new Error(`${nextColor.key} already exists in this palette.`);
	const enabled = paletteColorEnabled(paletteEnabled.get(), palette.name, key);
	setCustomPalette({
		...palette,
		colors: palette.colors.map((color) => (color.key === key ? nextColor : color))
	});
	setPaletteColorEnabled(nextColor.key, enabled, palette.name);
	return nextColor;
}

export function deleteActivePaletteColors(keys: string[]) {
	const palette = activeCustomPalette();
	const removable = new Set(keys.filter((key) => key !== TRANSPARENT_KEY));
	setCustomPalette({
		...palette,
		colors: palette.colors.filter((color) => !removable.has(color.key))
	});
}

export function deleteCustomPalette(name: string) {
	const custom = customPalettes.get();
	if (!custom.some((palette) => palette.name === name))
		throw new Error(`${name} is not a custom palette.`);
	setCustomPalettes(custom.filter((palette) => palette.name !== name));
	if (activePaletteName.get() === name) activePaletteName.set(WPLACE_PALETTE_NAME);
}

export function deleteActiveCustomPalette() {
	deleteCustomPalette(activeCustomPalette().name);
}

export function previewCustomPaletteImport(value: unknown) {
	const records = Array.isArray(value) ? value : [value];
	const parsed = records.map((record) => parseImportedPalette(record));
	const importedNames = new Set<string>();
	for (const palette of parsed) {
		if (importedNames.has(palette.name))
			throw new Error(`Palette import contains duplicate palette name: ${palette.name}.`);
		importedNames.add(palette.name);
	}
	// The built-in palette stays immutable; importing it adds an editable copy, as Duplicate does,
	// named around both saved palettes and the rest of this batch.
	const palettes = parsed.map((palette) =>
		palette.name === WPLACE_PALETTE_NAME
			? { ...palette, name: uniquePaletteName(`${palette.name} Copy`, importedNames) }
			: palette
	);
	const currentNames = new Set(customPalettes.get().map((palette) => palette.name));
	return {
		palettes,
		overwrites: palettes
			.filter((palette) => currentNames.has(palette.name))
			.map((palette) => palette.name)
	};
}

export function importCustomPaletteData(value: unknown) {
	const { palettes: imported } = previewCustomPaletteImport(value);
	const currentPalettes = customPalettes.get();
	const existing = new Map(currentPalettes.map((palette) => [palette.name, palette]));
	const currentEnabled = paletteEnabled.get();
	const nextEnabled: Record<string, boolean> = { ...currentEnabled };
	for (const palette of imported) {
		const previous = existing.get(palette.name);
		existing.set(palette.name, palette);
		for (const color of palette.colors) {
			nextEnabled[paletteEnabledKey(palette.name, color.key)] = importedEnabledState(
				palette.name,
				color,
				previous,
				currentEnabled
			);
		}
	}
	setCustomPalettes([...existing.values()], nextEnabled);
	if (imported[0]) activePaletteName.set(imported[0].name);
	return imported.length;
}

function importedEnabledState(
	paletteName: string,
	color: PaletteColor,
	previous: Palette | undefined,
	enabled: Record<string, boolean>
) {
	if (!previous) return true;
	const exactKey = paletteEnabledKey(paletteName, color.key);
	if (exactKey in enabled) return enabled[exactKey] !== false;
	if (!color.rgb) return true;
	const nearest = previous.colors
		.filter((candidate) => candidate.rgb)
		.reduce<PaletteColor | undefined>((best, candidate) => {
			if (!candidate.rgb) return best;
			if (!best?.rgb) return candidate;
			return rgbDistanceSquared(color.rgb!, candidate.rgb) <
				rgbDistanceSquared(color.rgb!, best.rgb)
				? candidate
				: best;
		}, undefined);
	return nearest ? paletteColorEnabled(enabled, paletteName, nearest.key) : true;
}

function rgbDistanceSquared(
	left: { r: number; g: number; b: number },
	right: { r: number; g: number; b: number }
) {
	const dr = left.r - right.r;
	const dg = left.g - right.g;
	const db = left.b - right.b;
	return dr * dr + dg * dg + db * db;
}

function parseImportedPalette(value: unknown): Palette {
	if (!value || typeof value !== 'object') throw new Error('Palette import must be an object.');
	const record = value as { name?: unknown; colors?: unknown };
	if (typeof record.name !== 'string' || !record.name.trim())
		throw new Error('Imported palette needs a name.');
	const name = cleanPaletteName(record.name);
	if (!Array.isArray(record.colors)) throw new Error('Imported palette needs a colors array.');
	const importedColors = record.colors.map((color, index) => parseImportedColor(color, index));
	const colors = withTransparentSwatch({
		name,
		source: 'custom',
		colors: importedColors
	}).colors;
	if (colors.length > 256) throw new Error('Imported palettes can contain at most 256 colours.');
	const visibleKeys = colors
		.filter((color) => color.key !== TRANSPARENT_KEY)
		.map((color) => color.key);
	if (new Set(visibleKeys).size !== visibleKeys.length)
		throw new Error('Imported palette has duplicate colours.');
	return { name, source: 'custom', colors };
}

function parseImportedColor(value: unknown, index: number): PaletteColor {
	if (!value || typeof value !== 'object')
		throw new Error(`Colour ${index + 1} must be an object.`);
	const record = value as {
		name?: unknown;
		key?: unknown;
		hex?: unknown;
		kind?: unknown;
		tags?: unknown;
	};
	if (record.key === TRANSPARENT_KEY || record.kind === 'transparent') {
		return { name: 'Transparent', key: TRANSPARENT_KEY, kind: 'transparent' };
	}
	const hex = typeof record.key === 'string' ? record.key : record.hex;
	if (typeof hex !== 'string') throw new Error(`Colour ${index + 1} needs a hex key.`);
	const tags = Array.isArray(record.tags)
		? record.tags
				.slice(0, MAX_TAGS_PER_COLOR)
				.filter((tag): tag is string => typeof tag === 'string')
		: [];
	return visibleCustomColor(typeof record.name === 'string' ? record.name : '', hex, tags);
}

export function clearInMemoryImageState() {
	const url = sourceObjectUrl.get();
	if (url) URL.revokeObjectURL(url);
	sourceMeta.set(undefined);
	sourceObjectUrl.set(undefined);
	sourceImageData.set(undefined);
	sourceWarning.set(undefined);
	processedImage.set(undefined);
	processingProgress.set(undefined);
	processingError.set(undefined);
	clearProcessingMetrics();
}
