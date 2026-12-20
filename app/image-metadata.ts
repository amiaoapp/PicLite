export type ImageMetadata = {
  title?: string;
  description?: string;
  creator?: string;
  copyright?: string;
  keywords?: string[];
  altText?: string;
};

const JPEG_XMP_HEADER = new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0");
const EXIF_HEADER = new TextEncoder().encode("Exif\0\0");
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function nonempty(value?: string) {
  return value?.trim() || undefined;
}

function hasMetadata(metadata: ImageMetadata) {
  return !!(
    nonempty(metadata.title) || nonempty(metadata.description) || nonempty(metadata.creator) ||
    nonempty(metadata.copyright) || nonempty(metadata.altText) || metadata.keywords?.some((item) => item.trim())
  );
}

function xmlEscape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function xmpFields(metadata: ImageMetadata) {
  const title = nonempty(metadata.title);
  const description = nonempty(metadata.description) || nonempty(metadata.altText);
  const creator = nonempty(metadata.creator);
  const rights = nonempty(metadata.copyright);
  const keywords = (metadata.keywords || []).map((item) => item.trim()).filter(Boolean);
  const fields = [
    title && `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(title)}</rdf:li></rdf:Alt></dc:title>`,
    description && `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(description)}</rdf:li></rdf:Alt></dc:description>`,
    creator && `<dc:creator><rdf:Seq><rdf:li>${xmlEscape(creator)}</rdf:li></rdf:Seq></dc:creator>`,
    rights && `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(rights)}</rdf:li></rdf:Alt></dc:rights>`,
    keywords.length && `<dc:subject><rdf:Bag>${keywords.map((item) => `<rdf:li>${xmlEscape(item)}</rdf:li>`).join("")}</rdf:Bag></dc:subject>`,
  ].filter(Boolean).join("");
  return fields || undefined;
}

function mergeXmp(existing: string, fields: string, metadata: ImageMetadata) {
  if (!existing) return undefined;
  const replaceFields = [
    ["dc:title", !!nonempty(metadata.title)],
    ["dc:description", !!(nonempty(metadata.description) || nonempty(metadata.altText))],
    ["dc:creator", !!nonempty(metadata.creator)],
    ["dc:rights", !!nonempty(metadata.copyright)],
    ["dc:subject", !!metadata.keywords?.some((item) => item.trim())],
  ] as const;
  const pattern = new RegExp(`<(?:${replaceFields.filter(([, replace]) => replace).map(([name]) => name.replace(":", "\\:")).join("|")})(?:\\s[^>]*)?>[\\s\\S]*?<\\/(?:${replaceFields.filter(([, replace]) => replace).map(([name]) => name.replace(":", "\\:")).join("|")})>`, "g");
  const updated = existing.replace(pattern, "");
  const description = /(<rdf:Description\b[^>]*>)([\s\S]*?)(<\/rdf:Description>)/;
  if (description.test(updated)) return updated.replace(description, (_match, open: string, body: string, close: string) => `${open}${body}${fields}${close}`);
  const selfClosing = /<rdf:Description\b([^>]*)\/>/;
  if (selfClosing.test(updated)) return updated.replace(selfClosing, (_match, attributes: string) => `<rdf:Description${attributes}>${fields}</rdf:Description>`);
  if (/<\/rdf:RDF>/.test(updated)) return updated.replace("</rdf:RDF>", `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${fields}</rdf:Description></rdf:RDF>`);
  return undefined;
}

function xmpPacket(metadata: ImageMetadata, existing?: string) {
  const fields = xmpFields(metadata);
  if (!fields) return undefined;
  const packet = existing ? mergeXmp(existing, fields, metadata) : undefined;
  if (packet) return new TextEncoder().encode(packet);
  return new TextEncoder().encode(
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${fields}</rdf:Description>` +
    `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
  );
}

