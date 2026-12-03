import { beforeEach, describe, expect, it } from 'vitest';
import { paletteEnabledKey } from '$lib/palette/wplace';
import { settingsHash } from '$lib/processing/hash';
import type {
	DitherSettings,
	OutputSettings,
	Palette,
	ProcessedImage
} from '$lib/processing/types';
import {
	cancelProcessing,
	ditherProcessingDelay,
	outputProcessingDelay,
	scheduleProcessing
} from '$lib/processing/client';
import {
	activePaletteName,
	customPalettes,
	deleteActivePaletteColors,
	deleteCustomPalette,
	importCustomPaletteData,
	outputSettings,
	paletteEnabled,
	previewCustomPaletteImport,
	processedImage,
	selectedPalette,
	setPaletteColorEnabled,
	sourceImageData,
	updateOutputSettings,
	normalizeDitherSettings
} from './app';

const customPalette: Palette = {
	name: 'Custom',
	source: 'custom',
	colors: [
		{ name: 'Red', key: '#FF0000', rgb: { r: 255, g: 0, b: 0 }, kind: 'custom' },
		{ name: 'Blue', key: '#0000FF', rgb: { r: 0, g: 0, b: 255 }, kind: 'custom' },
		{ name: 'Transparent', key: 'transparent', kind: 'transparent' }
	]
};

function importRecord(name: string, colors = [{ name: 'Red', key: '#FF0000' }]) {
	return { name, colors };
}

function processedFixture(settingsHash = 'stale'): ProcessedImage {
	return {
		width: 1,
		height: 1,
		indices: new Uint8Array([0]),
		palette: [],
		transparentIndex: -1,
		warnings: [],
		settingsHash,
		updatedAt: 1
	};
}

const outputFixture: OutputSettings = {
	width: 512,
	height: 512,
	lockAspect: true,
	resize: 'bilinear',
	alphaMode: 'preserve',
	alphaThreshold: 0,
	matteKey: '#FFFFFF',
	autoSizeOnUpload: false,
	scaleFactor: 1
};

const ditherFixture: DitherSettings = {
	algorithm: 'none',
	strength: 100,
	placement: 'everywhere',
	placementSampleSize: 64,
	placementContrastThreshold: 12,
	serpentine: true,
	seed: 0xc0ffee42,
	useColorSpace: false
};

describe('normalizeDitherSettings', () => {
	// Proves saved values use the editor's practical range while preserving useful choices.
	it.each([
		[20, 20],
		[60, 60],
		[100, 100],
		[512, 100]
	])('loads saved sample size %s as %s pixels', (placementSampleSize, expected) => {
		expect(
			normalizeDitherSettings({ ...ditherFixture, placementSampleSize }).placementSampleSize
		).toBe(expected);
	});
	it('rewrites legacy adaptive settings and changes their processing identity', () => {
		const legacy = {
			algorithm: 'bayer-16',
			strength: 30,
			placement: 'adaptive',
			placementRadius: 6,
			placementThreshold: 12,
			placementSoftness: 12,
			placementMinGradientSize: 40,
			serpentine: false,
			seed: 7,
			useColorSpace: true
		};
		const normalized = normalizeDitherSettings(legacy);
		expect(normalized).toEqual({
			algorithm: 'bayer-16',
			strength: 30,
			placement: 'adaptive',
			placementSampleSize: 64,
			placementContrastThreshold: 12,
			serpentine: false,
			seed: 7,
			useColorSpace: true
		});
		expect(settingsHash(normalized)).not.toBe(settingsHash(legacy));
	});
});

describe('processing scheduler delays', () => {
	it('debounces slider-only output changes', () => {
		expect(outputProcessingDelay(outputFixture, { ...outputFixture, scaleFactor: 0.5 })).toBe(180);
		expect(outputProcessingDelay(outputFixture, { ...outputFixture, alphaThreshold: 12 })).toBe(
			180
		);
	});

	it('runs non-slider output changes immediately', () => {
		expect(outputProcessingDelay(outputFixture, { ...outputFixture, resize: 'nearest' })).toBe(0);
		expect(
			outputProcessingDelay(outputFixture, {
				...outputFixture,
				crop: { x: 0, y: 0, width: 1, height: 1 }
			})
		).toBe(0);
	});

	it('debounces slider-only dither changes', () => {
		expect(ditherProcessingDelay(ditherFixture, { ...ditherFixture, strength: 80 })).toBe(180);
		expect(
			ditherProcessingDelay(ditherFixture, { ...ditherFixture, placementSampleSize: 96 })
		).toBe(180);
	});

	it('runs A/B dither toggles immediately', () => {
		expect(ditherProcessingDelay(ditherFixture, { ...ditherFixture, placement: 'adaptive' })).toBe(
			0
		);
		expect(ditherProcessingDelay(ditherFixture, { ...ditherFixture, algorithm: 'bayer-2' })).toBe(
			0
		);
	});
});

