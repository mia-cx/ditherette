import { crc32, encodeIndexedPng } from '$lib/processing/png';
import type { EnabledPaletteColor, Palette, Rgb } from '$lib/processing/types';

type Swatch = { name: string; rgb: Rgb };

/** A palette file another app can open, keyed by the apps people look for. */
export type PaletteFormat = {
	id: string;
	/** Apps that open the file, in the order people search for them. */
	apps: string;
	label: string;
	extension: string;
	/** Largest palette the target app keeps; larger palettes cannot use the format. */
	maxColors?: number;
	/** Only Ditherette's own format round-trips; it exists for custom palettes alone. */
	customOnly?: boolean;
	encode: (palette: Palette) => Blob;
};

/** Visible colours in palette order; the transparent swatch has no colour to write. */
function swatches(palette: Palette): Swatch[] {
	return palette.colors.flatMap((color) =>
		color.rgb ? [{ name: color.name || hex(color.rgb), rgb: color.rgb }] : []
	);
}

function hex({ r, g, b }: Rgb) {
	return [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('');
}

function text(lines: string[], newline = '\n') {
	return new Blob([lines.join(newline) + newline], { type: 'text/plain' });
}

/** Grows a byte buffer; big-endian unless a call asks for little-endian. */
class ByteWriter {
	private bytes: number[] = [];

	u8(...values: number[]) {
		this.bytes.push(...values);
		return this;
	}

	u16(value: number, littleEndian = false) {
		const pair = [(value >>> 8) & 0xff, value & 0xff];
		return this.u8(...(littleEndian ? pair.reverse() : pair));
	}

	u32(value: number, littleEndian = false) {
		const quad = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
		return this.u8(...(littleEndian ? quad.reverse() : quad));
	}

	f32(value: number) {
		const view = new DataView(new ArrayBuffer(4));
		view.setFloat32(0, value);
		return this.u8(...new Uint8Array(view.buffer));
	}

	ascii(value: string) {
		return this.u8(...Array.from(value, (char) => char.charCodeAt(0)));
	}

	/** UTF-16BE code units followed by a null terminator, as Adobe formats store names. */
	utf16(value: string) {
		for (let i = 0; i < value.length; i++) this.u16(value.charCodeAt(i));
		return this.u16(0);
	}

	bytesOf(data: Uint8Array) {
		return this.u8(...data);
	}

	get length() {
		return this.bytes.length;
	}

	toUint8Array() {
		return Uint8Array.from(this.bytes);
	}
}

function binary(writer: ByteWriter, type = 'application/octet-stream') {
	return new Blob([writer.toUint8Array()], { type });
}

function gimp(palette: Palette) {
	return text([
		'GIMP Palette',
		`Name: ${palette.name}`,
		'Columns: 0',
		'#',
		...swatches(palette).map(
			({ name, rgb }) =>
				`${String(rgb.r).padStart(3)} ${String(rgb.g).padStart(3)} ${String(rgb.b).padStart(3)}\t${name}`
		)
	]);
}

const ASE_GROUP_START = 0xc001;
const ASE_GROUP_END = 0xc002;
const ASE_COLOR = 0x0001;
const ASE_NORMAL_COLOR = 2;

/** Adobe Swatch Exchange: one named group holding named RGB swatches. */
function adobeSwatchExchange(palette: Palette) {
	const colors = swatches(palette);
	const writer = new ByteWriter()
		.ascii('ASEF')
		.u16(1)
		.u16(0)
		.u32(colors.length + 2);
	const block = (type: number, body: ByteWriter) =>
		writer.u16(type).u32(body.length).bytesOf(body.toUint8Array());
	const named = (name: string) => new ByteWriter().u16(name.length + 1).utf16(name);

	block(ASE_GROUP_START, named(palette.name));
	for (const { name, rgb } of colors) {
		block(
			ASE_COLOR,
			named(name)
				.ascii('RGB ')
				.f32(rgb.r / 255)
				.f32(rgb.g / 255)
				.f32(rgb.b / 255)
				.u16(ASE_NORMAL_COLOR)
		);
	}
	block(ASE_GROUP_END, new ByteWriter());
	return binary(writer);
}

const ACO_RGB = 0;
const U8_TO_U16 = 257;

/** Photoshop swatches: an unnamed version 1 section, then the named version 2 section. */
function photoshopSwatches(palette: Palette) {
	const colors = swatches(palette);
	const writer = new ByteWriter();
	for (const version of [1, 2]) {
		writer.u16(version).u16(colors.length);
		for (const { name, rgb } of colors) {
			writer
				.u16(ACO_RGB)
				.u16(rgb.r * U8_TO_U16)
				.u16(rgb.g * U8_TO_U16)
				.u16(rgb.b * U8_TO_U16)
				.u16(0);
			if (version === 2) writer.u32(name.length + 1).utf16(name);
		}
	}
	return binary(writer);
}

const ACT_SLOTS = 256;
const ACT_NO_TRANSPARENCY = 0xffff;

/** Photoshop colour table: 256 RGB slots, the used count, and no transparent slot. */
function photoshopColorTable(palette: Palette) {
	const colors = swatches(palette);
	const writer = new ByteWriter();
	for (let slot = 0; slot < ACT_SLOTS; slot++) {
		const rgb = colors[slot]?.rgb;
		writer.u8(rgb?.r ?? 0, rgb?.g ?? 0, rgb?.b ?? 0);
	}
	return binary(writer.u16(colors.length).u16(ACT_NO_TRANSPARENCY));
}

function paintDotNet(palette: Palette) {
	return text([
		`; ${palette.name}`,
		'; Paint.NET palette exported by Ditherette',
		...swatches(palette).map(({ rgb }) => `FF${hex(rgb).toUpperCase()}`)
	]);
}

function jasc(palette: Palette) {
	const colors = swatches(palette);
	return text(
		[
			'JASC-PAL',
			'0100',
			String(colors.length),
			...colors.map(({ rgb }) => `${rgb.r} ${rgb.g} ${rgb.b}`)
		],
		'\r\n'
	);
}

function hexList(palette: Palette) {
	return text(swatches(palette).map(({ rgb }) => hex(rgb)));
}

/** One pixel per colour, left to right, as Lospec and pixel-art editors load palettes. */
function pngStrip(palette: Palette) {
	const colors = swatches(palette);
	const palettePixels: EnabledPaletteColor[] = colors.map(({ name, rgb }) => ({
		name,
		key: `#${hex(rgb)}`,
		rgb,
		kind: 'custom',
		enabled: true
	}));
	return encodeIndexedPng({
		width: colors.length,
		height: 1,
		indices: Uint8Array.from(colors, (_, index) => index),
		palette: palettePixels,
		transparentIndex: -1,
		warnings: [],
		settingsHash: 'palette-strip',
		updatedAt: 0
	});
}

function hsb({ r, g, b }: Rgb) {
	const [red, green, blue] = [r / 255, g / 255, b / 255];
	const max = Math.max(red, green, blue);
	const delta = max - Math.min(red, green, blue);
	let hue = 0;
	if (delta) {
		if (max === red) hue = ((green - blue) / delta + 6) % 6;
		else if (max === green) hue = (blue - red) / delta + 2;
		else hue = (red - green) / delta + 4;
	}
	return { hue: hue / 6, saturation: max ? delta / max : 0, brightness: max };
}

const ZIP_VERSION = 20;
const ZIP_DOS_DATE_1980 = 0x21;

/** A single-file ZIP with the entry stored uncompressed. */
function storedZip(fileName: string, data: Uint8Array) {
	const name = new TextEncoder().encode(fileName);
	const crc = crc32(data);
	const LE = true;
	const entryHeader = (writer: ByteWriter) =>
		writer
			.u16(0, LE) // flags
			.u16(0, LE) // stored
			.u16(0, LE) // time
			.u16(ZIP_DOS_DATE_1980, LE)
			.u32(crc, LE)
			.u32(data.length, LE)
			.u32(data.length, LE)
			.u16(name.length, LE)
			.u16(0, LE); // extra length

	const local = entryHeader(new ByteWriter().u32(0x04034b50, LE).u16(ZIP_VERSION, LE))
		.bytesOf(name)
		.bytesOf(data);
	const central = entryHeader(
		new ByteWriter().u32(0x02014b50, LE).u16(ZIP_VERSION, LE).u16(ZIP_VERSION, LE)
	)
		.u16(0, LE) // comment length
		.u16(0, LE) // disk
		.u16(0, LE) // internal attributes
		.u32(0, LE) // external attributes
		.u32(0, LE) // local header offset
		.bytesOf(name);
	const end = new ByteWriter()
		.u32(0x06054b50, LE)
		.u16(0, LE)
		.u16(0, LE)
		.u16(1, LE)
		.u16(1, LE)
		.u32(central.length, LE)
		.u32(local.length, LE)
		.u16(0, LE);
	return new Blob([local.toUint8Array(), central.toUint8Array(), end.toUint8Array()], {
		type: 'application/zip'
	});
}

/** Procreate swatches: a ZIP holding Swatches.json with HSB channels from 0 to 1. */
function procreate(palette: Palette) {
	const json = JSON.stringify({
		name: palette.name,
		swatches: swatches(palette).map(({ rgb }) => ({ ...hsb(rgb), alpha: 1, colorSpace: 0 }))
	});
	return storedZip('Swatches.json', new TextEncoder().encode(json));
}

function ditherette(palette: Palette) {
	return new Blob([JSON.stringify(palette, null, 2)], { type: 'application/json' });
}

const PROCREATE_SLOTS = 30;
const PAINT_DOT_NET_SLOTS = 96;

export const PALETTE_FORMATS: readonly PaletteFormat[] = [
	{
		id: 'gpl',
		apps: 'Aseprite, LibreSprite, GIMP, Krita, Inkscape',
		label: 'GIMP palette',
		extension: 'gpl',
		encode: gimp
	},
	{
		id: 'ase',
		apps: 'Photoshop, Illustrator, InDesign, Affinity',
		label: 'Adobe Swatch Exchange',
		extension: 'ase',
		encode: adobeSwatchExchange
	},
	{
		id: 'aco',
		apps: 'Photoshop',
		label: 'Photoshop swatches',
		extension: 'aco',
		encode: photoshopSwatches
	},
	{
		id: 'act',
		apps: 'Photoshop (indexed colour)',
		label: 'Photoshop colour table',
		extension: 'act',
		encode: photoshopColorTable
	},
	{
		id: 'paint-net',
		apps: 'Paint.NET',
		label: 'Paint.NET palette',
		extension: 'txt',
		maxColors: PAINT_DOT_NET_SLOTS,
		encode: paintDotNet
	},
	{
		id: 'procreate',
		apps: 'Procreate',
		label: 'Procreate swatches',
		extension: 'swatches',
		maxColors: PROCREATE_SLOTS,
		encode: procreate
	},
	{
		id: 'jasc',
		apps: 'Paint Shop Pro, Pro Motion, GraphicsGale',
		label: 'JASC palette',
		extension: 'pal',
		encode: jasc
	},
	{
		id: 'hex',
		apps: 'Lospec, Pixelorama',
		label: 'Hex list',
		extension: 'hex',
		encode: hexList
	},
	{
		id: 'png',
		apps: 'Any image editor',
		label: 'PNG swatch strip',
		extension: 'png',
		encode: pngStrip
	},
	{
		id: 'ditherette',
		apps: 'Ditherette',
		label: 'Ditherette palette',
		extension: 'palette.json',
		customOnly: true,
		encode: ditherette
	}
];

/** Why a palette cannot use a format, or undefined when it can. */
export function paletteFormatBlocker(format: PaletteFormat, palette: Palette) {
	if (format.customOnly && palette.source !== 'custom') return 'Custom palettes only';
	if (format.maxColors && swatches(palette).length > format.maxColors)
		return `Up to ${format.maxColors} colours`;
	return undefined;
}

const UNSAFE_FILE_NAME = /[\\/:*?"<>|]+/g;

export function paletteFileName(format: PaletteFormat, palette: Palette) {
	return `${palette.name.replace(UNSAFE_FILE_NAME, '-').trim() || 'palette'}.${format.extension}`;
}
