import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { apngFixture } from "./apng-fixture.mjs";
import { editImageMetadata, htmlImageSnippet } from "../app/image-metadata.ts";

function pngChunks(data) {
  const chunks = [];
  let offset = 8;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("ascii", offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, body, bytes: data.subarray(offset, offset + 12 + length) });
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return chunks;
}

test("PNG metadata editing adds searchable text and XMP without changing image data", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/long-edge.png", import.meta.url)));
  const result = Buffer.from(editImageMetadata(source, "image/png", {
    title: "A <title>",
    description: "Sunrise",
    creator: "Ada",
    copyright: "Ada & Co",
    keywords: ["sky", "morning"],
    altText: "A sunrise over the sea",
  }));
  const before = pngChunks(Buffer.from(source));
  const after = pngChunks(result);
  const oldImageChunks = before.filter(({ type }) => ["IDAT", "acTL", "fcTL", "fdAT"].includes(type)).map(({ bytes }) => bytes);
  const newImageChunks = after.filter(({ type }) => ["IDAT", "acTL", "fcTL", "fdAT"].includes(type)).map(({ bytes }) => bytes);
  assert.deepEqual(newImageChunks, oldImageChunks);
  assert.equal(after.filter(({ type }) => type === "eXIf").length, 1);
  const text = after.filter(({ type }) => type === "iTXt").map(({ body }) => body.toString("utf8"));
  assert.ok(text.some((chunk) => chunk.startsWith("Title\0") && chunk.includes("A <title>")));
  assert.ok(text.some((chunk) => chunk.startsWith("XML:com.adobe.xmp\0") && chunk.includes("A &lt;title&gt;")));
});

test("editing an existing PNG replaces editable metadata and leaves unrelated chunks intact", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/long-edge.png", import.meta.url)));
  const first = editImageMetadata(source, "image/png", { title: "Old title", creator: "Creator" });
  const second = Buffer.from(editImageMetadata(first, "image/png", { title: "New title" }));
  const chunks = pngChunks(second);
  const titles = chunks.filter(({ type, body }) => type === "iTXt" && body.toString("utf8").startsWith("Title\0"));
  assert.equal(titles.length, 1);
  assert.ok(chunks.some(({ type, body }) => type === "iTXt" && body.toString("utf8").startsWith("Author\0") && body.toString("utf8").includes("Creator")));
});

test("PNG XMP updates one field while retaining the other Dublin Core fields", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/long-edge.png", import.meta.url)));
  const first = editImageMetadata(source, "image/png", { title: "Old title", creator: "Ada", copyright: "Ada rights" });
  const updated = Buffer.from(editImageMetadata(first, "image/png", { title: "New title" }));
  const xmp = pngChunks(updated).find(({ type, body }) => type === "iTXt" && body.toString("utf8").startsWith("XML:com.adobe.xmp\0"));
  assert.ok(xmp);
  const packet = xmp.body.toString("utf8");
  assert.ok(packet.includes("New title"));
  assert.ok(packet.includes("Ada"));
  assert.ok(packet.includes("Ada rights"));
  assert.ok(!packet.includes("Old title"));
});

test("APNG metadata edits preserve every animation chunk", () => {
  const source = apngFixture({ partial: true });
  const result = Buffer.from(editImageMetadata(new Uint8Array(source), "image/apng", {
    title: "Animated image",
    altText: "Two colored frames",
  }));
  const chunks = ["acTL", "fcTL", "fdAT", "IDAT"];
  for (const type of chunks) {
    assert.deepEqual(
      pngChunks(result).filter((item) => item.type === type).map((item) => item.bytes),
      pngChunks(source).filter((item) => item.type === type).map((item) => item.bytes),
    );
  }
});

test("JPEG metadata is inserted before the scan while existing EXIF entries and pixels remain", () => {
  const tiff = new Uint8Array(26);
  tiff.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const tiffView = new DataView(tiff.buffer);
  tiffView.setUint16(8, 1, true);
  tiffView.setUint16(10, 0x0100, true);
  tiffView.setUint16(12, 4, true);
  tiffView.setUint32(14, 1, true);
  tiffView.setUint32(18, 640, true);
  const exifHeader = new TextEncoder().encode("Exif\0\0");
  const app1Data = new Uint8Array(4 + exifHeader.length + tiff.length);
  app1Data.set([0xff, 0xe1]);
  new DataView(app1Data.buffer).setUint16(2, app1Data.length - 2, false);
  app1Data.set(exifHeader, 4);
  app1Data.set(tiff, 4 + exifHeader.length);
  const scan = new Uint8Array([0xff, 0xda, 0, 2, 0x11, 0x22, 0xff, 0xd9]);
  const source = new Uint8Array([0xff, 0xd8, ...app1Data, ...scan]);
  const result = editImageMetadata(source, "image/jpeg", { title: "Title", description: "Image description", creator: "Photographer" });
  assert.deepEqual(result.subarray(result.length - scan.length), scan);

  let offset = 2;
  let resultExif;
  while (offset < result.length && result[offset] === 0xff) {
    const marker = result[offset + 1];
    if (marker === 0xda) break;
    const length = (result[offset + 2] << 8) | result[offset + 3];
    const payload = result.subarray(offset + 4, offset + 2 + length);
    if (marker === 0xe1 && payload.subarray(0, exifHeader.length).every((byte, index) => byte === exifHeader[index])) {
      resultExif = payload.subarray(exifHeader.length);
    }
    offset += length + 2;
  }
  assert.ok(resultExif);
  const view = new DataView(resultExif.buffer, resultExif.byteOffset, resultExif.byteLength);
  const ifdOffset = view.getUint32(4, true);
  const count = view.getUint16(ifdOffset, true);
  const tags = Array.from({ length: count }, (_, index) => view.getUint16(ifdOffset + 2 + index * 12, true));
  assert.ok(tags.includes(0x0100), "existing ImageWidth tag should survive");
  assert.ok(tags.includes(0x010e), "ImageDescription should be added");
  assert.ok(tags.includes(0x013b), "Artist should be added");
});

test("HTML image snippets escape alt text and URL attributes", () => {
  assert.equal(
    htmlImageSnippet('https://images.test/a?x="1"&y=2', 'A <sunrise> & "sea"'),
    '<img src="https://images.test/a?x=&quot;1&quot;&amp;y=2" alt="A &lt;sunrise&gt; &amp; &quot;sea&quot;">',
  );
});
