import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RIBBON_STACK, TECH_GROUPS } from "./techStackData.ts";

const webPublicDir = fileURLToPath(new URL("../../../public/", import.meta.url));

test("homepage tech stack groups stay balanced with valid static icons and unique entries", () => {
  assert.equal(TECH_GROUPS.length, 3);
  const expectedCount = TECH_GROUPS[0]?.items.length ?? 0;
  assert.ok(expectedCount > 0);

  const seenNames = new Set<string>();
  for (const group of TECH_GROUPS) {
    assert.equal(
      group.items.length,
      expectedCount,
      `${group.workspace} item count should match other tech columns`
    );
    for (const item of group.items) {
      assert.ok(item.name.trim().length > 0);
      assert.ok(item.version.trim().length > 0);
      assert.ok(!seenNames.has(item.name), `duplicate tech item: ${item.name}`);
      seenNames.add(item.name);
      assert.ok(
        item.logoSrc || item.icon,
        `${item.name} must define logoSrc or fallback icon`
      );
      if (item.logoSrc) {
        const assetPath = join(webPublicDir, item.logoSrc.replace(/^\//, ""));
        assert.ok(existsSync(assetPath), `missing tech icon asset: ${item.logoSrc}`);
      }
    }
  }

  const seenRibbon = new Set<string>();
  for (const entry of RIBBON_STACK) {
    assert.ok(entry.label.trim().length > 0);
    assert.ok(!seenRibbon.has(entry.label), `duplicate ribbon entry: ${entry.label}`);
    seenRibbon.add(entry.label);
    if (entry.logoSrc) {
      const assetPath = join(webPublicDir, entry.logoSrc.replace(/^\//, ""));
      assert.ok(existsSync(assetPath), `missing ribbon icon asset: ${entry.logoSrc}`);
    }
  }
});
