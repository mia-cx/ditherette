import { describe, expect, it } from 'vitest';
import {
	WPLACE_PALETTE,
	WPLACE_PALETTE_NAME,
	enabledPalette,
	enabledWplacePalette,
	paletteColorEnabled,
	paletteEnabledKey,
	paletteMatteKey
} from './wplace';
import type { Palette } from '$lib/processing/types';

const customPalette: Palette = {
	name: 'Custom',
	source: 'custom',
	colors: [
		{ name: 'Red', key: '#FF0000', rgb: { r: 255, g: 0, b: 0 }, kind: 'custom' },
		{ name: 'Blue', key: '#0000FF', rgb: { r: 0, g: 0, b: 255 }, kind: 'custom' }
	]
};

describe('palette enabled state', () => {
	it('reads legacy custom-palette keys for existing persisted state', () => {
		const enabled = { ['Custom\u0000#FF0000']: false };

		expect(paletteColorEnabled(enabled, 'Custom', '#FF0000')).toBe(false);
		expect(enabledPalette(customPalette, enabled).map((color) => color.key)).toEqual(['#0000FF']);
	});

	it('lets the collision-safe key override legacy persisted state', () => {
		const enabled = {
			['Custom\u0000#FF0000']: false,
			[paletteEnabledKey('Custom', '#FF0000')]: true
		};

		expect(paletteColorEnabled(enabled, 'Custom', '#FF0000')).toBe(true);
	});
});

describe('Wplace Teal correction', () => {
	it('serves the corrected Teal in a palette of 31 free, 32 premium and Transparent', () => {
		const teal = WPLACE_PALETTE.find((color) => color.name === 'Teal');

		expect(teal).toMatchObject({
			key: '#10AEA6',
			rgb: { r: 16, g: 174, b: 166 },
			kind: 'free'
		});
		expect(WPLACE_PALETTE.filter((color) => color.kind === 'free')).toHaveLength(31);
		expect(WPLACE_PALETTE.filter((color) => color.kind === 'premium')).toHaveLength(32);
		expect(WPLACE_PALETTE.at(-1)).toMatchObject({ kind: 'transparent' });
		expect(WPLACE_PALETTE).toHaveLength(64);
		expect(WPLACE_PALETTE.some((color) => color.key === '#10AE82')).toBe(false);
	});

	it('reads Teal visibility saved under the previous key', () => {
		expect(paletteColorEnabled({ '#10AE82': false }, WPLACE_PALETTE_NAME, '#10AEA6')).toBe(false);
		expect(
			paletteColorEnabled({ '#10AE82': false, '#10AEA6': true }, WPLACE_PALETTE_NAME, '#10AEA6')
		).toBe(true);
		expect(paletteColorEnabled({}, WPLACE_PALETTE_NAME, '#10AEA6')).toBe(true);

		const enabled = enabledWplacePalette({ '#10AE82': false });
		expect(enabled.some((color) => color.name === 'Teal')).toBe(false);
		expect(enabled).toHaveLength(63);
	});

	it('keeps a custom palette holding the previous Teal hex independent', () => {
		const oldCopy: Palette = {
			name: 'Old copy',
			source: 'custom',
			colors: [{ name: 'Old teal', key: '#10AE82', rgb: { r: 16, g: 174, b: 130 }, kind: 'custom' }]
		};

		expect(paletteColorEnabled({ '#10AE82': false }, 'Old copy', '#10AE82')).toBe(true);
		expect(enabledPalette(oldCopy, { '#10AE82': false }).map((color) => color.key)).toEqual([
			'#10AE82'
		]);
		expect(
			paletteColorEnabled(
				{ [paletteEnabledKey('Old copy', '#10AE82')]: false },
				WPLACE_PALETTE_NAME,
				'#10AEA6'
			)
		).toBe(true);
	});

	it('resolves a saved matte key against whichever side of the correction a palette holds', () => {
		const oldCopyColors = [
			{ key: '#FF0000' },
			{ key: '#10AE82' } // old Teal, kept by a custom palette
		];
		const both = [{ key: '#10AE82' }, { key: '#10AEA6' }];

		expect(paletteMatteKey(WPLACE_PALETTE, '#10AE82')).toBe('#10AEA6');
		expect(paletteMatteKey(oldCopyColors, '#10AEA6')).toBe('#10AE82');
		expect(paletteMatteKey(oldCopyColors, '#10AE82')).toBe('#10AE82');
		expect(paletteMatteKey(both, '#10AE82')).toBe('#10AE82');
		expect(paletteMatteKey(both, '#10AEA6')).toBe('#10AEA6');
		expect(paletteMatteKey([{ key: '#FF0000' }], '#10AE82')).toBeUndefined();
	});
});
