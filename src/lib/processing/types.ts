import type { Effect, ResizeAnchor } from 'ditherette';
import type { ProcessingMetricsSample } from './metrics';

export const MAX_OUTPUT_PIXELS = 67_108_864;
export const MAX_OUTPUT_SIDE = 16_384;
export const MAX_SOURCE_PIXELS = MAX_OUTPUT_PIXELS;
export const MAX_SOURCE_SIDE = 32_768;
export const MAX_SOURCE_BYTES = 75 * 1024 * 1024;
export const MAX_ADAPTIVE_SAMPLE_SIZE = 100;

export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
const ACCEPTED_IMAGE_TYPE_SET = new Set<string>(ACCEPTED_IMAGE_TYPES);
export type AcceptedImageType = (typeof ACCEPTED_IMAGE_TYPES)[number];

export function isAcceptedImageType(type: string): type is AcceptedImageType {
	return ACCEPTED_IMAGE_TYPE_SET.has(type);
}

export type ColorSpaceId =
	| 'oklab'
	| 'srgb'
	| 'linear-rgb'
	| 'weighted-rgb'
	| 'weighted-rgb-601'
	| 'weighted-rgb-709'
	| 'cielab'
	| 'cielab-ciede2000'
	| 'oklch'
	| 'oklch-euclidean'
	| 'oklch-circular-hue'
	| 'cielch'
	| 'cielch-euclidean'
	| 'cielch-circular-hue'
	| 'ycbcr';

export type DitherId =
	| 'none'
	| 'bayer-2'
	| 'bayer-4'
	| 'bayer-8'
	| 'bayer-16'
	| 'ordered-3x1'
	| 'ordered-4x1'
	| 'ordered-4x2'
	| 'ordered-5x3'
	| 'floyd-steinberg'
	| 'sierra'
	| 'sierra-lite'
	| 'atkinson'
	| 'jarvis-judice-ninke'
	| 'stucki'
	| 'burkes'
	| 'two-row-sierra'
	| 'fan'
	| 'shiau-fan'
	| 'shiau-fan-2'
	| 'simple-2d'
	| 'random'
	| 'blue-noise'
	| 'yliluoma-2'
	| 'yliluoma-4'
	| 'yliluoma-8'
	| 'yliluoma-16';

export type ResizeId =
	| 'nearest'
	| 'bilinear'
	| 'lanczos2'
	| 'lanczos2-scale-aware'
	| 'lanczos3'
	| 'lanczos3-scale-aware'
	| 'bicubic'
	| 'bicubic-scale-aware'
	| 'trilinear'
	| 'area';
export type AlphaMode = 'preserve' | 'premultiplied' | 'matte';

export type Rgb = { r: number; g: number; b: number };
export type CropRect = { x: number; y: number; width: number; height: number };

export type PaletteColor = {
	name: string;
	key: string;
	rgb?: Rgb;
	kind: 'free' | 'premium' | 'transparent' | 'custom';
	tags?: string[];
};

export type Palette = {
	name: string;
	source: 'wplace' | 'custom';
	colors: PaletteColor[];
};

export type EnabledPaletteColor = PaletteColor & { enabled: true };

export type OutputSettings = {
	width: number;
	height: number;
	/** Whether the output keeps the proportions of its source or crop. */
	lockAspect: boolean;
	resize: ResizeId;
	alphaMode: AlphaMode;
	alphaThreshold: number;
	matteKey: string;
	autoSizeOnUpload: boolean;
	/** Output pixels per source pixel: down the image always, and across it before `stretch`. */
	scaleFactor: number;
	/** Extra scale across the image, so 2 makes it twice as wide. 1 while the aspect ratio is locked;
	 * absent in settings saved before stretching existed, which also means 1. */
	stretch?: number;
	/** Which part of the source stays pinned when the aspect ratio changes; area ignores it.
	 * Absent in settings saved before anchors existed, which means centre. */
	anchor?: ResizeAnchor;
	crop?: CropRect;
};

export type DitherPlacement = 'everywhere' | 'adaptive';

export type DitherSettings = {
	algorithm: DitherId;
	strength: number;
	placement: DitherPlacement;
	/** Side of the square area Adaptive samples, in output pixels. */
	placementSampleSize: number;
	/** Highest local sharpness, in percent, that Adaptive still treats as smooth.
	 * Gradual colour changes qualify; sharp edges and fine detail don't. */
	placementContrastThreshold: number;
	serpentine: boolean;
	seed: number;
	useColorSpace: boolean;
	coverage?: 'full' | 'transitions' | 'edges';
};

export type ProcessingSettings = {
	output: OutputSettings;
	dither: DitherSettings;
	colorSpace: ColorSpaceId;
	/** Enabled effect steps, in pipeline order. They run on the source before resize. */
	effects: readonly Effect[];
};

export type SourceImageRecord = {
	blob: Blob;
	name: string;
	width: number;
	height: number;
	type: string;
	updatedAt: number;
};

export type ProcessedImage = {
	width: number;
	height: number;
	indices: Uint8Array;
	palette: EnabledPaletteColor[];
	transparentIndex: number;
	warnings: string[];
	settingsHash: string;
	updatedAt: number;
};

