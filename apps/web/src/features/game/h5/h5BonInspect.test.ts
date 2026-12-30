import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTypeSkeleton,
  compactDebugValue,
  inspectH5CommandBytes,
} from "./h5BonInspect";
import { fitEntryForTransport } from "./useH5DebugSync";

function encodeVarLen(n: number): number[] {
  const out: number[] = [];
  let v = n;
  do {
    let b = v & 127;
    v >>>= 7;
    if (v > 0) b |= 128;
    out.push(b);
  } while (v > 0);
  return out;
}

function encodeStr(s: string): number[] {
  const bytes = new TextEncoder().encode(s);
  return [5, ...encodeVarLen(bytes.length), ...bytes];
}

function encodeInt32(n: number): number[] {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setInt32(0, n, true);
  return [1, ...new Uint8Array(buf)];
}

function encodeInt64(n: bigint): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setBigInt64(0, n, true);
  return [2, ...new Uint8Array(buf)];
}

function encodeFloat64(n: number): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, n, true);
  return [4, ...new Uint8Array(buf)];
}

function encodeBytes(raw: Uint8Array): number[] {
  return [7, ...encodeVarLen(raw.length), ...raw];
}

function encodeArray(items: number[][]): number[] {
  const parts: number[] = [9, ...encodeVarLen(items.length)];
  for (const item of items) parts.push(...item);
  return parts;
}

function encodeMap(entries: Array<[string, number[]]>): Uint8Array {
  const parts: number[] = [8, ...encodeVarLen(entries.length)];
  for (const [k, v] of entries) {
    parts.push(...encodeStr(k), ...v);
  }
  return new Uint8Array(parts);
}

function packPx(bonPayload: Uint8Array, mask = 42): Uint8Array {
  const buf = new Uint8Array(4 + bonPayload.length);
  buf[0] = 0x70;
  buf[1] = 0x78;
  buf[2] = 0;
  buf[3] = 0;
  for (let i = 0; i < 8; i++) {
    const pos = i < 4 ? 3 : 2;
    const shift = 2 * (i % 4);
    buf[pos] = (buf[pos]! & ~(1 << shift)) | (((mask >> i) & 1) << shift);
  }
  for (let i = 0; i < bonPayload.length; i++) {
    buf[4 + i] = bonPayload[i]! ^ mask;
  }
  return buf;
}

function packPlUncompressed(bonPayload: Uint8Array, mask = 77): Uint8Array {
  // Minimal valid LZ4 frame with uncompressed block (MSB=1 in block header)
  const frame = new Uint8Array(7 + 4 + bonPayload.length + 4);
  const view = new DataView(frame.buffer);
  view.setUint32(0, 0x184d2204, true); // LZ4 magic
  frame[4] = 0x60; // FLG: version 01, B.Indep=1
  frame[5] = 0x40; // BD: 64KB max block size
  frame[6] = 0x82; // header checksum byte (not validated by lightweight browser decoder)
  view.setUint32(7, (0x80000000 | bonPayload.length) >>> 0, true);
  frame.set(bonPayload, 11);
  view.setUint32(11 + bonPayload.length, 0, true); // EndMark

  const end = Math.min(100, frame.length);
  for (let i = 0; i < end; i++) {
    frame[i] = frame[i]! ^ mask;
  }
  frame[0] = 0x70;
  frame[1] = 0x6c;
  for (let i = 0; i < 8; i++) {
    const pos = i < 4 ? 3 : 2;
    const shift = 2 * (i % 4);
    frame[pos] = (frame[pos]! & ~(1 << shift)) | (((mask >> i) & 1) << shift);
  }
  return frame;
}

