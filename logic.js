"use strict";

// Ren logik utan koppling till sidan (matchning, mängder, datum). Testas med: node --test tests/
const Logic = (() => {
  const numberFormat = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 2 });
  const fmt = (value) => numberFormat.format(value);
  const keyOf = (text) => String(text).trim().replace(/\s+/g, " ").toLocaleLowerCase("sv");

  // Rensa och normalisera sparade manuella ingredienskopplingar.
  function cleanLinks(raw) {
    const clean = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
    for (const [key, value] of Object.entries(raw)) {
      if (!key.trim() || !value || typeof value !== "object" || Array.isArray(value)) continue;
      if (value.always === true) clean[keyOf(key)] = { always: true };
      else if (Array.isArray(value.names)) {
        clean[keyOf(key)] = { names: value.names.filter((name) => typeof name === "string").map(keyOf) };
      }
    }
    return clean;
  }

  function stem(word) {
    if (word.length > 5) {
      for (const end of ["erna", "arna", "orna", "er", "ar", "or"]) {
        if (word.endsWith(end)) return word.slice(0, -end.length);
      }
    }
    return word;
  }

  function tokens(text) {
    return String(text).toLocaleLowerCase("sv").replace(/\([^)]*\)/g, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean).map(stem);
  }

  // Försiktig automatisk koppling: ingrediensen och varan måste bestå av exakt samma ord.
  // Det är hellre "Saknas" än ett felaktigt "Finns" (en matlåda med köttfärs är inte köttfärs),
  // så resten kopplar du själv en gång med "Koppla".
  const signature = (text) => [...new Set(tokens(text))].sort().join(" ");

  function autoMatch(name, items) {
    const want = signature(name);
    if (!want) return [];
    return [...new Set(items.filter((item) => signature(item.name) === want).map((item) => keyOf(item.name)))];
  }

  function matchedNames(ingredient, items, links) {
    const link = links[keyOf(ingredient.name)];
    return link && link.names ? link.names : (link && link.always ? [] : autoMatch(ingredient.name, items));
  }

  function resolve(ingredient, items, links) {
    const link = links[keyOf(ingredient.name)];
    if (link && link.always) return { state: "alltid", label: "" };
    const names = new Set(matchedNames(ingredient, items, links));
    const matched = items.filter((item) => names.has(keyOf(item.name)));
    if (!matched.length) return { state: "saknas", label: "" };
    const label = [...new Set(matched.map((item) => `${item.name} (${item.zone})`))].slice(0, 3).join(", ");
    return { state: matched.some((item) => item.qty > 0) ? "finns" : "slut", label };
  }

  // Hur redo är receptet? missing = ingredienser som saknas eller är slut.
  function recipeReadiness(recipe, items, links) {
    const states = recipe.ingredients.map((ingredient) => resolve(ingredient, items, links).state);
    return { states, total: states.length, missing: states.filter((s) => s === "saknas" || s === "slut").length };
  }

  function parseAmount(text) {
    const match = /^(ca\.?\s*)?(\d+(?:[.,]\d+)?)\s*(.*)$/i.exec(String(text).trim());
    return match ? { approx: Boolean(match[1]), n: Number(match[2].replace(",", ".")), unit: match[3].trim() } : null;
  }

  function combineAmounts(list) {
    const amounts = list.filter(Boolean);
    const parsed = amounts.map(parseAmount);
    if (parsed.length && parsed.every(Boolean) && parsed.every((p) => p.unit.toLowerCase() === parsed[0].unit.toLowerCase())) {
      const sum = parsed.reduce((total, p) => total + p.n, 0);
      return `${parsed.some((p) => p.approx) ? "ca " : ""}${fmt(sum)}${parsed[0].unit ? " " + parsed[0].unit : ""}`;
    }
    return [...new Set(amounts)].join(" + ");
  }


  // Läs ett portionsantal utan att gissa om texten saknar ett tydligt tal.
  function parseServings(value) {
    const match = /^\s*(\d+(?:[.,]\d+)?)\b/.exec(String(value ?? ""));
    if (!match) return null;
    const number = Number(match[1].replace(",", "."));
    return Number.isFinite(number) && number > 0 && number <= 100 ? number : null;
  }

  // Skala endast mängder med ett tydligt numeriskt format. Okända uttryck lämnas orörda.
  function scaleAmount(value, factor) {
    const original = String(value ?? "").trim();
    if (!original || !Number.isFinite(factor) || factor <= 0) return original;
    const number = "(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:[.,]\\d+)?)";
    const range = new RegExp(`^(ca\\.?\\s*)?(${number})\\s*[-–]\\s*(${number})(\\s+.*)?$`, "i");
    const single = new RegExp(`^(ca\\.?\\s*)?(${number})(\\s+.*)?$`, "i");
    const toNumber = (raw) => {
      const parts = raw.trim().split(/\s+/);
      if (parts.length === 2 && parts[1].includes("/")) {
        const [n, d] = parts[1].split("/").map(Number);
        return Number(parts[0]) + (d ? n / d : 0);
      }
      if (raw.includes("/")) { const [n, d] = raw.split("/").map(Number); return d ? n / d : NaN; }
      return Number(raw.replace(",", "."));
    };
    const format = (n) => fmt(Math.round(n * 100) / 100);
    const r = range.exec(original);
    if (r) {
      const a = toNumber(r[2]), b = toNumber(r[3]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return original;
      return `${r[1] || ""}${format(a * factor)}–${format(b * factor)}${r[4] || ""}`;
    }
    const m = single.exec(original);
    if (!m) return original;
    const amount = toNumber(m[2]);
    if (!Number.isFinite(amount)) return original;
    return `${m[1] || ""}${format(amount * factor)}${m[3] || ""}`;
  }

  function instructionSteps(value) {
    return String(value ?? "").split(/\r?\n+/).map((line) => line.trim())
      .filter(Boolean).map((line) => line.replace(/^\s*(?:\d+[.)]|[-•])\s*/, "")).filter(Boolean);
  }

  // Förvaringsplats: läs gamla poster utan att kräva en datamigrering i Firebase.
  function storagePlace(item) {
    if (["Kyl", "Frys", "Skafferi"].includes(item && item.place)) return item.place;
    if (item && item.zone === "Frys") return "Frys";
    if (item && item.zone === "Skafferi") return "Skafferi";
    return "Kyl";
  }

  function storageZone(item) {
    return item && (item.zone === "Frys" || item.zone === "Skafferi")
      ? "Övrigt" : ((item && item.zone) || "Övrigt");
  }

  // ---------- Datum (lokal tid, veckan börjar på måndag) ----------
  const pad = (n) => String(n).padStart(2, "0");
  const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  function parseIso(text) {
    const [y, m, d] = String(text).split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
  function startOfWeek(date) {
    const day = (date.getDay() + 6) % 7;
    return addDays(new Date(date.getFullYear(), date.getMonth(), date.getDate()), -day);
  }
  const weekDays = (date) => Array.from({ length: 7 }, (_, i) => isoDate(addDays(startOfWeek(date), i)));
  function isoWeek(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 864e5 + 1) / 7);
  }

  return { fmt, keyOf, cleanLinks, stem, tokens, signature, autoMatch, matchedNames, resolve, recipeReadiness,
    parseAmount, combineAmounts, parseServings, scaleAmount, instructionSteps, storagePlace, storageZone, isoDate, parseIso, addDays, startOfWeek, weekDays, isoWeek };
})();

if (typeof module !== "undefined") module.exports = Logic;
