import test from "node:test";
import assert from "node:assert/strict";
import {
  AuthorizedRolesSchema,
  MAX_AUTHORIZED_ROLES,
  MAX_SCAN_IMPORT_ROLES,
} from "@xyzw/contracts";
import {
  formatWxRolePower,
  formatWxRolePowerLabel,
  formatWxSelectAllLabel,
  hasDuplicateWxRoleNames,
  hasWxRolePower,
  toggleAllWxRoleSelection,
  toggleWxRoleSelection,
} from "@/features/tokens/wxRoleDisplay";

test("formatWxRolePower distinguishes missing values, real zero, and 万/亿 units", () => {
  assert.equal(formatWxRolePower(undefined), "—");
  assert.equal(formatWxRolePower(null), "—");
  assert.equal(formatWxRolePower(Number.NaN), "—");
  assert.equal(formatWxRolePower(Number.POSITIVE_INFINITY), "—");
  assert.equal(formatWxRolePower(-100), "—");

  assert.equal(hasWxRolePower(undefined), false);
  assert.equal(hasWxRolePower(null), false);
  assert.equal(hasWxRolePower(0), true);

  assert.equal(formatWxRolePower(0), "0");
  assert.equal(formatWxRolePowerLabel(0), "战力 0");
  assert.equal(formatWxRolePowerLabel(null), "战力 —");
  assert.equal(formatWxRolePowerLabel(undefined), "战力 —");

  assert.equal(formatWxRolePower(950), "950");
  assert.equal(formatWxRolePower(10_000), "1万");
  assert.equal(formatWxRolePower(12_345), "1.23万");
  assert.equal(formatWxRolePower(85_600_000), "8560万");
  assert.equal(formatWxRolePower(99_999_999), "1亿");
  assert.equal(formatWxRolePower(100_000_000), "1亿");
  assert.equal(formatWxRolePower(120_000_000), "1.2亿");
  assert.equal(formatWxRolePower(128_000_000), "1.28亿");
  assert.equal(formatWxRolePowerLabel(128_000_000), "战力 1.28亿");
  assert.equal(formatWxRolePowerLabel(85_600_000), "战力 8560万");
});

test("AuthorizedRolesSchema accepts optional/nullable power and preserves cross-server same-name roles", () => {
  const parsed = AuthorizedRolesSchema.parse({
    items: [
      { id: "role-1001", name: "小鱼", server: "1001服", power: 128_000_000 },
      { id: "role-2036", name: "小鱼", server: "2036服", power: 85_600_000 },
      { id: "role-3001", name: "新手号", server: "3001服", power: 0 },
      { id: "role-4001", name: "旧接口角色", server: "4001服" },
      { id: "role-5001", name: "空战力角色", server: "5001服", power: null },
    ],
  });

  assert.equal(parsed.items.length, 5);
  assert.equal(parsed.items[0]?.power, 128_000_000);
  assert.equal(parsed.items[2]?.power, 0);
  assert.equal(parsed.items[3]?.power, undefined);
  assert.equal(parsed.items[4]?.power, null);

  assert.equal(
    AuthorizedRolesSchema.safeParse({
      items: [{ id: "bad-neg", name: "小鱼", server: "1001服", power: -1 }],
    }).success,
    false
  );
  assert.equal(
    AuthorizedRolesSchema.safeParse({
      items: [
        { id: "dup", name: "小鱼", server: "1001服", power: 100 },
        { id: "dup", name: "小鱼", server: "2036服", power: 200 },
      ],
    }).success,
    false
  );
});

test("same-name cross-server roles are detected and toggled independently by id", () => {
  const roles = [
    { id: "role-1001", name: "小鱼", server: "1001服", power: 128_000_000 },
    { id: "role-2036", name: "小鱼", server: "2036服", power: 85_600_000 },
  ];
  assert.equal(hasDuplicateWxRoleNames(roles), true);
  assert.equal(
    hasDuplicateWxRoleNames([
      { name: "小鱼" },
      { name: "大鱼" },
    ]),
    false
  );

  let selected: string[] = [];
  selected = toggleWxRoleSelection(selected, "role-1001");
  assert.deepEqual(selected, ["role-1001"]);
  selected = toggleWxRoleSelection(selected, "role-2036");
  assert.deepEqual(selected, ["role-1001", "role-2036"]);
  selected = toggleWxRoleSelection(selected, "role-1001");
  assert.deepEqual(selected, ["role-2036"]);
});

test("bulk WeChat role selection respects the single-batch import cap when roster exceeds 100 roles", () => {
  const largeRoster = Array.from({ length: 120 }, (_, i) => ({
    id: `role-${i + 1}`,
    name: `角色${i + 1}`,
    server: `${i + 1}服`,
    power: 1000 - i,
  }));
  assert.equal(AuthorizedRolesSchema.parse({ items: largeRoster }).items.length, 120);
  assert.equal(MAX_AUTHORIZED_ROLES, 500);
  assert.equal(MAX_SCAN_IMPORT_ROLES, 100);

  assert.equal(formatWxSelectAllLabel(0, 120), "全选前 100");
  const picked = toggleAllWxRoleSelection([], largeRoster);
  assert.equal(picked.length, 100);
  assert.equal(picked[0], "role-1");
  assert.equal(picked[99], "role-100");
  assert.equal(formatWxSelectAllLabel(picked.length, 120), "清空选择");
  assert.deepEqual(toggleAllWxRoleSelection(picked, largeRoster), []);

  assert.equal(formatWxSelectAllLabel(0, 2), "全选");
  assert.deepEqual(
    toggleAllWxRoleSelection([], [{ id: "a" }, { id: "b" }]),
    ["a", "b"]
  );
});