function exifTiff(metadata: ImageMetadata, existing?: Uint8Array) {
  const values: Array<[number, string | undefined]> = [
    [0x010e, nonempty(metadata.description) || nonempty(metadata.altText)],
    [0x013b, nonempty(metadata.creator)],
    [0x8298, nonempty(metadata.copyright)],
  ] as const;
  const entries = values.filter((entry): entry is [number, string] => !!entry[1]);
  if (!entries.length) return existing?.length ? new Uint8Array(existing) : undefined;

  const text = new TextEncoder();
  const littleEndian = !existing || existing[0] === 0x49 && existing[1] === 0x49;
  const base = existing?.length ? new Uint8Array(existing) : new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const originalView = new DataView(base.buffer, base.byteOffset, base.byteLength);
  const retained: Uint8Array[] = [];
  let nextIfdOffset = 0;
  if (existing?.length) {
    const bigEndian = existing[0] === 0x4d && existing[1] === 0x4d;
    if ((!littleEndian && !bigEndian) || originalView.getUint16(2, littleEndian) !== 42) {
      throw new Error("Existing EXIF data cannot be updated safely");
    }
    const ifdOffset = originalView.getUint32(4, littleEndian);
    if (ifdOffset + 2 > base.length) throw new Error("Existing EXIF data cannot be updated safely");
    const count = originalView.getUint16(ifdOffset, littleEndian);
    const entriesEnd = ifdOffset + 2 + count * 12;
    if (entriesEnd + 4 > base.length) throw new Error("Existing EXIF data cannot be updated safely");
    const replace = new Set(entries.map(([tag]) => tag));
    for (let index = 0; index < count; index += 1) {
      const start = ifdOffset + 2 + index * 12;
      if (!replace.has(originalView.getUint16(start, littleEndian))) retained.push(base.slice(start, start + 12));
    }
    nextIfdOffset = originalView.getUint32(entriesEnd, littleEndian);
  }
  const allEntries = [...retained, ...entries.map((entry) => entry as readonly [number, string])]
    .sort((left, right) => {
      const leftTag = left instanceof Uint8Array ? new DataView(left.buffer, left.byteOffset, left.byteLength).getUint16(0, littleEndian) : left[0];
      const rightTag = right instanceof Uint8Array ? new DataView(right.buffer, right.byteOffset, right.byteLength).getUint16(0, littleEndian) : right[0];
      return leftTag - rightTag;
    });
  const ifdOffset = (base.length + 1) & ~1;
  const stringBytes = entries.reduce((sum, entry) => sum + text.encode(entry[1]).length + 1, 0);
  const output = new Uint8Array(ifdOffset + 2 + allEntries.length * 12 + 4 + stringBytes);
  output.set(base);
  const view = new DataView(output.buffer);
  const write16 = (offset: number, value: number) => view.setUint16(offset, value, littleEndian);
  const write32 = (offset: number, value: number) => view.setUint32(offset, value, littleEndian);
  write32(4, ifdOffset);
  write16(ifdOffset, allEntries.length);
  let stringOffset = ifdOffset + 2 + allEntries.length * 12 + 4;
  allEntries.forEach((entry, index) => {
    const entryOffset = ifdOffset + 2 + index * 12;
    if (entry instanceof Uint8Array) {
      output.set(entry, entryOffset);
      return;
    }
    const [tag, value] = entry;
    const bytes = text.encode(value);
    write16(entryOffset, tag);
    write16(entryOffset + 2, 2);
    write32(entryOffset + 4, bytes.length + 1);
    write32(entryOffset + 8, stringOffset);
    output.set(bytes, stringOffset);
    stringOffset += bytes.length + 1;
  });
  write32(ifdOffset + 2 + allEntries.length * 12, nextIfdOffset);
  return output;
}

function join(parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function jpegSegment(marker: number, payload: Uint8Array) {
  const length = payload.length + 2;
  if (length > 0xffff) throw new Error("Image metadata is too large for a JPEG segment");
  return join([new Uint8Array([0xff, marker, length >> 8, length & 0xff]), payload]);
}

function isJpegMetadataSegment(input: Uint8Array, marker: number, start: number, end: number) {
  if (marker !== 0xe1) return false;
  const data = input.subarray(start, end);
  const xmp = data.length >= JPEG_XMP_HEADER.length && JPEG_XMP_HEADER.every((byte, index) => data[index] === byte);
  const exif = data.length >= EXIF_HEADER.length && EXIF_HEADER.every((byte, index) => data[index] === byte);
  return xmp || exif;
}

function editJpeg(input: Uint8Array, metadata: ImageMetadata) {
  if (!hasMetadata(metadata)) return new Uint8Array(input);
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) throw new Error("Invalid JPEG data");
  const segments: Uint8Array[] = [input.subarray(0, 2)];
  let existingExif: Uint8Array | undefined;
  let existingXmp: string | undefined;
  let offset = 2;
  while (offset < input.length) {
    if (input[offset] !== 0xff) throw new Error("Invalid JPEG segment data");
    let markerOffset = offset;
    while (input[markerOffset] === 0xff) markerOffset += 1;
    const marker = input[markerOffset];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segments.push(input.subarray(offset, markerOffset + 1));
      offset = markerOffset + 1;
      continue;
    }
    if (markerOffset + 3 >= input.length) throw new Error("Invalid JPEG segment length");
    const length = (input[markerOffset + 1] << 8) | input[markerOffset + 2];
    const end = markerOffset + 1 + length;
    if (length < 2 || end > input.length) throw new Error("Invalid JPEG segment length");
    if (isJpegMetadataSegment(input, marker, markerOffset + 3, end)) {
      const payload = input.subarray(markerOffset + 3, end);
      if (!existingExif && EXIF_HEADER.every((byte, index) => payload[index] === byte)) existingExif = payload.subarray(EXIF_HEADER.length);
      if (!existingXmp && JPEG_XMP_HEADER.every((byte, index) => payload[index] === byte)) existingXmp = new TextDecoder().decode(payload.subarray(JPEG_XMP_HEADER.length));
    } else segments.push(input.subarray(offset, end));
    offset = end;
  }

  const tiff = exifTiff(metadata, existingExif);
  if (tiff) segments.push(jpegSegment(0xe1, join([EXIF_HEADER, tiff])));
  const xmp = xmpPacket(metadata, existingXmp);
  if (xmp) segments.push(jpegSegment(0xe1, join([JPEG_XMP_HEADER, xmp])));
  segments.push(input.subarray(offset));
  return join(segments);
}

