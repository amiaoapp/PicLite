/** Keep each desktop IPC payload bounded when exporting many compressed images. */
export const MAX_NATIVE_EXPORT_BATCH_BYTES = 8 * 1024 * 1024;

export function* nativeExportBatches<T>(
  items: readonly T[],
  byteLength: (item: T) => number,
  maxBytes = MAX_NATIVE_EXPORT_BATCH_BYTES,
): Generator<T[]> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new RangeError("maxBytes must be positive");
  let batch: T[] = [];
  let batchBytes = 0;
  for (const item of items) {
    const size = byteLength(item);
    if (!Number.isFinite(size) || size < 0) throw new RangeError("item byte length must be non-negative");
    if (batch.length && batchBytes + size > maxBytes) {
      yield batch;
      batch = [];
      batchBytes = 0;
    }
    batch.push(item);
    batchBytes += size;
    // A single image may exceed the batch budget. Keep it intact as its own IPC call.
    if (batchBytes >= maxBytes) {
      yield batch;
      batch = [];
      batchBytes = 0;
    }
  }
  if (batch.length) yield batch;
}