export type QuantizeResult = Pick<
	ProcessedImage,
	'indices' | 'palette' | 'transparentIndex' | 'warnings'
>;

export type WorkerLoadSourceRequest = {
	id: number;
	type: 'load-source';
	sourceId: string;
	source: ImageData;
};

export type WorkerProcessRequest = {
	id: number;
	type: 'process';
	sourceId: string;
	settings: ProcessingSettings;
	palette: EnabledPaletteColor[];
	settingsHash: string;
	/**
	 * The effects worker's result for `settings.effects`: each distinct source colour's output, in
	 * `indexColours` order. Required whenever there are effects, so they run once per edit.
	 */
	compiledEffects?: { key: string; results: Uint32Array };
};

export type WorkerCancelRequest = {
	id: number;
	type: 'cancel';
};

export type WorkerRequest = WorkerLoadSourceRequest | WorkerProcessRequest | WorkerCancelRequest;

export type WorkerProgress = {
	id: number;
	type: 'progress';
	stage: string;
	progress: number;
	completed?: number;
	total?: number;
};

export type WorkerSourceLoaded = {
	id: number;
	type: 'source-loaded';
	sourceId: string;
};

export type WorkerComplete = {
	id: number;
	type: 'complete';
	image: ProcessedImage;
	/** The output's zoom levels from `buildOutputPyramid`, drawn by the preview as they are. */
	preview?: ImageBitmap[];
	metrics?: ProcessingMetricsSample;
};

export type WorkerFailure = {
	id: number;
	type: 'error';
	message: string;
	restartWorker?: boolean;
};

export type WorkerResponse = WorkerProgress | WorkerSourceLoaded | WorkerComplete | WorkerFailure;

export function clampOutputDimension(value: number): number {
	if (!Number.isFinite(value)) return 1;
	return Math.min(MAX_OUTPUT_SIDE, Math.max(1, Math.round(value)));
}

export function clampOutputSize(
	width: number,
	height: number
): { width: number; height: number; warning?: string } {
	let nextWidth = clampOutputDimension(width);
	let nextHeight = clampOutputDimension(height);
	const pixels = nextWidth * nextHeight;
	if (pixels <= MAX_OUTPUT_PIXELS) return { width: nextWidth, height: nextHeight };

	const scale = Math.sqrt(MAX_OUTPUT_PIXELS / pixels);
	nextWidth = Math.max(1, Math.floor(nextWidth * scale));
	nextHeight = Math.max(1, Math.floor(nextHeight * scale));
	return {
		width: nextWidth,
		height: nextHeight,
		warning: `Output was clamped to ${nextWidth}×${nextHeight} to stay under ${MAX_OUTPUT_PIXELS.toLocaleString()} pixels.`
	};
}

export function fitOutputSizeToBounds(width: number, height: number) {
	const safeWidth = Math.max(1, width);
	const safeHeight = Math.max(1, height);
	const sideScale = Math.min(1, MAX_OUTPUT_SIDE / safeWidth, MAX_OUTPUT_SIDE / safeHeight);
	const nextWidth = Math.max(1, Math.floor(safeWidth * sideScale));
	const nextHeight = Math.max(1, Math.floor(safeHeight * sideScale));
	return clampOutputSize(nextWidth, nextHeight);
}

/** Keep a positive scale within the output side and pixel limits before resizing. */
export function clampOutputScale(value: number, width: number, height: number): number {
	const scale = Number.isFinite(value) && value > 0 ? value : 1;
	return Math.min(
		scale,
		MAX_OUTPUT_SIDE / width,
		MAX_OUTPUT_SIDE / height,
		Math.sqrt(MAX_OUTPUT_PIXELS / (width * height))
	);
}

/**
 * The output size of a source or crop at `scale`, widened by `stretch`, and the scale that size
 * really has once the output limits apply.
 */
export function scaledOutputSize(
	base: { width: number; height: number },
	scale: number,
	stretch = 1
) {
	const width = base.width * stretch;
	const scaleFactor = clampOutputScale(scale, width, base.height);
	const size = fitOutputSizeToBounds(
		Math.max(1, Math.round(width * scaleFactor)),
		Math.max(1, Math.round(base.height * scaleFactor))
	);
	return { width: size.width, height: size.height, scaleFactor };
}

/** Limit one output side, typed on its own, so the other side can keep its length. */
export function clampOutputSide(value: number, otherSide: number) {
	return Math.min(clampOutputDimension(value), Math.floor(MAX_OUTPUT_PIXELS / otherSide));
}

export function validateSourceImageSize(width: number, height: number) {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
		throw new Error('Image dimensions could not be read.');
	}
	if (width > MAX_SOURCE_SIDE || height > MAX_SOURCE_SIDE) {
		throw new Error(
			`Image is too large to decode safely. Maximum source side is ${MAX_SOURCE_SIDE.toLocaleString()} pixels.`
		);
	}
	if (width * height > MAX_SOURCE_PIXELS) {
		throw new Error(
			`Image is too large to decode safely. Maximum source size is ${MAX_SOURCE_PIXELS.toLocaleString()} pixels.`
		);
	}
}
