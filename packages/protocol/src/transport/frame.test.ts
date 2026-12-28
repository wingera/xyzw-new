import assert from "node:assert/strict";
import test from "node:test";
import { bon } from "../bon/codec.js";
import { pack } from "../bon/envelope.js";
import { decodeFrame, decodeLoginFrame } from "./frame.js";

test("HTTP login accepts a bounded BON map with or without PX/PL wrapping", () => {
  const data = { roles: [] };
  const raw = bon.encode({ seq: 3, resp: 3, body: bon.encode(data) });
  for (const bytes of [raw, pack(raw, false), pack(raw, true)]) {
    assert.deepEqual(decodeLoginFrame(bytes, raw.length).body, data);
    assert.throws(() => decodeLoginFrame(bytes, raw.length - 1));
  }
  assert.throws(() => decodeFrame(raw, 4096));
  assert.throws(() => decodeLoginFrame(raw.subarray(0, -1), 4096));
  assert.throws(() =>
    decodeLoginFrame(Buffer.concat([raw, Buffer.of(0)]), 4096),
  );
  assert.throws(() => decodeLoginFrame(bon.encode([]), 4096));
});

test("HTTP login accepts direct role fields without a nested body", () => {
  const raw = bon.encode({ code: 0, roles: { "1028": { roleId: "r1" } } });
  assert.deepEqual(decodeLoginFrame(raw, 4096).body, {
    code: 0,
    roles: { "1028": { roleId: "r1" } },
  });
  assert.deepEqual(decodeLoginFrame(pack(raw, true), 4096).body, {
    code: 0,
    roles: { "1028": { roleId: "r1" } },
  });
});

// Build the catalogue independently of the writer's 200k-node limit.
// The last role references a string first seen in a discarded catalogue row.
function catalogue(rows: number) {
  const row = bon.encode({ name: "测试", status: 0, hot: 1 });
  const count = [rows];
  for (let i = 0; count[i]! >= 128; i++) {
    count.push(count[i]! >>> 7);
    count[i] = (count[i]! & 127) | 128;
  }
  return Buffer.concat([
    Buffer.of(8, 2),
    bon.encode("serverList"),
    Buffer.of(9, ...count),
    Buffer.alloc(rows * row.length, row),
    bon.encode("roles"),
    Buffer.of(9, 1, 8, 1, 99, 1, 99, 2),
  ]);
}

test("large catalogues are scanned without retaining unrelated server data", () => {
  const data = catalogue(32_000);
  const raw = bon.encode({ code: 0, body: data });
  assert.throws(() => decodeLoginFrame(raw, raw.length));
  for (const bytes of [data, raw, pack(raw, true)]) {
    const frame = decodeLoginFrame(bytes, raw.length, "serverList");
    assert.deepEqual(frame.body, { roles: [{ name: "测试" }] });
  }
  assert.throws(() =>
    decodeLoginFrame(data.subarray(0, -1), raw.length, "serverList"),
  );
});

test("discarded server-list fields remain bounded and validated", () => {
  const prefix = Buffer.concat([Buffer.of(8, 1), bon.encode("serverList")]);
  for (const bad of [
    Buffer.of(99, 80),
    Buffer.of(8, 2, 99, 0, 0, 99, 0, 0),
    Buffer.of(7, 10, 0),
    Buffer.of(9, 128, 128, 8),
    Buffer.of(...Array(65).fill([9, 1]).flat(), 0),
    Buffer.of(0, 0),
  ]) {
    const raw = Buffer.concat([prefix, bad]);
    assert.throws(() => decodeLoginFrame(raw, raw.length, "serverList"));
  }
});

test("server-list scanning has a hard work limit independent of output size", () => {
  const block = Buffer.concat([Buffer.of(9, 128, 128, 4), Buffer.alloc(65536)]);
  const data = Buffer.concat([
    Buffer.of(8, 1),
    bon.encode("serverList"),
    Buffer.of(9, 46),
    Buffer.alloc(46 * block.length, block),
  ]);
  assert.throws(() => decodeLoginFrame(data, data.length, "serverList"));
});

test("server-list normalizes omitted or null roles only when recognized catalog keys exist", () => {
  for (const payload of [
    bon.encode({ code: 0, body: bon.encode({ serverList: [], deletedRoles: {} }) }),
    bon.encode({ code: 0, body: bon.encode({ roles: null, serverList: [] }) }),
    bon.encode({ code: 0, body: bon.encode({ areaList: [], roleCount: {} }) }),
    bon.encode({ code: 0, roles: null, serverList: [] }),
    bon.encode({ code: 0, body: { serverList: [] } }),
  ]) {
    const frame = decodeLoginFrame(payload, 4096, "serverList");
    assert.equal(frame.terminal, false);
    assert.deepEqual((frame.body as { roles: unknown }).roles, {});
  }
  for (const incomplete of [
    bon.encode({ code: 0, seq: 3 }),
    bon.encode({ code: 0, body: bon.encode({}) }),
  ]) {
    const frame = decodeLoginFrame(incomplete, 4096, "serverList");
    assert.equal((frame.body as { roles?: unknown }).roles, undefined);
  }
  const wrongType = decodeLoginFrame(
    bon.encode({ code: 0, body: bon.encode({ roles: "bad", serverList: [] }) }),
    4096,
    "serverList",
  );
  assert.equal((wrongType.body as { roles?: unknown }).roles, "bad");
});
