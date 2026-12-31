import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  HeroSkinPortrait,
  formatCompactSkinTag,
  resolveHeroSkinDisplay,
} from "./HeroSkinPortrait";

test("formatCompactSkinTag trims redundant hero suffix while preserving distinct skin labels", () => {
  assert.equal(formatCompactSkinTag("机甲·司马懿", "司马懿"), "机甲");
  assert.equal(formatCompactSkinTag("耀·龙王·司马懿", "司马懿"), "耀·龙王");
  assert.equal(formatCompactSkinTag("张辽", "张辽"), null);
  assert.equal(formatCompactSkinTag(null, "司马懿"), null);
});

test("resolveHeroSkinDisplay resolves skin head/body URLs and falls back cleanly", () => {
  const skinned = resolveHeroSkinDisplay(101, 10101);
  assert.equal(skinned.skinName, "机甲·司马懿");
  assert.equal(skinned.rarityLabel, "神话");
  assert.equal(skinned.rarityTone, "danger");
  assert.match(skinned.headUrl ?? "", /^\/game-assets\/objects\//);
  assert.equal(skinned.fallbackHeadUrl, "/team/simayi.png");
  assert.match(skinned.bodyUrl ?? "", /^\/game-assets\/objects\//);

  const plain = resolveHeroSkinDisplay(101, undefined);
  assert.equal(plain.skin, null);
  assert.equal(plain.headUrl, "/team/simayi.png");
  assert.match(plain.bodyUrl ?? "", /^\/game-assets\/objects\//);

  const mismatch = resolveHeroSkinDisplay(107, 10101);
  assert.equal(mismatch.skin, null);
  assert.equal(mismatch.headUrl, "/team/lvbu.png");
});

test("HeroSkinPortrait renders skin avatar and light-dismiss modal markup cleanly", () => {
  const skinnedHtml = renderToStaticMarkup(
    createElement(HeroSkinPortrait, {
      heroId: 101,
      heroName: "司马懿",
      skinId: 10101,
      avatarTone: "opponent",
    })
  );
  assert.match(skinnedHtml, /data-skin-id="10101"/);
  assert.match(skinnedHtml, /data-avatar-tone="opponent"/);
  assert.match(skinnedHtml, /alt="机甲·司马懿"/);
  assert.match(
    skinnedHtml,
    /src="\/game-assets\/objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.png"/
  );
  assert.match(skinnedHtml, /<dialog[^>]*closedby="any"/);

  const plainHtml = renderToStaticMarkup(
    createElement(HeroSkinPortrait, { heroId: 101, heroName: "司马懿" })
  );
  assert.match(plainHtml, /src="\/team\/simayi\.png"/);
  assert.doesNotMatch(plainHtml, /data-skin-id=/);
});
