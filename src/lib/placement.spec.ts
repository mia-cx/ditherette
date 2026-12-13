import { describe, expect, it } from 'vitest';
import {
	fitsCanvas,
	parsePositions,
	positionsFor,
	tileCoords,
	wplaceFile,
	wplaceOrigin
} from './placement';

describe('.wplace placement', () => {
	it('reads the corner Wplace placed an exported template at', () => {
		// Bounds from a real Wplace export, placed at canvas pixel (794966, 1697843).
		const exported = {
			bounds: {
				north: -75.5780655209011,
				south: -75.58301185261782,
				west: -40.25988281250001,
				east: -40.240019531250006
			}
		};
		expect(wplaceOrigin(exported)).toEqual({ x: 794966, y: 1697843 });
		expect(tileCoords({ x: 794966, y: 1697843 })).toBe('794, 1697, 966, 843');
	});

	it('writes templates that read back at the same pixel', () => {
		for (const origin of [
			{ x: 0, y: 0 },
			{ x: 326_673, y: 1_784_172 },
			{ x: 999_999, y: 1_000_000 },
			{ x: 2_047_999, y: 2_047_000 }
		]) {
			const file = wplaceFile(
				'room',
				'data:image/png;base64,',
				{ width: 320, height: 184 },
				origin
			);
			expect(wplaceOrigin(JSON.parse(JSON.stringify(file)))).toEqual(origin);
		}
	});
});

describe('positions', () => {
	it("groups Berry Camp's Celeste rooms by chapter side and matches them by path", () => {
		const celeste = {
			chapters: [
				{
					id: 'city',
					sides: [
						{
							id: 'a',
							rooms: {
								'1': { canvas: { position: { x: 0, y: 0 } } },
								'2': { canvas: { position: { x: 240, y: -184 } } }
							}
						}
					]
				},
				{
					id: 'site',
					sides: [{ id: 'a', rooms: { '1': { canvas: { position: { x: 8, y: 16 } } } } }]
				}
			]
		};
		const positions = parsePositions(celeste);
		expect(
			positionsFor(positions, ['rooms/city/a/2.png', 'celeste/site/a/1.png', 'city/b/1.png'])
		).toEqual({
			found: [{ group: 'city/a', x: 240, y: -184 }, { group: 'site/a', x: 8, y: 16 }, undefined],
			ambiguous: false
		});

		// One side's folder on its own: `a/1` exists in both chapters, `a/2` only in City.
		expect(positionsFor(positions, ['a/1.png', 'a/2.png'])).toEqual({
			found: [
				{ group: 'city/a', x: 0, y: 0 },
				{ group: 'city/a', x: 240, y: -184 }
			],
			ambiguous: false
		});
		// `a/1` alone fits City and Site equally, so it stays unplaced rather than guess.
		expect(positionsFor(positions, ['a/1.png'])).toEqual({ found: [undefined], ambiguous: true });
	});

	it('reads the standard form', () => {
		const positions = parsePositions({
			'level/start.png': { x: 4, y: 5 },
			'level/end': { x: 9, y: 1 }
		});
		expect(positionsFor(positions, ['maps/level/start.png']).found).toEqual([
			{ group: '', x: 4, y: 5 }
		]);
		expect(() => parsePositions({ name: 'no positions' })).toThrow();
	});

	it('keeps dots that are not an image extension', () => {
		const positions = parsePositions({ 'room.v2': { x: 3, y: 7 } });
		expect(positionsFor(positions, ['rooms/room.v2.png']).found).toEqual([
			{ group: '', x: 3, y: 7 }
		]);
	});
});

describe('canvas bounds', () => {
	it('rejects templates that run past an edge of the map', () => {
		const size = { width: 20, height: 20 };
		expect(fitsCanvas({ x: 0, y: 2_047_980 }, size)).toBe(true);
		expect(fitsCanvas({ x: 0, y: 2_047_990 }, size)).toBe(false);
		expect(fitsCanvas({ x: -1, y: 0 }, size)).toBe(false);
	});
});
