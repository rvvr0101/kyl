"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../logic.js");

const item = (name, qty = 1, zone = "Mittenhylla") => ({ name, qty, zone });
const ing = (name) => ({ name, amount: "", category: "" });

test("keyOf normaliserar mellanslag och versaler", () => {
  assert.equal(L.keyOf("  Kyckling   Filé "), "kyckling filé");
});

test("cleanLinks normaliserar giltiga länkar och ignorerar felaktig data", () => {
  assert.deepEqual(L.cleanLinks(null), {});
  assert.deepEqual(L.cleanLinks([]), {});
  assert.deepEqual(L.cleanLinks({
    "  HÖNSBULJONG ": { names: [" Buljongtärning ", 42, null, "  Grönsaksfond  "] },
    " Salt ": { always: true },
    "": { always: true },
    "Fel typ": "inte ett objekt",
    "Tom post": {},
    "Arraypost": ["ignoreras"]
  }), {
    "hönsbuljong": { names: ["buljongtärning", "grönsaksfond"] },
    "salt": { always: true }
  });
});

test("parseAmount och combineAmounts", () => {
  assert.deepEqual(L.parseAmount("ca 2,5 dl"), { approx: true, n: 2.5, unit: "dl" });
  assert.equal(L.parseAmount("en nypa"), null);
  assert.equal(L.combineAmounts(["300 g", "200 g"]), "500 g");
  assert.equal(L.combineAmounts(["1 dl", "2 msk"]), "1 dl + 2 msk");
  assert.equal(L.combineAmounts(["ca 1 dl", "1 dl"]), "ca 2 dl");
});

test("resolve: finns, slut, saknas och alltid hemma", () => {
  const items = [item("Kycklingfilé", 2, "Frys"), item("Smör", 0)];
  assert.equal(L.resolve(ing("Kycklingfilé"), items, {}).state, "finns");
  assert.equal(L.resolve(ing("Smör"), items, {}).state, "slut");
  assert.equal(L.resolve(ing("Grädde"), items, {}).state, "saknas");
  assert.equal(L.resolve(ing("Salt"), items, { salt: { always: true } }).state, "alltid");
});

test("resolve: böjning och försiktig matchning", () => {
  assert.equal(L.resolve(ing("Tomater"), [item("Tomat")], {}).state, "finns");
  assert.equal(L.resolve(ing("Köttfärs"), [item("Matlåda köttfärs")], {}).state, "saknas");
});

test("resolve: manuell koppling", () => {
  const links = { hönsbuljong: { names: ["buljongtärning"] } };
  assert.equal(L.resolve(ing("Hönsbuljong"), [item("Buljongtärning")], links).state, "finns");
});

test("recipeReadiness räknar saknade och slut", () => {
  const recipe = { ingredients: [ing("Ägg"), ing("Mjölk"), ing("Smör")] };
  const items = [item("Ägg", 6), item("Smör", 0)];
  const r = L.recipeReadiness(recipe, items, {});
  assert.equal(r.total, 3);
  assert.equal(r.missing, 2);
});

test("veckohjälpare: måndag först, veckonummer", () => {
  const sunday = new Date(2026, 11, 6); // söndag 6 dec 2026
  const days = L.weekDays(sunday);
  assert.equal(days[0], "2026-11-30");
  assert.equal(days[6], "2026-12-06");
  assert.equal(L.isoWeek(sunday), 49);
  assert.equal(L.isoDate(L.parseIso("2026-12-06")), "2026-12-06");
  assert.equal(L.isoDate(L.addDays(L.parseIso("2026-12-31"), 1)), "2027-01-01");
});


test("förvaringsplatser läser gamla zoner utan att ändra dem", () => {
  assert.equal(L.storagePlace({ zone: "Frys" }), "Frys");
  assert.equal(L.storagePlace({ zone: "Skafferi" }), "Skafferi");
  assert.equal(L.storagePlace({ zone: "Dörr" }), "Kyl");
  assert.equal(L.storagePlace({ place: "Frys", zone: "Övrigt" }), "Frys");
  assert.equal(L.storageZone({ zone: "Frys" }), "Övrigt");
  assert.equal(L.storageZone({ zone: "Dörr" }), "Dörr");
});
