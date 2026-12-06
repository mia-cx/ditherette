import { crc32 } from './png';

/** Bit 11: names are UTF-8. */
const UTF8_FLAG = 0x0800;
/** 1980-01-01, the earliest DOS date; entries carry no meaningful time. */
const DOS_DATE = 0x0021;

/**
 * An uncompressed zip of `files`, at their paths. PNGs are compressed already, so storing them
 * costs almost nothing and keeps the writer small. Without Zip64, the archive stays under 4 GiB.
 */
export async function zipStored(files: readonly { path: string; blob: Blob }[]): Promise<Blob> {
	const encoder = new TextEncoder();
	const parts: BlobPart[] = [];
	const central: Uint8Array<ArrayBuffer>[] = [];
	let offset = 0;
	for (const { path, blob } of files) {
		const name = encoder.encode(path);
		const data = new Uint8Array(await blob.arrayBuffer());
		const crc = crc32(data);
		const local = new Uint8Array(30 + name.length);
		const header = new DataView(local.buffer);
		header.setUint32(0, 0x04034b50, true);
		header.setUint16(4, 20, true);
		header.setUint16(6, UTF8_FLAG, true);
		header.setUint16(12, DOS_DATE, true);
		header.setUint32(14, crc, true);
		header.setUint32(18, data.length, true);
		header.setUint32(22, data.length, true);
		header.setUint16(26, name.length, true);
		local.set(name, 30);

		const entry = new Uint8Array(46 + name.length);
		const record = new DataView(entry.buffer);
		record.setUint32(0, 0x02014b50, true);
		record.setUint16(4, 20, true);
		record.setUint16(6, 20, true);
		record.setUint16(8, UTF8_FLAG, true);
		record.setUint16(14, DOS_DATE, true);
		record.setUint32(16, crc, true);
		record.setUint32(20, data.length, true);
		record.setUint32(24, data.length, true);
		record.setUint16(28, name.length, true);
		record.setUint32(42, offset, true);
		entry.set(name, 46);

		parts.push(local, data);
		central.push(entry);
		offset += local.length + data.length;
	}
	const centralSize = central.reduce((total, entry) => total + entry.length, 0);
	const end = new Uint8Array(22);
	const trailer = new DataView(end.buffer);
	trailer.setUint32(0, 0x06054b50, true);
	trailer.setUint16(8, files.length, true);
	trailer.setUint16(10, files.length, true);
	trailer.setUint32(12, centralSize, true);
	trailer.setUint32(16, offset, true);
	return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
