import { describe, expect, it } from 'vitest';
import { decodePng } from '$lib/processing/png';
import type { Palette } from '$lib/processing/types';
import { previewCustomPaletteImport } from '$lib/stores/app';
import { PALETTE_FORMATS, paletteFileName, paletteFormatBlocker } from './formats';
import { WPLACE } from './wplace';

const palette: Palette = {
	name: 'P',
	source: 'custom',
	colors: [
		{ name: 'Red', key: '#FF0000', rgb: { r: 255, g: 0, b: 0 }, kind: 'custom', tags: [] },
		{ name: 'Transparent', key: 'transparent', kind: 'transparent' }
	]
};

function format(extension: string) {
	return PALETTE_FORMATS.find((candidate) => candidate.extension === extension)!;
}

async function bytes(extension: string) {
	return new Uint8Array(await format(extension).encode(palette).arrayBuffer());
}

async function text(extension: string) {
	return format(extension).encode(palette).text();
}

function paletteOf(count: number): Palette {
	return {
		name: 'Sized',
		source: 'custom',
		colors: [
			...Array.from({ length: count }, (_, r) => ({
				name: `R${r}`,
				key: `#${r.toString(16).padStart(2, '0')}0000`,
				rgb: { r, g: 0, b: 0 },
				kind: 'custom' as const
			})),
			{ name: 'Transparent', key: 'transparent', kind: 'transparent' }
		]
	};
}

function hexBytes(value: string) {
	return Uint8Array.from(value.match(/[0-9a-f]{2}/g)!, (pair) => parseInt(pair, 16));
}

describe('palette formats', () => {
	it.each([
		['gpl', 'GIMP Palette\nName: P\nColumns: 0\n#\n255   0   0\tRed\n'],
		['txt', '; P\n; Paint.NET palette exported by Ditherette\nFFFF0000\n'],
		['pal', 'JASC-PAL\r\n0100\r\n1\r\n255 0 0\r\n'],
		['hex', 'ff0000\n']
	])(
		'writes %s text that the target app parses, without the transparent swatch',
		async (extension, expected) => {
			expect(await text(extension)).toBe(expected);
		}
	);

	it.each([
		[
			'ase',
			// Header, group "P", colour "Red" as RGB floats 1/0/0 of type normal, group end.
			'41534546 0001 0000 00000003' +
				'c001 00000006 0002 0050 0000' +
				'0001 0000001c 0004 0052 0065 0064 0000 52474220 3f800000 00000000 00000000 0002' +
				'c002 00000000'
		],
		[
			'aco',
			// Version 1 without names, then version 2 with the UTF-16 name "Red".
			'0001 0001 0000 ffff 0000 0000 0000' +
				'0002 0001 0000 ffff 0000 0000 0000 00000004 0052 0065 0064 0000'
		]
	])('writes Adobe %s swatches byte for byte', async (extension, expected) => {
		expect(await bytes(extension)).toEqual(hexBytes(expected.replaceAll(' ', '')));
	});

	it('writes a 256-slot Photoshop colour table with the used count and no transparency', async () => {
		const act = await bytes('act');

		expect(act.length).toBe(772);
		expect([...act.subarray(0, 4)]).toEqual([255, 0, 0, 0]);
		expect([...act.subarray(768)]).toEqual([0, 1, 0xff, 0xff]);
	});

	it('writes one opaque pixel per colour in a PNG strip', async () => {
		const decoded = await decodePng(await bytes('png'));

		expect(decoded).toMatchObject({ width: 1, height: 1 });
		expect([...decoded!.data]).toEqual([255, 0, 0, 255]);
	});

	it('round-trips the Ditherette format through palette import', async () => {
		const imported = previewCustomPaletteImport(JSON.parse(await text('palette.json')));

		expect(imported.palettes).toEqual([palette]);
	});

	it('re-imports the exported built-in Wplace palette as an editable copy', async () => {
		const json = await format('palette.json').encode(WPLACE).text();
		const [copy] = previewCustomPaletteImport(JSON.parse(json)).palettes;

		expect(copy).toMatchObject({ name: 'Wplace (Default) Copy', source: 'custom' });
		expect(copy.colors.map((color) => color.key)).toEqual(WPLACE.colors.map((color) => color.key));
	});

	it.each([
		['the 63-colour Wplace palette fits Paint.NET', WPLACE, 'txt', undefined],
		['97 colours overflow Paint.NET', paletteOf(97), 'txt', 'Up to 96 colours'],
		['a new palette with only transparency has no PNG pixels', paletteOf(0), 'png', 'No colours'],
		[
			'a new palette with only transparency still saves as JSON',
			paletteOf(0),
			'palette.json',
			undefined
		]
	])('%s', (_case, subject, extension, blocker) => {
		expect(paletteFormatBlocker(format(extension), subject)).toBe(blocker);
	});

	it('names files after the palette without path separators', () => {
		expect(paletteFileName(format('gpl'), { ...palette, name: 'Pico/8: Neon' })).toBe(
			'Pico-8- Neon.gpl'
		);
	});
});
