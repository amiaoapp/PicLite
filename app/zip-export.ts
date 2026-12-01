const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

async function crc32(blob: Blob) {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const byte of value) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
  } finally {
    reader.releaseLock();
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value: number) { return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]); }
function u32(value: number) { return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]); }

/** Builds a ZIP with stored entries, preserving each compressed image byte-for-byte. */
export async function createZipBlob(entries: Array<{ name: string; blob: Blob }>) {
  if (entries.length > 0xffff) throw new Error("ZIP 打包最多支持 65,535 个文件");
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const usedNames = new Set<string>();

  for (const entry of entries) {
    const originalName = Array.from(entry.name.replace(/[\\/]/g, "_")).map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? "_" : character;
    }).join("") || "image";
    const dot = originalName.lastIndexOf(".");
    const stem = dot > 0 ? originalName.slice(0, dot) : originalName;
    const extension = dot > 0 ? originalName.slice(dot) : "";
    let name = originalName;
    let duplicate = 2;
    while (usedNames.has(name)) name = `${stem} (${duplicate++})${extension}`;
    usedNames.add(name);
    const encodedName = new TextEncoder().encode(name);
    if (encodedName.length > 0xffff) throw new Error("ZIP 文件名过长");
    const size = entry.blob.size;
    if (size > 0xffffffff || offset > 0xffffffff) throw new Error("ZIP32 单个文件或压缩包不能超过 4 GB");
    const crc = await crc32(entry.blob);
    const local = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(size), ...u32(size), ...u16(encodedName.length), ...u16(0), ...encodedName,
    ]);
    parts.push(local, entry.blob);
    central.push(new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(size), ...u32(size), ...u16(encodedName.length), ...u16(0), ...u16(0), ...u16(0),
      ...u16(0), ...u32(0), ...u32(offset), ...encodedName,
    ]));
    offset += local.length + size;
  }

  const centralSize = central.reduce((sum, record) => sum + record.length, 0);
  if (offset + centralSize > 0xffffffff) throw new Error("ZIP32 压缩包不能超过 4 GB");
  parts.push(...central.map((record) => record.slice().buffer as ArrayBuffer));
  parts.push(new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(centralSize), ...u32(offset), ...u16(0),
  ]));
  return new Blob(parts, { type: "application/zip" });
}
