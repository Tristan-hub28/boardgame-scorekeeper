import assert from "node:assert/strict";
import test from "node:test";
import { categories, categoryCards, catalogEntries, games, previewGames } from "../src/modules/game-catalog/registry";

test("every category has a distinct display entry and every preview stays outside playable games", () => {
  assert.deepEqual(categoryCards.map(category => category.id), Object.keys(categories));
  assert.equal(new Set(catalogEntries.map(game => game.id)).size, catalogEntries.length);
  for (const category of categoryCards)
    assert.ok(catalogEntries.some(game => game.category === category.id), `${category.id} has no games`);

  const available = catalogEntries.filter(game => game.availability === "available");
  assert.deepEqual(available.map(game => game.id), Object.keys(games));
  assert.deepEqual(available.map(game => game.id), ["baohuang", "gouji", "guandan", "doudizhu", "eightball"]);
  assert.deepEqual(previewGames.map(game => game.id),
    catalogEntries.filter(game => game.availability === "coming-soon").map(game => game.id));
  for (const game of previewGames)
    assert.equal(game.id in games, false, `${game.label} must not become a room type`);
});
