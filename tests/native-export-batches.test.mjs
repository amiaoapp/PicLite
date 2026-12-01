import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_NATIVE_EXPORT_BATCH_BYTES, nativeExportBatches } from '../app/native-export-batches.ts';

test('large export lists are split into ordered IPC batches under the byte budget', () => {
  const files = Array.from({ length: 77 }, (_, index) => ({ index, bytes: 2_100_000 + index * 1000 }));
  const batches = Array.from(nativeExportBatches(files, file => file.bytes));
  assert.ok(batches.length > 1);
  assert.deepEqual(batches.flat(), files);
  for (const batch of batches) {
    assert.ok(batch.reduce((total, file) => total + file.bytes, 0) <= MAX_NATIVE_EXPORT_BATCH_BYTES);
  }
});

test('a single image larger than the budget is kept intact and isolated', () => {
  const files = [{ id: 'small-a', bytes: 3 }, { id: 'large', bytes: 20 }, { id: 'small-b', bytes: 2 }];
  assert.deepEqual(Array.from(nativeExportBatches(files, file => file.bytes, 10)), [[files[0]], [files[1]], [files[2]]]);
});

test('invalid sizes and budgets are rejected before export begins', () => {
  assert.throws(() => Array.from(nativeExportBatches([], () => 0, 0)), RangeError);
  assert.throws(() => Array.from(nativeExportBatches([{ bytes: -1 }], file => file.bytes)), RangeError);
});
