import test from "node:test";
import assert from "node:assert/strict";
import { createZipBlob } from "../app/zip-export.ts";

const readU32 = (bytes, offset) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);

test("ZIP export preserves source bytes and encodes UTF-8 filenames", async () => {
  const original = new Uint8Array([0, 1, 2, 255, 42]);
  const archive = new Uint8Array(await (await createZipBlob([{ name: "图片.webp", blob: new Blob([original], { type: "image/webp" }) }])).arrayBuffer());
  assert.equal(readU32(archive, 0), 0x04034b50);
  assert.equal(readU32(archive, archive.length - 22), 0x06054b50);
  const nameLength = new DataView(archive.buffer).getUint16(26, true);
  const filename = new TextDecoder().decode(archive.slice(30, 30 + nameLength));
  assert.equal(filename, "图片.webp");
  assert.deepEqual(archive.slice(30 + nameLength, 30 + nameLength + original.length), original);
});

test("ZIP export gives duplicate filenames distinct archive names", async () => {
  const archive = new Uint8Array(await (await createZipBlob([
    { name: "same.png", blob: new Blob(["a"]) },
    { name: "same.png", blob: new Blob(["b"]) },
  ])).arrayBuffer());
  const firstNameLength = new DataView(archive.buffer).getUint16(26, true);
  const secondLocalOffset = 30 + firstNameLength + 1;
  assert.equal(readU32(archive, secondLocalOffset), 0x04034b50);
  const secondNameLength = new DataView(archive.buffer).getUint16(secondLocalOffset + 26, true);
  assert.equal(new TextDecoder().decode(archive.slice(secondLocalOffset + 30, secondLocalOffset + 30 + secondNameLength)), "same (2).png");
});