test("inspectH5CommandBytes decodes PX BON packet, full envelope (ack/time), float types, and redacts sensitive fields", () => {
  const inner = encodeMap([
    ["score", encodeFloat64(1520.99998)],
    ["rank", encodeInt32(12)],
    ["signUpMap", encodeInt32(1)],
    ["reqSign", encodeStr("hmac-secret")],
    ["roleToken", encodeStr("super-secret-token")],
  ]);
  const outer = encodeMap([
    ["cmd", encodeStr("arena_getarearankresp")],
    ["seq", encodeInt32(6)],
    ["resp", encodeInt32(7)],
    ["ack", encodeInt32(3)],
    ["time", encodeInt64(1742068792116n)],
    ["code", encodeInt32(0)],
    ["extraMeta", encodeStr("kept")],
    ["body", encodeBytes(inner)],
  ]);

  const inspected = inspectH5CommandBytes(packPx(outer));
  assert.equal(inspected.ok, true);
  if (!inspected.ok) return;
  assert.equal(inspected.format, "px");
  assert.equal(inspected.compressed, false);
  assert.equal(inspected.cmd, "arena_getarearankresp");
  assert.equal(inspected.seq, 6);
  assert.equal(inspected.resp, 7);
  assert.equal(inspected.ack, 3);
  assert.equal(inspected.packetTime, 1742068792116);
  assert.equal(inspected.code, 0);
  assert.deepEqual(inspected.body, {
    score: 1520.99998,
    rank: 12,
    signUpMap: 1,
    reqSign: "[REDACTED]",
    roleToken: "[REDACTED]",
  });
  assert.equal(inspected.envelope.ack, 3);
  assert.equal(inspected.envelope.time, 1742068792116);
  assert.equal(inspected.envelope.extraMeta, "kept");
  assert.deepEqual(inspected.envelope.body, inspected.body);
  assert.deepEqual(inspected.structure, {
    score: "float(1520.99998)",
    rank: "int(12)",
    signUpMap: "int(1)",
    reqSign: "[REDACTED]",
    roleToken: "[REDACTED]",
  });
});

test("inspectH5CommandBytes preserves full local payloads without truncating large keys/arrays/strings while keeping redaction", () => {
  const entries: Array<[string, number[]]> = [];
  for (let i = 0; i < 120; i++) {
    entries.push([`field_${i}`, encodeInt32(i)]);
  }
  const bigList: number[][] = [];
  for (let i = 0; i < 80; i++) {
    bigList.push(encodeInt32(i));
  }
  const longText = "a".repeat(1200);
  entries.push(["items", encodeArray(bigList)]);
  entries.push(["longText", encodeStr(longText)]);
  entries.push(["sessionSecret", encodeStr("must-redact")]);

  const outer = encodeMap([
    ["cmd", encodeStr("Role_GetRoleInfoResp")],
    ["code", encodeInt32(0)],
    ["body", encodeBytes(encodeMap(entries))],
  ]);

  const inspected = inspectH5CommandBytes(packPx(outer));
  assert.equal(inspected.ok, true);
  if (!inspected.ok) return;
  const body = inspected.body as Record<string, unknown>;
  assert.equal(body.field_0, 0);
  assert.equal(body.field_119, 119);
  assert.equal((body.items as unknown[]).length, 80);
  assert.equal(body.longText, longText);
  assert.equal(body.sessionSecret, "[REDACTED]");
  assert.equal(body.__truncatedKeys, undefined);
});

test("inspectH5CommandBytes decodes PL (LZ4) frames and recursively decodes nested PX/BON/JSON Tag 7 binaries", () => {
  const nestedBon = encodeMap([
    ["winner", encodeInt32(1)],
    ["accessToken", encodeStr("hidden")],
  ]);
  const nestedPx = packPx(
    encodeMap([["replayRound", encodeInt32(5)]]),
    19,
  );
  const nestedJson = new TextEncoder().encode('{"stage":12,"ok":true}');
  const opaqueBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);

  const innerBody = encodeMap([
    ["bonBlob", encodeBytes(nestedBon)],
    ["pxBlob", encodeBytes(nestedPx)],
    ["jsonBlob", encodeBytes(nestedJson)],
    ["rawBlob", encodeBytes(opaqueBytes)],
  ]);
  // Wrap body itself in PX to verify nested envelope decoding on packet.body
  const outer = encodeMap([
    ["cmd", encodeStr("Fight_ReplayResp")],
    ["code", encodeInt32(0)],
    ["body", encodeBytes(packPx(innerBody, 55))],
  ]);

  const inspected = inspectH5CommandBytes(packPlUncompressed(outer));
  assert.equal(inspected.ok, true);
  if (!inspected.ok) return;
  assert.equal(inspected.format, "pl");
  assert.equal(inspected.compressed, true);
  assert.equal(inspected.cmd, "Fight_ReplayResp");
  assert.deepEqual(inspected.body, {
    bonBlob: { winner: 1, accessToken: "[REDACTED]" },
    pxBlob: { replayRound: 5 },
    jsonBlob: { stage: 12, ok: true },
    rawBlob: "<Uint8Array(6 bytes, hex: de ad be ef 01 02)>",
  });
});

