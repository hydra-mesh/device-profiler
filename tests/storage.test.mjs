import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const worker = readFileSync('.generated/worker.js', 'utf8');

// Run the shipped worker against synchronous OPFS semantics and a deterministic clock.
async function probe({ write = 0.75, read = 0.05, tick = 0.1, corrupt = false, stall = false, slowPilot = false } = {}) {
  let ms = 0, pattern, reply;
  const counts = { writes: 0, flushes: 0, reads: 0, closes: 0 };
  const handle = {
    write(buffer) {
      if (!counts.writes++) ms += 20;
      pattern = buffer[0];
      if (slowPilot && pattern === 60) ms += 80;
      ms += write;
      return buffer.length;
    },
    flush() { counts.flushes++; },
    read(buffer) {
      counts.reads++;
      ms += read;
      if (stall && pattern === 62 && !buffer[0]) ms += 40;
      for (let i = 0; i < buffer.length; i++) buffer[i] = pattern ^ (i & 255);
      if (corrupt) buffer[5]++;
      return buffer.length;
    },
    close() { counts.closes++; },
  };
  const context = {
    performance: { now: () => tick ? Math.round(ms / tick) * tick : 0 },
    postMessage: value => { reply = structuredClone(value); },
  };
  runInNewContext(worker, context);
  await context.onmessage({ data: {
    kind: 'storage', bytes: 1024, file: { createSyncAccessHandle: async () => handle },
  } });
  assert.equal(counts.closes, 1);
  assert.equal(counts.writes, counts.flushes);
  return { ...reply, counts };
}

test('cold allocation is excluded and sub-ms warm reads scale independently', async () => {
  const { result, counts } = await probe();
  const w = result.writeAndFlush.value, r = result.warmRead.value;
  assert.equal(w.passes, 24);
  assert.ok(Math.abs(r.passes - 400) <= 1);
  assert.equal(counts.writes, 5 + 3 * w.passes);
  assert.equal(counts.reads, 17 + 3 * r.passes);
  for (const rate of [w, r]) {
    assert.equal(rate.quality, 'clean');
    assert.deepEqual(rate.warnings, []);
    assert.deepEqual(rate.samples, rate.elapsedMs.map(ms => 1024 * rate.passes * 1000 / ms));
  }
});

test('slow writes reduce work and a read stall stays visible in the public samples', async () => {
  const { result } = await probe({ write: 25, stall: true });
  assert.equal(result.writeAndFlush.value.passes, 1);
  assert.equal(result.warmRead.value.quality, 'warning');
  assert.deepEqual(result.warmRead.value.warnings, ['high-spread']);
});

test('a frozen clock stops at the pass caps without inventing a speed', async () => {
  const { result, counts } = await probe({ tick: 0 });
  assert.equal(counts.writes, 5 + 3 * 24);
  assert.equal(counts.reads, 17 + 3 * 512);
  for (const rate of [result.writeAndFlush, result.warmRead]) {
    assert.deepEqual(rate, { status: 'unavailable', reason: 'timer-resolution' });
  }
});

test('calibration refuses corrupt readback and closes the file', async () => {
  assert.equal((await probe({ corrupt: true })).reason, 'failed');
});

test('sub-ms intervals at the hard cap remain warnings, not clean rates', async () => {
  const { result } = await probe({ read: 0.001 });
  assert.equal(result.warmRead.value.passes, 512);
  assert.equal(result.warmRead.value.quality, 'warning');
  assert.deepEqual(result.warmRead.value.warnings, ['short-interval']);
});

test('one stalled pilot cannot reduce the workload of every timed sample', async () => {
  const stable = await probe({ write: 2 });
  const slow = await probe({ write: 2, slowPilot: true });
  assert.equal(slow.result.writeAndFlush.value.passes, 10);
  assert.equal(slow.result.writeAndFlush.value.median, stable.result.writeAndFlush.value.median);
});