function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const typeBytes = new TextEncoder().encode(type);
  const output = new Uint8Array(data.length + 12);
  const view = new DataView(output.buffer);
  view.setUint32(0, data.length, false);
  output.set(typeBytes, 4);
  output.set(data, 8);
  view.setUint32(data.length + 8, crc32(output.subarray(4, data.length + 8)), false);
  return output;
}

function pngTextChunk(keyword: string, value: string) {
  return pngChunk("iTXt", join([new TextEncoder().encode(keyword), new Uint8Array([0, 0, 0, 0, 0]), new TextEncoder().encode(value)]));
}

function shouldReplacePngChunk(type: string, data: Uint8Array, metadata: ImageMetadata) {
  if (type !== "tEXt" && type !== "zTXt" && type !== "iTXt" && type !== "eXIf") return false;
  if (type === "eXIf") return !!exifTiff(metadata, data);
  const separator = data.indexOf(0);
  const keyword = new TextDecoder().decode(data.subarray(0, separator < 0 ? data.length : separator));
  const replaced = new Set<string>();
  if (nonempty(metadata.title)) replaced.add("Title");
  if (nonempty(metadata.description) || nonempty(metadata.altText)) replaced.add("Description");
  if (nonempty(metadata.creator)) replaced.add("Author");
  if (nonempty(metadata.copyright)) replaced.add("Copyright");
  if (metadata.keywords?.some((item) => item.trim())) replaced.add("Keywords");
  if (xmpPacket(metadata)) replaced.add("XML:com.adobe.xmp");
  return replaced.has(keyword);
}

function editPng(input: Uint8Array, metadata: ImageMetadata) {
  if (!hasMetadata(metadata)) return new Uint8Array(input);
  if (input.length < PNG_SIGNATURE.length || !PNG_SIGNATURE.every((byte, index) => input[index] === byte)) {
    throw new Error("Invalid PNG data");
  }
  const chunks: Array<{ type: string; data: Uint8Array; bytes: Uint8Array }> = [];
  let existingExif: Uint8Array | undefined;
  let offset = PNG_SIGNATURE.length;
  let existingXmp: string | undefined;
  while (offset + 12 <= input.length) {
    const length = new DataView(input.buffer, input.byteOffset + offset, 4).getUint32(0, false);
    const end = offset + 12 + length;
    if (end > input.length) throw new Error("Invalid PNG chunk length");
    const type = new TextDecoder().decode(input.subarray(offset + 4, offset + 8));
    const data = input.subarray(offset + 8, end - 4);
    if (type === "eXIf" && !existingExif) existingExif = data;
    if (type === "iTXt" && !existingXmp && new TextDecoder().decode(data).startsWith("XML:com.adobe.xmp\0")) {
      const body = data.subarray("XML:com.adobe.xmp".length + 1);
      let textStart = body.indexOf(0, 2);
      if (textStart >= 0) textStart = body.indexOf(0, textStart + 1);
      if (textStart >= 0) existingXmp = new TextDecoder().decode(body.subarray(textStart + 1));
    }
    chunks.push({ type, data, bytes: input.subarray(offset, end) });
    offset = end;
    if (type === "IEND") break;
  }
  if (offset !== input.length || chunks.at(-1)?.type !== "IEND") throw new Error("Invalid PNG chunk data");

  const metadataChunks: Uint8Array[] = [];
  const tiff = exifTiff(metadata, existingExif);
  if (tiff) metadataChunks.push(pngChunk("eXIf", tiff));
  const entries = [
    ["Title", nonempty(metadata.title)],
    ["Description", nonempty(metadata.description) || nonempty(metadata.altText)],
    ["Author", nonempty(metadata.creator)],
    ["Copyright", nonempty(metadata.copyright)],
    ["Keywords", metadata.keywords?.map((item) => item.trim()).filter(Boolean).join(", ")],
  ] as const;
  for (const [keyword, value] of entries) {
    if (value) metadataChunks.push(pngTextChunk(keyword, value));
  }
  const xmp = xmpPacket(metadata, existingXmp);
  if (xmp) metadataChunks.push(pngTextChunk("XML:com.adobe.xmp", new TextDecoder().decode(xmp)));

  const output: Uint8Array[] = [input.subarray(0, PNG_SIGNATURE.length)];
  for (const chunk of chunks) {
    if (!shouldReplacePngChunk(chunk.type, chunk.data, metadata)) output.push(chunk.bytes);
    if (chunk.type === "IHDR") output.push(...metadataChunks);
  }
  return join(output);
}

export function editImageMetadata(input: Uint8Array, mimeType: string, metadata: ImageMetadata) {
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") return editJpeg(input, metadata);
  if (mimeType === "image/png" || mimeType === "image/apng") return editPng(input, metadata);
  throw new Error("Metadata editing currently supports JPEG and PNG/APNG images");
}

export function htmlImageSnippet(url: string, altText: string) {
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<img src="${escape(url)}" alt="${escape(altText)}">`;
}
