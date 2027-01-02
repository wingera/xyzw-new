import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GoldRate, ResourceTotals } from "./Packs";

const sample = (opened: number, gold: number) => ({ acquired: 760, goldAcquired: 11, opened, gold });

test("the inventory and opening views show the verified gold ratio to three decimals", () => {
  for (const [opened, gold, expected] of [
    [9, 3, "1:3.000"],
    [8, 2, "1:4.000"],
    [11, 3, "1:3.667"],
    [3, 0, "暂未出金"],
    [0, 0, "暂无样本"],
  ] as const) {
    for (const detail of [false, true]) {
      const html = renderToStaticMarkup(
        createElement(GoldRate, { stats: sample(opened, gold), detail }),
      );
      assert.ok(html.includes(expected));
      assert.doesNotMatch(html, /Infinity|NaN|%/);
    }
  }
});

test("event totals keep snow globe and wish bottle samples separate", () => {
  const html = renderToStaticMarkup(
    createElement(ResourceTotals, {
      totals: {
        packs: { globe: sample(12, 4), bottle: sample(19, 5) },
        spent: [],
        gains: [],
        missingReceipts: 0,
      },
    }),
  );
  assert.match(html, /已开 12 · 出金 4 · 1:3\.000/);
  assert.match(html, /已开 19 · 出金 5 · 1:3\.800/);
});