test("inspectH5CommandBytes supports raw BON maps, JSON/text frames, and tolerates out-of-range BON string refs", () => {
  const rawBon = encodeMap([
    ["cmd", encodeStr("login_authuser")],
    ["serverId", encodeInt32(18248)],
  ]);
  const bonRes = inspectH5CommandBytes(rawBon);
  assert.equal(bonRes.ok, true);
  if (!bonRes.ok) return;
  assert.equal(bonRes.format, "bon");
  assert.equal(bonRes.cmd, "login_authuser");
  assert.deepEqual(bonRes.body, { serverId: 18248 });

  const jsonText = JSON.stringify({ cmd: "ping_json", seq: 2, body: { ok: true } });
  const jsonRes = inspectH5CommandBytes(new TextEncoder().encode(jsonText), {
    text: jsonText,
  });
  assert.equal(jsonRes.ok, true);
  if (!jsonRes.ok) return;
  assert.equal(jsonRes.format, "json");
  assert.equal(jsonRes.cmd, "ping_json");
  assert.deepEqual(jsonRes.body, { ok: true });

  // Tag 99 referencing index 99 when string table has only 2 entries
  const brokenRefMap = new Uint8Array([
    8,
    2,
    ...encodeStr("cmd"),
    ...encodeStr("test_ref"),
    ...encodeStr("broken"),
    99,
    99,
  ]);
  const refRes = inspectH5CommandBytes(packPx(brokenRefMap));
  assert.equal(refRes.ok, true);
  if (!refRes.ok) return;
  assert.equal(refRes.cmd, "test_ref");
  assert.deepEqual(refRes.body, { broken: "[invalid_str_ref:#99]" });
});

test("buildTypeSkeleton merges schemas across multiple array samples", () => {
  const skeleton = buildTypeSkeleton([
    { id: 1, name: "a" },
    { id: 2, name: "b", extra: "bonus" },
    { id: 3, name: "c", extra: null },
  ]);
  assert.deepEqual(skeleton, {
    __type: "array(3)",
    sample: {
      id: "int(1)",
      name: 'string("a")',
      "extra?": "string | null",
    },
  });
});

test("compactDebugValue and fitEntryForTransport keep large entries intact and step down oversized entries safely", () => {
  const largeObj: Record<string, unknown> = {};
  for (let i = 0; i < 150; i++) {
    largeObj[`k_${i}`] = `value_${i}`;
  }
  const compacted = compactDebugValue(largeObj) as Record<string, unknown>;
  assert.equal(Object.keys(compacted).length, 150);

  const huge = fitEntryForTransport({
    capturedAt: "2026-12-30T12:00:00.000Z",
    dir: "in",
    format: "px",
    cmd: "Huge_Resp",
    byteLength: 500_000,
    envelope: { cmd: "Huge_Resp", body: largeObj },
    body: {
      hugeList: Array.from({ length: 300 }, (_, i) => ({
        index: i,
        blob: "x".repeat(3000),
      })),
    },
    structure: { hugeList: "array(300)" },
  });
  assert.ok(new TextEncoder().encode(JSON.stringify(huge)).length <= 384 * 1024);
});

test("inspectH5CommandBytes handles non-game binary frames safely with hex preview", () => {
  const res = inspectH5CommandBytes(new Uint8Array([1, 2, 3, 0xff]));
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.format, "binary");
  assert.equal(res.rawHexPreview, "01 02 03 ff");
});
