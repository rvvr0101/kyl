"use strict";

(function (root) {
  const clean = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const stripBullet = (line) => line.replace(/^\s*(?:[-*•▪–—]|\d+[.)])\s*/, "").trim();

  function parseText(text) {
    const lines = String(text || "").replace(/\r/g, "").split("\n").map((line) => line.trim());
    const nonEmpty = lines.filter(Boolean);
    if (!nonEmpty.length) throw new Error("Klistra in ett recept först.");

    let name = "";
    let servings = "";
    let prepTime = "";
    let cookTime = "";
    let ingredientLines = [];
    let instructionLines = [];
    let section = "";
    const isIngredientHeading = /^(ingredienser|ingredients|du behöver|det här behöver du)\s*:??$/i;
    const isInstructionHeading = /^(gör så här|tillagning|instruktioner|beskrivning|method|instructions|preparation|så här gör du)\s*:??$/i;
    const isOtherHeading = /^(portioner?| servings?|förberedelse|tillagningstid|koktid|total tid|prep time|cook time)\b/i;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (isIngredientHeading.test(line)) { section = "ingredients"; continue; }
      if (isInstructionHeading.test(line)) { section = "instructions"; continue; }
      const servingMatch = line.match(/^(?:portioner?|servings?)\s*:?\s*(.+)$/i);
      if (servingMatch) { servings = clean(servingMatch[1]); continue; }
      const prepMatch = line.match(/^(?:förberedelsetid|prep(?:aration)? time)\s*:?\s*(.+)$/i);
      if (prepMatch) { prepTime = clean(prepMatch[1]); continue; }
      const cookMatch = line.match(/^(?:tillagningstid|koktid|cook time)\s*:?\s*(.+)$/i);
      if (cookMatch) { cookTime = clean(cookMatch[1]); continue; }
      if (isOtherHeading.test(line)) continue;
      if (!name && !section && line.length <= 120 && !/[.!?]$/.test(line)) { name = clean(line); continue; }
      if (section === "ingredients") ingredientLines.push(stripBullet(line));
      else if (section === "instructions") instructionLines.push(stripBullet(line));
    }

    if (!ingredientLines.length) {
      ingredientLines = nonEmpty.filter((line) => /\b\d+(?:[,.]\d+)?\s*(?:g|kg|ml|cl|dl|l|tsk|msk|krm|st|stycken|burk|paket|förp)\b/i.test(line))
        .map(stripBullet);
    }
    const ingredients = ingredientLines.map((line) => {
      const pipe = line.split(/\s*[|;\t]\s*/);
      if (pipe.length > 1) return { name: clean(pipe[0]), amount: clean(pipe[1]), category: clean(pipe[2]) };
      const match = line.match(/^((?:ca\.?\s*)?\d+(?:[,.]\d+)?\s*(?:g|kg|mg|ml|cl|dl|l|tsk|msk|krm|st|stycken|burk|burkar|paket|förp|påse|klyftor|cups?|tbsp|tsp|oz|lbs?|cloves|pinch(?:es)?)?\s*)\s+(.+)$/i);
      return match ? { name: clean(match[2]), amount: clean(match[1]), category: "" } : { name: clean(line), amount: "", category: "" };
    }).filter((item) => item.name).slice(0, 150);

    if (!ingredients.length) throw new Error("Jag hittade inga ingredienser. Kontrollera texten eller skriv ingredienserna en per rad.");
    return { name: name || "Importerat recept", ingredients, instructions: instructionLines.join("\n"), servings, prepTime, cookTime };
  }

  function flattenRecipe(value) {
    if (Array.isArray(value)) return value.flatMap(flattenRecipe);
    if (!value || typeof value !== "object") return [];
    const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    const own = types.some((type) => String(type || "").toLowerCase() === "recipe");
    const found = own ? [value] : [];
    if (Array.isArray(value["@graph"])) found.push(...flattenRecipe(value["@graph"]));
    return found;
  }

  function durationLabel(value) {
    const raw = clean(value);
    if (!raw) return "";
    const match = raw.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i);
    if (!match) return raw;
    const parts = [];
    if (match[1]) parts.push(`${match[1]} d`);
    if (match[2]) parts.push(`${match[2]} tim`);
    if (match[3]) parts.push(`${match[3]} min`);
    return parts.join(" ");
  }

  function imageUrl(value) {
    const candidate = Array.isArray(value) ? value[0] : value;
    const raw = candidate && typeof candidate === "object" ? candidate.url || candidate.contentUrl : candidate;
    try {
      const url = new URL(String(raw || ""));
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch { return ""; }
  }

  function fromJsonLd(documentText) {
    const scripts = [...String(documentText).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    const candidates = [];
    for (const match of scripts) {
      try { candidates.push(...flattenRecipe(JSON.parse(match[1].trim().replace(/^<!--[\s\S]*?-->/, "")))); } catch { /* ignorera trasig JSON-LD */ }
    }
    const recipe = candidates.find((candidate) => Array.isArray(candidate.recipeIngredient) && candidate.recipeIngredient.length)
      || candidates.find((candidate) => candidate.name && Array.isArray(candidate.recipeIngredient));
    if (!recipe) return null;
    const ingredients = (recipe.recipeIngredient || []).map((entry) => {
      const line = clean(entry);
      const match = line.match(/^((?:ca\.?\s*)?\d+(?:[,.]\d+)?\s*(?:g|kg|mg|ml|cl|dl|l|tsk|msk|krm|st|cups?|tbsp|tsp|oz|lbs?|cloves|pinch(?:es)?)?\s+)\s*(.+)$/i);
      return match ? { name: clean(match[2]), amount: clean(match[1]), category: "" } : { name: line, amount: "", category: "" };
    }).filter((entry) => entry.name);
    const instructions = (recipe.recipeInstructions || []).flatMap((step) => {
      if (typeof step === "string") return [clean(step)];
      if (step && typeof step.text === "string") return [clean(step.text)];
      if (step && Array.isArray(step.itemListElement)) return step.itemListElement.map((item) => clean(item.text || item.name)).filter(Boolean);
      return [];
    }).filter(Boolean).join("\n");
    const yieldValue = Array.isArray(recipe.recipeYield) ? recipe.recipeYield[0] : recipe.recipeYield;
    const servings = clean(yieldValue);
    return {
      name: clean(recipe.name) || "Importerat recept", ingredients, instructions,
      servings, prepTime: durationLabel(recipe.prepTime), cookTime: durationLabel(recipe.cookTime),
      image: imageUrl(recipe.image)
    };
  }

  function validateUrl(value) {
    let url;
    try { url = new URL(String(value || "").trim()); } catch { throw new Error("Ange en giltig webbadress."); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error("Endast http- och https-adresser stöds.");
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host) || /^10\./.test(host)
      || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      throw new Error("Lokala nätverksadresser kan inte importeras.");
    }
    return url.href;
  }

  async function importUrl(value) {
    const url = validateUrl(value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, { method: "GET", mode: "cors", credentials: "omit", redirect: "follow", signal: controller.signal,
        headers: { Accept: "text/html,application/xhtml+xml" } });
      if (!response.ok) throw new Error(`Webbsidan svarade med HTTP ${response.status}.`);
      const type = response.headers.get("content-type") || "";
      if (type && !/html|xhtml/i.test(type)) throw new Error("Länken verkar inte leda till en HTML-receptsida.");
      const html = await response.text();
      const recipe = fromJsonLd(html);
      if (!recipe) throw new Error("Hittade ingen läsbar Recipe-data. Prova att klistra in recepttexten i stället.");
      recipe.sourceUrl = url;
      return recipe;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("Det tog för lång tid att hämta sidan. Prova att klistra in recepttexten.");
      if (error instanceof TypeError) throw new Error("Webbsidan kunde inte hämtas, ofta på grund av CORS eller webbplatsens skydd. Klistra in recepttexten i stället.");
      throw error;
    } finally { clearTimeout(timeout); }
  }

  const api = { parseText, fromJsonLd, validateUrl, importUrl, imageUrl };
  root.RecipeImport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
