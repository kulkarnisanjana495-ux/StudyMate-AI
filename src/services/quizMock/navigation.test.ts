import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceAfterSuccessfulSave } from './navigation.ts';

test('Save & Next advances after a successful response save', async () => {
  const operations: string[] = [];
  const advanced = await advanceAfterSuccessfulSave(async () => {
    operations.push('save');
    return true;
  }, () => { operations.push('advance'); });
  assert.equal(advanced, true);
  assert.deepEqual(operations, ['save', 'advance']);
});

test('Save & Next remains on the question if response persistence fails', async () => {
  const operations: string[] = [];
  const advanced = await advanceAfterSuccessfulSave(async () => {
    operations.push('save');
    return false;
  }, () => { operations.push('advance'); });
  assert.equal(advanced, false);
  assert.deepEqual(operations, ['save']);
});