describe('custom palette state persistence', () => {
	beforeEach(() => {
		customPalettes.set([]);
		activePaletteName.set('Wplace (Default)');
		paletteEnabled.set({});
	});

	it('imports the built-in palette name as an editable copy after normalization', () => {
		const { palettes } = previewCustomPaletteImport(importRecord(' Wplace (Default) '));

		expect(palettes.map((palette) => palette.name)).toEqual(['Wplace (Default) Copy']);
	});

	it('imports the built-in palette beside an existing copy instead of replacing it', () => {
		customPalettes.set([{ ...customPalette, name: 'Wplace (Default) Copy' }]);

		const preview = previewCustomPaletteImport(importRecord('Wplace (Default)'));

		expect(preview.palettes.map((palette) => palette.name)).toEqual(['Wplace (Default) Copy 2']);
		expect(preview.overwrites).toEqual([]);
	});

	it('names the built-in copy around explicit names in the same import', () => {
		customPalettes.set([{ ...customPalette, name: 'Wplace (Default) Copy' }]);

		const preview = previewCustomPaletteImport([
			importRecord('Wplace (Default)'),
			importRecord('Wplace (Default) Copy 2')
		]);

		expect(preview.palettes.map((palette) => palette.name)).toEqual([
			'Wplace (Default) Copy 3',
			'Wplace (Default) Copy 2'
		]);
	});

	it('rejects duplicate imported palette names after normalization', () => {
		expect(() =>
			previewCustomPaletteImport([importRecord('Custom'), importRecord(' Custom ')])
		).toThrow(/duplicate palette name/i);
	});

	it('prunes deleted color enabled keys', () => {
		customPalettes.set([customPalette]);
		activePaletteName.set('Custom');
		paletteEnabled.set({
			[paletteEnabledKey('Custom', '#FF0000')]: false,
			[paletteEnabledKey('Custom', '#0000FF')]: false,
			[paletteEnabledKey('Custom', '#00FF00')]: false
		});

		deleteActivePaletteColors(['#0000FF']);

		expect(paletteEnabled.get()).toHaveProperty(paletteEnabledKey('Custom', '#FF0000'));
		expect(paletteEnabled.get()).not.toHaveProperty(paletteEnabledKey('Custom', '#0000FF'));
		expect(paletteEnabled.get()).not.toHaveProperty(paletteEnabledKey('Custom', '#00FF00'));
	});

	it('prunes deleted palette enabled keys', () => {
		customPalettes.set([customPalette]);
		paletteEnabled.set({ [paletteEnabledKey('Custom', '#FF0000')]: false });

		deleteCustomPalette('Custom');

		expect(paletteEnabled.get()).not.toHaveProperty(paletteEnabledKey('Custom', '#FF0000'));
	});

	it('normalizes a Teal visibility saved under the previous key', () => {
		paletteEnabled.set({ '#10AE82': false });

		importCustomPaletteData(importRecord('Small', [{ name: 'Red', key: '#FF0000' }]));

		expect(paletteEnabled.get()).toHaveProperty('#10AEA6', false);
		expect(paletteEnabled.get()).not.toHaveProperty('#10AE82');
		const first = paletteEnabled.get();
		importCustomPaletteData(importRecord('Small', [{ name: 'Red', key: '#FF0000' }]));
		expect(paletteEnabled.get()).toEqual(first);
	});

	it('enables the corrected Teal over a saved previous-key disable', () => {
		paletteEnabled.set({ '#10AE82': false });

		setPaletteColorEnabled('#10AEA6', true, 'Wplace (Default)');

		const teal = selectedPalette.get().find((color) => color.name === 'Teal');
		expect(teal).toMatchObject({ key: '#10AEA6', rgb: { r: 16, g: 174, b: 166 } });
	});

	it('prunes stale color keys when overwriting an imported palette', () => {
		customPalettes.set([customPalette]);
		paletteEnabled.set({
			[paletteEnabledKey('Custom', '#FF0000')]: false,
			[paletteEnabledKey('Custom', '#0000FF')]: false
		});

		importCustomPaletteData(importRecord('Custom', [{ name: 'Green', key: '#00FF00' }]));

		expect(paletteEnabled.get()).not.toHaveProperty(paletteEnabledKey('Custom', '#FF0000'));
		expect(paletteEnabled.get()).not.toHaveProperty(paletteEnabledKey('Custom', '#0000FF'));
		expect(paletteEnabled.get()).toHaveProperty(paletteEnabledKey('Custom', '#00FF00'));
	});
});

describe('processed output lifecycle', () => {
	beforeEach(() => {
		cancelProcessing();
		processedImage.set(undefined);
		sourceImageData.set(undefined);
		outputSettings.set({
			width: 512,
			height: 512,
			lockAspect: true,
			resize: 'bilinear',
			alphaMode: 'preserve',
			alphaThreshold: 0,
			matteKey: '#FFFFFF',
			autoSizeOnUpload: false,
			scaleFactor: 1
		});
	});

	it('keeps the current output visible while non-crop settings are reprocessed', () => {
		const current = processedFixture();
		processedImage.set(current);
		sourceImageData.set({ width: 1, height: 1, data: new Uint8ClampedArray(4) } as ImageData);

		scheduleProcessing(1_000_000);

		expect(processedImage.get()).toBe(current);
		cancelProcessing();
	});

	it('does not flush the current output when crop values are unchanged', () => {
		const current = processedFixture();
		processedImage.set(current);
		outputSettings.set({
			...outputSettings.get(),
			crop: { x: 0, y: 0, width: 256, height: 256 }
		});

		updateOutputSettings({ crop: { x: 0, y: 0, width: 256, height: 256 } });

		expect(processedImage.get()).toBe(current);
	});

	it('flushes the current output when crop changes', () => {
		processedImage.set(processedFixture());

		updateOutputSettings({ crop: { x: 0, y: 0, width: 256, height: 256 } });

		expect(processedImage.get()).toBeUndefined();
	});
});
