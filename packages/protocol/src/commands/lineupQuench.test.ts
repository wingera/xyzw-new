import assert from "node:assert/strict";
import test from "node:test";
import { parseLineupQuenches } from "./lineupQuench.js";

test("snapshot quench extraction preserves both faces and original slot indices without raw equipment", () => {
  const parsed = parseLineupQuenches({
    2: {
      enchantUId: "hidden",
      curQuenchId: 1,
      quenches: {
        5: { colorId: 6, attrId: "32", attrNum: "0.33", locked: 1 },
        1: { colorId: 0, attrNum: 0, nested: "hidden" },
      },
      quenches2: [
        null,
        { colorId: 7, attrId: 24, attrNum: -12, isLocked: false },
      ],
    },
    3: {
      quenches: [
        { slotId: 5, colorId: 4 },
        { slotId: 2, colorId: 6 },
      ],
      quenches2: {},
    },
    4: { quenches: [] },
  });
  assert.deepEqual(parsed, {
    2: {
      primary: [
        { slot: 1, colorId: 0, attrNum: 0 },
        { slot: 5, colorId: 6, attrId: 32, attrNum: 0.33, isLocked: true },
      ],
      secondary: [
        { slot: 1, colorId: 7, attrId: 24, attrNum: -12, isLocked: false },
      ],
    },
    3: {
      primary: [
        { slot: 2, colorId: 6 },
        { slot: 5, colorId: 4 },
      ],
      secondary: [],
    },
  });
});

test("malformed, conflicting or oversized quench rows never yield partial matching evidence", () => {
  const one = { slotId: 1, colorId: 6 };
  for (const invalid of [
    [one, one],
    { 0: one },
    { 13: one },
    [{ colorId: 8 }],
    [{ colorId: 1, isLocked: false, locked: 1 }],
    [{ attrNum: 13 }],
    [{ colorId: 1, attrId: -1 }],
    [{ colorId: 3, attrNum: Infinity }],
    Array.from({ length: 13 }, () => ({ colorId: 1 })),
  ])
    assert.equal(
      parseLineupQuenches({ 1: { quenches: [one], quenches2: invalid } }),
      undefined,
    );
  assert.equal(parseLineupQuenches({ 2: { quenches: [] } }), undefined);
});
