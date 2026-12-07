"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function scannerWith(fetchImpl) {
  const context = {
    window: {},
    navigator: {},
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    console,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../scanner.js"), "utf8"), context);
  return context.window.BarcodeScanner;
}

test("scanner avvisar ogiltiga streckkoder utan nätverksanrop", async () => {
  let calls = 0;
  const scanner = scannerWith(async () => { calls++; });
  await assert.rejects(scanner.lookup("123"), /8–14 siffror/);
  assert.equal(calls, 0);
});

test("scanner omvandlar Open Food Facts-svar till en säker produktpost", async () => {
  const scanner = scannerWith(async (url) => ({
    ok: true,
    json: async () => ({ status: 1, product: {
      product_name: "Havredryck", brands: "Exempel", quantity: "1 l", categories_tags: ["en:beverages"],
    } }),
  }));
  const product = await scanner.lookup("7310000000000");
  assert.equal(product.name, "Havredryck");
  assert.equal(product.brand, "Exempel");
  assert.equal(product.quantity, "1 l");
  assert.equal(product.barcode, "7310000000000");
  assert.deepEqual(Array.from(product.categories), ["en:beverages"]);
});

test("scanner rapporterar när streckkoden saknas i produktdatabasen", async () => {
  const scanner = scannerWith(async () => ({ ok: true, json: async () => ({ status: 0 }) }));
  await assert.rejects(scanner.lookup("7310000000000"), /Ingen produkt hittades/);
});
