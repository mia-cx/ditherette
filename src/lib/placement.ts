/**
 * Where batch images go on the Wplace canvas. Positions place images relative to each other within
 * a group; one image placed on the map, read back from its `.wplace` file, anchors its group.
 */

export type Point = { x: number; y: number };
/** A position relative to the other images in `group`, in source pixels. */
export type GroupPoint = Point & { group: string };

/** Wplace's canvas: 2048 × 2048 tiles of 1000 × 1000 pixels, in Web Mercator. */
export const TILE_SIZE = 1000;
const WORLD_PIXELS = 2048 * TILE_SIZE;
const MAX_LATITUDE = 85.05112877980659;

function latLngToPixel(lat: number, lng: number): Point {
	const radians = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat)) * Math.PI) / 180;
	return {
		x: (((((lng + 180) / 360) % 1) + 1) % 1) * WORLD_PIXELS,
		y: ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * WORLD_PIXELS
	};
}

function pixelToLatLng({ x, y }: Point) {
	return {
		lat: (Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / WORLD_PIXELS)) * 180) / Math.PI,
		lng: (x / WORLD_PIXELS) * 360 - 180
	};
}

/** The images Ditherette opens, by extension. Position keys drop it; other dots stay. */
export const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif)$/i;

/** Whether a template `size` pixels with its top-left corner at `origin` lies on the canvas. */
export function fitsCanvas(origin: Point, size: { width: number; height: number }) {
	return (
		origin.x >= 0 &&
		origin.y >= 0 &&
		origin.x + size.width <= WORLD_PIXELS &&
		origin.y + size.height <= WORLD_PIXELS
	);
}

/** A canvas pixel as Wplace's tile and pixel-in-tile: "tile x, tile y, pixel x, pixel y". */
export function tileCoords({ x, y }: Point) {
	const tile = (value: number) => Math.floor(value / TILE_SIZE);
	return `${tile(x)}, ${tile(y)}, ${x - tile(x) * TILE_SIZE}, ${y - tile(y) * TILE_SIZE}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value);

/** The canvas pixel of a `.wplace` template's top-left corner, as Wplace places it. */
export function wplaceOrigin(file: unknown): Point {
	const bounds = isRecord(file) && isRecord(file.bounds) ? file.bounds : undefined;
	if (!bounds || !isNumber(bounds.north) || !isNumber(bounds.west))
		throw new Error('That file has no Wplace placement. Export it from Wplace as a .wplace file.');
	const origin = latLngToPixel(bounds.north, bounds.west);
	return { x: Math.round(origin.x), y: Math.round(origin.y) };
}

/** A random version 4 UUID. `crypto.randomUUID` exists only in secure contexts, unlike LAN dev servers. */
function uuid() {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A `.wplace` template of the PNG in `dataUrl`, `size` pixels with its top-left corner at `origin`. */
export function wplaceFile(
	name: string,
	dataUrl: string,
	size: { width: number; height: number },
	origin: Point
) {
	const northWest = pixelToLatLng(origin);
	const southEast = pixelToLatLng({ x: origin.x + size.width, y: origin.y + size.height });
	return {
		id: uuid(),
		schemaVersion: '1',
		name,
		opacity: 0.5,
		image: { dataUrl, ...size },
		bounds: {
			north: northWest.lat,
			south: southEast.lat,
			west: northWest.lng,
			east: southEast.lng
		},
		colorMetric: 'lab',
		dithering: false,
		useLegacyColors: false,
		colorPaletteMode: 'all',
		order: 0,
		locked: false,
		hasPlaced: true,
		visible: true
	};
}

/**
 * Positions by path without its image extension. Reads the standard form, `{ "path": { "x", "y", "group"? } }`,
 * and Berry Camp's Celeste data, where each chapter side is a group of rooms keyed
 * `chapter/side/room`.
 */
export function parsePositions(value: unknown): Map<string, GroupPoint> {
	const positions = new Map<string, GroupPoint>();
	if (isRecord(value) && Array.isArray(value.chapters)) {
		for (const chapter of value.chapters) {
			if (!isRecord(chapter) || !Array.isArray(chapter.sides)) continue;
			for (const side of chapter.sides) {
				if (!isRecord(side) || !isRecord(side.rooms)) continue;
				const group = `${chapter.id}/${side.id}`;
				for (const [room, data] of Object.entries(side.rooms)) {
					const point = isRecord(data) && isRecord(data.canvas) ? data.canvas.position : undefined;
					if (isRecord(point) && isNumber(point.x) && isNumber(point.y))
						positions.set(`${group}/${room}`, { group, x: point.x, y: point.y });
				}
			}
		}
	} else if (isRecord(value)) {
		for (const [path, point] of Object.entries(value)) {
			if (!isRecord(point) || !isNumber(point.x) || !isNumber(point.y)) continue;
			const group = typeof point.group === 'string' ? point.group : '';
			positions.set(path.replace(IMAGE_EXTENSION, ''), { group, x: point.x, y: point.y });
		}
	}
	if (!positions.size) throw new Error('That file has no positions Ditherette can read.');
	return positions;
}

/** The longest key `stem` ends with, so `rooms/city/a/1` finds `city/a/1` before `a/1` or `1`. */
function longestSuffix(positions: ReadonlyMap<string, GroupPoint>, stem: string) {
	const segments = stem.split('/');
	for (let start = 0; start < segments.length; start++) {
		const position = positions.get(segments.slice(start).join('/'));
		if (position) return position;
	}
	return undefined;
}

/**
 * The position for each image in `paths`. A path takes the longest key it ends with. A path shorter
 * than its key, as when one side's folder opens on its own (`a/1.png` for `city/a/1`), takes the key
 * under the one prefix that matches the most such paths, so the folder stays in one chapter. When
 * prefixes tie, the folder is `ambiguous` and those paths stay unmatched; its parent folder resolves it.
 */
export function positionsFor(
	positions: ReadonlyMap<string, GroupPoint>,
	paths: readonly string[]
): { found: (GroupPoint | undefined)[]; ambiguous: boolean } {
	const stems = paths.map((path) => path.replace(IMAGE_EXTENSION, ''));
	const direct = stems.map((stem) => longestSuffix(positions, stem));
	const prefixes = new Map<string, number>();
	for (const [index, stem] of stems.entries()) {
		if (direct[index]) continue;
		for (const key of positions.keys()) {
			if (!key.endsWith(`/${stem}`)) continue;
			const prefix = key.slice(0, -stem.length);
			prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
		}
	}
	const [first, second] = [...prefixes].sort((left, right) => right[1] - left[1]);
	const ambiguous = Boolean(first && first[1] === second?.[1]);
	const prefix = first && !ambiguous ? first[0] : undefined;
	return {
		found: stems.map(
			(stem, index) =>
				direct[index] ?? (prefix === undefined ? undefined : positions.get(prefix + stem))
		),
		ambiguous
	};
}
