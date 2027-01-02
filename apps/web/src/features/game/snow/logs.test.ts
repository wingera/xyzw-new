import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SnowLog } from "@xyzw/contracts";
import { Logs, RecentLogs } from "./Logs";

function opening(id: number): SnowLog {
  return {
    id,
    createdAt: "2027-01-01T10:43:43.942Z",
    key: "globe",
    count: id * 4,
    confirmed: true,
    rewards: [{ key: null, type: 3, itemId: 5305, quantity: String(id) }],
  };
}

test("the activity view keeps the latest three receipts with item art and the full log retains older entries", () => {
  const logs = [4, 3, 2, 1].map(opening);
  const recent = renderToStaticMarkup(createElement(RecentLogs, { logs }));
  assert.match(recent, /role="log"/);
  assert.doesNotMatch(recent, /\b(?:sticky|fixed)\b/);
  assert.match(recent, /alt="雪景球"/);
  assert.match(recent, /alt="金雪景球"/);
  assert.match(recent, /×16.*×12.*×8/);
  assert.equal(recent.match(/<li /g)?.length, 3);
  assert.equal(renderToStaticMarkup(createElement(Logs, { logs })).match(/<li /g)?.length, 4);
});

test("the live log never reports an unverified request or rejected debit as a gain", () => {
  const logs: SnowLog[] = [
    { ...opening(2), confirmed: false },
    { ...opening(1), confirmed: false, key: "bronze-chest", rejectedCode: 400122 },
  ];
  const recent = renderToStaticMarkup(createElement(RecentLogs, { logs }));
  assert.match(recent, /待核对/);
  assert.match(recent, /箱数不符，未扣除/);
  assert.doesNotMatch(recent, /金雪景球|已核实|已到账/);
});

test("a verified inventory check without gain details has its own explanation", () => {
  const log = opening(1);
  log.rewards = [];
  log.packReadback = { sequence: 1, sampledAt: log.createdAt, gains: [], partial: true };
  const recent = renderToStaticMarkup(createElement(RecentLogs, { logs: [log] }));
  assert.match(recent, /回查已到账/);
  assert.match(recent, /未观察到可列出的资源增量/);
  assert.doesNotMatch(recent, /回包未列出奖励/);
});
