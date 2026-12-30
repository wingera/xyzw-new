import assert from "node:assert/strict";
import { test } from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { scheduledPlan, scheduledSettings } from "./plan.js";

test("a child timer keeps its parent check without enabling the parent's separate action", () => {
  const values = RoleSettingValuesSchema.parse({
    "daily.recruitEnable": true,
    "daily.recruitBuyIfShort": true,
    "event.gachaWorkshop": true,
    "event.gachaClaimTotal": true,
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerClimb": true,
    "dungeon.weirdTowerKey": true,
  });
  const due = new Set(["event.gachaClaimTotal", "dungeon.weirdTowerKey"]);
  const { scope } = scheduledPlan(values, [], due, due, () => ({}));
  assert.deepEqual(scope.keys, due);
  const now = scheduledSettings(values, scope);
  assert.equal(now["event.gachaWorkshop"], false);
  assert.equal(now["dungeon.weirdTowerEnable"], true);
  assert.equal(now["dungeon.weirdTowerClimb"], false);
  assert.equal(now["dungeon.weirdTowerKey"], true);
  assert.equal(now["daily.recruitBuyIfShort"], false);
  values["event.gachaWorkshop"] = false;
  values["dungeon.weirdTowerEnable"] = false;
  assert.equal(
    scheduledSettings(values, scope)["dungeon.weirdTowerKey"],
    false,
  );
  assert.deepEqual(scheduledPlan(values, [], due, due, () => ({})).modules, []);
});

test("monthly fishing follows its timer and cannot fall back to a single draw or a disabled time", () => {
  const values = RoleSettingValuesSchema.parse({
    "living.normalFish": true,
    "living.normalFishMonthly": true,
  });
  const managed = new Set(["living.normalFish"]);
  const select = () =>
    scheduledPlan(
      values,
      ["daily-tasks"],
      managed,
      new Set(["living.normalFish"]),
      () => ({}),
    );
  assert.deepEqual([...select().scope.keys], ["living.normalFishMonthly"]);
  managed.add("living.normalFishMonthly");
  assert.deepEqual(select().modules, []);
});

test("separate daily options only run on the role plan, while hangup extend follows claimHangup", () => {
  const values = RoleSettingValuesSchema.parse({
    "daily.claimHangup": true,
    "daily.blackMarket": true,
    "daily.blackMarketFridayNoon": true,
    "daily.blackMarketFallbackBuy": true,
  });
  const options = () => ({ "daily.hangupExtend": { maxPerDay: 2 } });
  const managed = new Set(["daily.claimHangup", "daily.blackMarket"]);
  const atNoon = scheduledPlan(
    values,
    [],
    managed,
    new Set(["daily.blackMarket"]),
    options,
  );
  assert.equal(atNoon.scope.extras, false);
  const selected = scheduledSettings(values, atNoon.scope);
  assert.equal(selected["daily.blackMarketFridayNoon"], true);
  assert.equal(selected["daily.blackMarketFallbackBuy"], true);
  assert.equal(selected["daily.claimHangup"], false);
  // Hang-up extend is paired with daily.claimHangup, so it does not wake the role plan before a claim.
  const waitingForClaim = scheduledPlan(
    values,
    ["daily-tasks"],
    managed,
    new Set(),
    options,
  );
  assert.equal(waitingForClaim.scope.extras, false);
  assert.equal(waitingForClaim.scope.daily, false);
  assert.deepEqual(waitingForClaim.modules, []);
  // Independent extras (arena pass) and standalone hangupExtend (when claimHangup is off) still use the role plan.
  const withPass = scheduledPlan(
    values,
    ["daily-tasks"],
    managed,
    new Set(),
    () => ({ "daily.arenaPass": true, "daily.hangupExtend": { maxPerDay: 4 } }),
  );
  assert.equal(withPass.scope.extras, true);
  assert.equal(withPass.scope.daily, false);
  assert.deepEqual(withPass.modules, ["daily-tasks"]);
  const standalone = scheduledPlan(
    RoleSettingValuesSchema.parse({ "daily.claimHangup": false }),
    ["daily-tasks"],
    managed,
    new Set(),
    options,
  );
  assert.equal(standalone.scope.extras, true);
  assert.deepEqual(standalone.modules, ["daily-tasks"]);
});
