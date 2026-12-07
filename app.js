"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_ZONES = ["Översta hyllan", "Dörr", "Mittenhylla", "Nedersta hyllan", "Vänster låda", "Höger låda", "Frys", "Skafferi"];
const DEFAULT_UNITS = ["st", "pkt", "burk", "port", "förp"];
const CATEGORY_ORDER = ["Kött & Fågel", "Fisk & Skaldjur", "Grönsaker", "Frukt", "Mejeri", "Frysvaror",
  "Torrvaror", "Konserver", "Såser", "Smaksättare", "Buljong & Fond"];
const ZONE_FOR_CATEGORY = { "Frysvaror": "Frys", "Torrvaror": "Skafferi", "Konserver": "Skafferi",
  "Smaksättare": "Skafferi", "Buljong & Fond": "Skafferi" };
const COUNT_UNITS = ["st", "pkt", "burk", "port", "förp", "påse", "flask"];
const STATE_LABEL = { finns: "✅ Finns", slut: "⚠️ Slut", saknas: "❌ Saknas", alltid: "✔️ Alltid hemma" };
const BACKUP_DAYS = 14;
const MAX_QTY = 9999;

let db;
let items = [];
let recipes = [];
let links = {};            // ingrediens -> { names: [...] } eller { always: true }
let selected = new Set();  // valda recept-id
let checked = new Set();   // avbockade varor på inköpslistan
let expanded = new Set();  // uppfällda recept
let tab = "kylen";
let filter = "alla";
let placeFilter = "Kyl";
let query = "";
let editing = null;
let editingRecipe = null;
let linkTarget = null;
let linkChoice = new Set();
let undoAction = null;
let toastTimer = 0;
let wakeLock = null;
let wantWake = false;
let meals = [];            // planerade måltider: { date: "ÅÅÅÅ-MM-DD", recipeId?, name }
let shopping = [];         // egna varor på inköpslistan: { name, amount, done }
let shoppingDraft = "";    // text som skrivs i fältet "Lägg till vara" (överlever omritning)
let weekAnchor = new Date();
let recipeView = "alla";   // alla | nu | nara
let recipeSearch = "";
let favoriteOnly = false;
let activeCook = null;
const CLOUD_CONFIG = window.FRIDGE_FIREBASE || {};
const cloudEnabled = Boolean(CLOUD_CONFIG.apiKey && CLOUD_CONFIG.projectId);
const SHARED_KEYS = new Set(["links", "selected", "checked"]);
let cloud = null;
let cloudUser = null;
let cloudStatus = { pending: false, fromCache: true };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const { fmt, keyOf, cleanLinks, parseAmount, combineAmounts } = Logic; // se logic.js
const today = () => new Date().toLocaleDateString("sv-SE");
const collator = new Intl.Collator("sv", { numeric: true });

// ---------- Databas (IndexedDB, lokal lagring på enheten) ----------
function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function openDb() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("smart-fridge-tablet", 3);
    open.onupgradeneeded = () => {
      const d = open.result;
      if (!d.objectStoreNames.contains("items")) d.createObjectStore("items", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
      if (!d.objectStoreNames.contains("recipes")) d.createObjectStore("recipes", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("meals")) d.createObjectStore("meals", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("shopping")) d.createObjectStore("shopping", { keyPath: "id", autoIncrement: true });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

const getAll = (store) => request(db.transaction(store).objectStore(store).getAll());

async function putIn(store, value) {
  const tx = db.transaction(store, "readwrite");
  const finished = done(tx);
  const id = await request(tx.objectStore(store).put(value));
  await finished;
  return id;
}

async function deleteIn(store, id) {
  const tx = db.transaction(store, "readwrite");
  const finished = done(tx);
  tx.objectStore(store).delete(id);
  await finished;
}

async function replaceIn(store, list) {
  const tx = db.transaction(store, "readwrite");
  const finished = done(tx);
  const objectStore = tx.objectStore(store);
  objectStore.clear();
  list.forEach((value) => objectStore.add(value));
  await finished;
}

const dbPut = async (store, value) => (cloud ? cloud.put(store, value) : putIn(store, value));
const dbDelete = async (store, id) => (cloud ? cloud.remove(store, id) : deleteIn(store, id));
const dbReplace = async (store, list) => (cloud ? cloud.replace(store, list) : replaceIn(store, list));

async function replaceAllLocalBackup(data) {
  const stores = ["items", "recipes", "meals", "shopping", "meta"];
  const tx = db.transaction(stores, "readwrite");
  const finished = done(tx);
  for (const name of ["items", "recipes", "meals", "shopping"]) {
    const store = tx.objectStore(name);
    store.clear();
    for (const record of data[name]) store.put(record);
  }
  const meta = tx.objectStore("meta");
  meta.put(data.links, "links");
  meta.put(data.selected, "selected");
  meta.put(data.checked, "checked");
  meta.put(data.settings.wake, "wake");
  await finished;
}
// I molnläget kommer ändringar via synkningen, så där finns inget att läsa om.
async function reloadLocal() {
  if (cloud) return;
  items = await getAll("items");
  recipes = await getAll("recipes");
  meals = await getAll("meals");
  shopping = await getAll("shopping");
}

const metaGet = (key) => request(db.transaction("meta").objectStore("meta").get(key));

async function metaSet(key, value) {
  if (cloud && SHARED_KEYS.has(key)) return cloud.metaSet(key, value);
  const tx = db.transaction("meta", "readwrite");
  const finished = done(tx);
  tx.objectStore("meta").put(value, key);
  await finished;
}

async function saveMeta(key, value) {
  try { await metaSet(key, value); } catch (error) { toast(`Kunde inte spara: ${error.message}`); }
}
const saveLinks = () => saveMeta("links", links);
const saveSelected = () => saveMeta("selected", [...selected]);
const saveChecked = () => saveMeta("checked", [...checked]);

// ---------- Ändringar i kylen ----------
async function persist(item) {
  item.updatedAt = Date.now();
  try {
    item.id = await dbPut("items", item);
  } catch (error) {
    toast(`Kunde inte spara: ${error.message}`);
    await reloadLocal();
    render();
  }
}

async function changeQty(item, delta) {
  const next = Math.max(0, Math.round((item.qty + delta) * 100) / 100);
  if (next === item.qty) return;
  const before = { ...item };
  if (cloud) {
    cloud.adjust(item.id, next - item.qty); // differens: samtidiga ändringar från två personer räknas båda
  } else {
    item.qty = next;
    render();
    await persist(item);
  }
  toast(`${item.name}: ${fmt(before.qty)} → ${next === 0 ? "slut" : fmt(next)}`, () => restore(before));
}

async function restore(before) {
  const index = items.findIndex((item) => item.id === before.id);
  if (index >= 0) items[index] = before;
  else items.push(before);
  render();
  await persist(before);
}

async function removeItem(item, withUndo = true) {
  items = items.filter((other) => other.id !== item.id);
  render();
  try {
    await dbDelete("items", item.id);
  } catch (error) {
    toast(`Kunde inte ta bort: ${error.message}`);
    await reloadLocal();
    render();
    return;
  }
  if (withUndo) toast(`Tog bort ${item.name}`, () => restore({ ...item }));
}

// ---------- Meddelande med Ångra ----------
function toast(text, undo = null) {
  $("toast-text").textContent = text;
  $("toast-undo").hidden = !undo;
  undoAction = undo;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; undoAction = null; }, 6000);
}

$("toast-undo").onclick = async () => {
  const action = undoAction;
  $("toast").hidden = true;
  undoAction = null;
  if (action) await action();
};

// ---------- Receptjämförelse ----------
const matchedNames = (ingredient) => Logic.matchedNames(ingredient, items, links);
const resolve = (ingredient) => Logic.resolve(ingredient, items, links);

const recipeLabel = (recipe) => (/^(#\d+)\s*:/.exec(recipe.name) || [])[1] || recipe.name;
const sortedRecipes = () => [...recipes].sort((a, b) => collator.compare(a.name, b.name));

function shoppingList() {
  const wanted = new Map();
  const have = [];
  for (const recipe of sortedRecipes().filter((r) => selected.has(r.id))) {
    for (const ingredient of recipe.ingredients) {
      const { state } = resolve(ingredient);
      if (state === "finns" || state === "alltid") { have.push(ingredient.name); continue; }
      const key = keyOf(ingredient.name);
      if (!wanted.has(key)) wanted.set(key, { key, name: ingredient.name, amounts: [], recipes: [], category: "", state });
      const entry = wanted.get(key);
      entry.amounts.push(ingredient.amount);
      if (!entry.recipes.includes(recipeLabel(recipe))) entry.recipes.push(recipeLabel(recipe));
      if (!entry.category) entry.category = ingredient.category;
    }
  }
  const byCategory = new Map();
  for (const entry of wanted.values()) {
    const category = entry.category || "Övrigt";
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category).push({ ...entry, amount: combineAmounts(entry.amounts) });
  }
  const rank = (category) => (CATEGORY_ORDER.includes(category) ? CATEGORY_ORDER.indexOf(category) : 99);
  const groups = [...byCategory.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || collator.compare(a[0], b[0]))
    .map(([category, rows]) => ({ category, rows: rows.sort((a, b) => collator.compare(a.name, b.name)) }));
  return { groups, total: wanted.size, have: [...new Set(have)] };
}

// ---------- Visning ----------
const placeOf = (item) => Logic.storagePlace(item);
const zoneOf = (item) => Logic.storageZone(item);

function zoneOrder(place = placeFilter) {
  const used = new Set(items.filter((item) => placeOf(item) === place).map(zoneOf));
  const defaults = place === "Kyl" ? DEFAULT_ZONES.filter((z) => z !== "Frys" && z !== "Skafferi") : ["Övrigt"];
  const extra = [...used].filter((zone) => !defaults.includes(zone));
  return [...defaults.filter((zone) => used.has(zone)), ...extra];
}

function fillDatalists() {
  const options = (values) => [...new Set(values)].map((value) => el("option", { value }));
  $("zones").replaceChildren(...options([...DEFAULT_ZONES, ...items.map((i) => i.zone)]));
  $("units").replaceChildren(...options([...DEFAULT_UNITS, ...items.map((i) => i.unit)]));
  $("names").replaceChildren(...options(items.map((i) => i.name)));
}

function row(item) {
  const minus = el("button", { type: "button", className: "step secondary", textContent: "−",
    disabled: item.qty === 0, onclick: () => changeQty(item, -1) });
  minus.setAttribute("aria-label", `Minska ${item.name}`);
  const plus = el("button", { type: "button", className: "step", textContent: "+",
    onclick: () => changeQty(item, 1) });
  plus.setAttribute("aria-label", `Öka ${item.name}`);
  const qty = item.qty === 0
    ? el("span", { className: "qty" }, "Slut")
    : el("span", { className: "qty" }, fmt(item.qty), el("small", { textContent: item.unit }));
  const info = el("button", { type: "button", className: "info", onclick: () => openEdit(item) },
    el("span", { className: "name", textContent: item.name }),
    el("span", { className: "sub", textContent: item.note }));
  const parts = [info];
  if (item.qty === 0) {
    const listed = shopping.some((s) => !s.done && keyOf(s.name) === keyOf(item.name));
    const cart = el("button", { type: "button", className: "secondary small", textContent: listed ? "🛒 ✓" : "🛒",
      disabled: listed, onclick: () => addShopping(item.name) });
    cart.setAttribute("aria-label", listed ? `${item.name} ligger på inköpslistan` : `Lägg ${item.name} på inköpslistan`);
    parts.push(cart);
  }
  return el("div", { className: "row" + (item.qty === 0 ? " empty" : "") }, ...parts, minus, qty, plus);
}

function renderFridge() {
  const places = ["Kyl", "Frys", "Skafferi"];
  const inPlace = items.filter((item) => placeOf(item) === placeFilter);
  const zones = zoneOrder(placeFilter);
  const outCount = inPlace.filter((item) => item.qty === 0).length;
  if (filter === "slut" && !outCount) filter = "alla";
  if (filter !== "alla" && filter !== "slut" && !zones.includes(filter)) filter = "alla";

  $("place-chips").replaceChildren(...places.map((place) => {
    const count = items.filter((item) => placeOf(item) === place).length;
    return el("button", { type: "button", className: "chip" + (place === placeFilter ? " on" : ""),
      textContent: `${place === "Kyl" ? "🧊" : place === "Frys" ? "❄️" : "🥫"} ${place} (${count})`,
      onclick: () => { placeFilter = place; filter = "alla"; render(); } });
  }));

  const chips = [["alla", `Alla (${inPlace.length})`],
    ...zones.map((zone) => [zone, `${zone} (${inPlace.filter((i) => zoneOf(i) === zone).length})`])];
  if (outCount) chips.push(["slut", `Slut (${outCount})`]);
  $("chips").replaceChildren(...chips.map(([key, label]) => el("button", {
    type: "button", className: "chip" + (key === filter ? " on" : ""), textContent: label,
    onclick: () => { filter = key; render(); },
  })));
  $("summary").textContent = `${inPlace.length} varor${outCount ? ` · ${outCount} slut` : ""}`;

  const needle = query.trim().toLocaleLowerCase("sv");
  const shown = inPlace.filter((item) =>
    (filter === "alla" || (filter === "slut" ? item.qty === 0 : zoneOf(item) === filter)) &&
    (!needle || `${item.name} ${item.note} ${zoneOf(item)} ${placeOf(item)}`.toLocaleLowerCase("sv").includes(needle)));

  const groups = [];
  for (const zone of zones) {
    const inZone = shown.filter((item) => zoneOf(item) === zone).sort((a, b) => collator.compare(a.name, b.name));
    if (inZone.length) groups.push(el("section", { className: "group" },
      el("h2", { textContent: zone }), el("div", { className: "rows" }, ...inZone.map(row))));
  }
  if (!inPlace.length) {
    groups.push(el("div", { className: "empty-state" },
      el("p", { textContent: `Inga varor i ${placeFilter.toLocaleLowerCase("sv")} än.` }),
      el("div", { className: "buttons" },
        el("button", { type: "button", textContent: "Skanna streckkod", onclick: openScanner }),
        el("button", { type: "button", className: "secondary", textContent: "Lägg till vara", onclick: () => openEdit(null) }))));
  } else if (!shown.length) groups.push(el("p", { className: "empty-state", textContent: "Inget matchar." }));
  $("list").replaceChildren(...groups);
}

function ingredientRow(ingredient) {
  const { state, label } = resolve(ingredient);
  const link = el("button", { type: "button", className: "secondary small", textContent: "Koppla",
    onclick: () => openLink(ingredient) });
  link.setAttribute("aria-label", `Koppla ${ingredient.name} till en vara i kylen`);
  return el("div", { className: `ingredient ${state}` },
    el("span", { className: "state", textContent: STATE_LABEL[state] }),
    el("span", { className: "ing-name" },
      el("span", { textContent: ingredient.name }),
      el("small", { textContent: [ingredient.amount, label && `→ ${label}`].filter(Boolean).join(" · ") })),
    link);
}

function recipeCard(recipe) {
  const states = recipe.ingredients.map((ingredient) => resolve(ingredient).state);
  const missing = states.filter((state) => state === "saknas" || state === "slut").length;
  const open = expanded.has(recipe.id);
  const picked = selected.has(recipe.id);
  const favorite = recipe.favorite === true;
  const pick = el("button", { type: "button", className: "pick" + (picked ? "" : " secondary"),
    textContent: picked ? "✓ Vald" : "Välj", onclick: () => toggleRecipe(recipe) });
  pick.setAttribute("aria-pressed", String(picked));
  const favoriteButton = el("button", { type: "button", className: "favorite-button secondary small",
    textContent: favorite ? "♥" : "♡", title: favorite ? "Ta bort favorit" : "Spara som favorit",
    onclick: () => toggleFavorite(recipe) });
  favoriteButton.setAttribute("aria-label", favorite ? `Ta bort ${recipe.name} från favoriter` : `Spara ${recipe.name} som favorit`);
  const head = el("div", { className: "recipe-head" }, pick,
    el("button", { type: "button", className: "info", onclick: () => {
      if (open) expanded.delete(recipe.id); else expanded.add(recipe.id);
      render();
    } },
      el("span", { className: "name", textContent: recipe.name }),
      el("span", { className: "sub" + (missing ? "" : " ok"),
        textContent: [missing ? `Saknar ${missing} av ${states.length}` : "Allt finns",
          recipe.servings && `${recipe.servings} portioner`, recipe.prepTime && `Förbered ${recipe.prepTime}`,
          recipe.cookTime && `Tillagning ${recipe.cookTime}`].filter(Boolean).join(" · ") })),
    favoriteButton, el("span", { className: "chev", textContent: open ? "▴" : "▾" }));
  const card = el("article", { className: "recipe" + (picked ? " picked" : "") }, head);
  if (open) {
    if (recipe.image) {
      const image = el("img", { className: "recipe-image", src: recipe.image, alt: `Bild på ${recipe.name}`, loading: "lazy" });
      image.onerror = () => image.remove(); card.append(image);
    }
    const originalServings = Logic.parseServings(recipe.servings);
    const servingsInput = el("input", { className: "servings-input", type: "number", min: "1", max: "100", step: "1",
      value: String(originalServings || ""), inputMode: "numeric", placeholder: "Portioner" });
    servingsInput.setAttribute("aria-label", `Önskat antal portioner för ${recipe.name}`);
    const servingsStatus = el("small", { className: "muted", textContent: originalServings ? `Original: ${originalServings} portioner` : "Ange originalportioner i receptredigeringen för att kunna räkna om." });
    const ingredientContainer = el("div", { className: "ingredients" });
    const renderScaledIngredients = () => {
      const target = Number(servingsInput.value);
      const factor = originalServings && Number.isFinite(target) && target > 0 && target <= 100 ? target / originalServings : 1;
      ingredientContainer.replaceChildren(...recipe.ingredients.map((ingredient) => {
        const scaled = factor === 1 ? ingredient.amount : Logic.scaleAmount(ingredient.amount, factor);
        const display = { ...ingredient, amount: scaled };
        const row = ingredientRow(display);
        const state = resolve(ingredient).state;
        row.classList.add(`inventory-${state}`);
        return row;
      }));
      servingsStatus.textContent = originalServings
        ? (factor === 1 ? `Original: ${originalServings} portioner` : `Visar ${target} portioner · original ${originalServings}`)
        : "Ange originalportioner i receptredigeringen för att kunna räkna om.";
    };
    servingsInput.disabled = !originalServings;
    servingsInput.oninput = renderScaledIngredients;
    const servingPanel = el("div", { className: "servings-panel" }, el("label", {}, "Antal portioner", servingsInput), servingsStatus);
    card.append(servingPanel);
    renderScaledIngredients(); card.append(ingredientContainer);
    const steps = Logic.instructionSteps(recipe.instructions);
    if (steps.length) card.append(el("div", { className: "recipe-instructions" },
      el("strong", { textContent: "Gör så här" }), el("p", { textContent: recipe.instructions })));
    const buttons = [el("button", { type: "button", textContent: "Planera", onclick: () => openPlan(recipe) }),
      el("button", { type: "button", className: "secondary", textContent: "Ändra recept", onclick: () => openRecipe(recipe) })];
    if (steps.length) buttons.unshift(el("button", { type: "button", textContent: "Börja laga", onclick: () => openCookingMode(recipe) }));
    card.append(el("div", { className: "buttons pad" }, ...buttons));
  }
  return card;
}

async function toggleFavorite(recipe) {
  const before = JSON.parse(JSON.stringify(recipe));
  recipe.favorite = recipe.favorite !== true;
  render();
  await persistRecipe(recipe);
  toast(recipe.favorite ? "Sparat som favorit" : "Borttagen från favoriter", () => restoreRecipe(before));
}

function renderRecipes() {
  $("summary").textContent = "";
  const parts = [];
  const all = sortedRecipes();
  parts.push(el("div", { className: "buttons recipe-tools" },
    el("button", { type: "button", textContent: "Importera recept", onclick: openRecipeImport }),
    el("button", { type: "button", className: "secondary", textContent: "Nytt recept", onclick: () => openRecipe(null) })));
  const search = el("input", { type: "search", className: "recipe-search", value: recipeSearch,
    placeholder: "Sök recept eller ingrediens…", "aria-label": "Sök recept eller ingrediens", autocomplete: "off" });
  search.oninput = () => { recipeSearch = search.value; renderRecipes(); const next = document.querySelector(".recipe-search"); if (next) { next.focus(); next.setSelectionRange(recipeSearch.length, recipeSearch.length); } };
  const favoriteFilter = el("button", { type: "button", className: "chip" + (favoriteOnly ? " on" : ""),
    textContent: favoriteOnly ? "♥ Favoriter" : "♡ Favoriter", "aria-pressed": String(favoriteOnly),
    onclick: () => { favoriteOnly = !favoriteOnly; render(); } });
  parts.push(el("div", { className: "recipe-search-row" }, search, favoriteFilter));
  if (!all.length) {
    parts.push(el("div", { className: "empty-state" }, el("p", { textContent: "Inga recept än." }),
      el("div", { className: "buttons" }, el("button", { type: "button", className: "secondary", textContent: "Importera från fil", onclick: () => $("import-file").click() }))));
    $("list").replaceChildren(...parts); return;
  }
  const ranked = all.map((recipe) => ({ recipe, ...Logic.recipeReadiness(recipe, items, links) }));
  const ready = ranked.filter((r) => r.missing === 0);
  const near = ranked.filter((r) => r.missing >= 1 && r.missing <= 2);
  const views = [["alla", `Alla (${all.length})`], ["nu", `Kan lagas nu (${ready.length})`], ["nara", `Saknar 1–2 (${near.length})`]];
  parts.push(el("nav", { className: "chipbar" }, ...views.map(([key, label]) => {
    const chip = el("button", { type: "button", className: "chip" + (key === recipeView ? " on" : ""), textContent: label,
      onclick: () => { recipeView = key; render(); } });
    chip.setAttribute("aria-pressed", String(key === recipeView)); return chip;
  })));
  let shown = ranked;
  if (recipeView === "nu") shown = ready;
  else if (recipeView === "nara") shown = [...near].sort((a, b) => a.missing - b.missing || collator.compare(a.recipe.name, b.recipe.name));
  if (favoriteOnly) shown = shown.filter((entry) => entry.recipe.favorite === true);
  const terms = keyOf(recipeSearch).split(" ").filter(Boolean);
  if (terms.length) shown = shown.filter(({ recipe }) => {
    const haystack = keyOf([recipe.name, ...recipe.ingredients.map((i) => i.name)].join(" "));
    return terms.every((term) => haystack.includes(term));
  });
  if (recipeView === "alla" && !terms.length && !favoriteOnly) parts.push(el("p", { className: "muted hint", textContent:
    "Jämförelsen visar om varan finns i lagret, inte hur mycket. Välj recept för att skapa en inköpslista." }));
  if (selected.size) {
    const { total } = shoppingList();
    parts.push(el("div", { className: "selection" }, el("span", { textContent: `${selected.size} valda · ${total ? `${total} att köpa` : "allt finns hemma"}` }),
      el("div", { className: "buttons" }, el("button", { type: "button", textContent: "Visa inköpslista", onclick: () => { tab = "inkop"; render(); } }),
        el("button", { type: "button", className: "secondary", textContent: "Rensa val", onclick: clearSelection }))));
  }
  if (!shown.length) parts.push(el("p", { className: "empty-state", textContent: terms.length || favoriteOnly
    ? "Inga recept matchar sökningen eller filtreringen." : recipeView === "nu"
      ? "Inget recept kan lagas med det som finns just nu. Titta under Saknar 1–2."
      : "Inga recept saknar bara en eller två ingredienser." }));
  parts.push(el("div", { className: "recipes" }, ...shown.map((entry) => recipeCard(entry.recipe))));
  $("list").replaceChildren(...parts);
}

function openCookingMode(recipe) {
  const steps = Logic.instructionSteps(recipe.instructions);
  if (!steps.length) return toast("Receptet saknar tillagningssteg.");
  activeCook = { recipeId: recipe.id, name: recipe.name, steps, index: 0, done: new Set() };
  renderCookingMode();
  $("cook-dialog").showModal();
}
function renderCookingMode() {
  if (!activeCook) return;
  const { steps, index, done, name } = activeCook;
  const step = steps[index];
  $("cook-title").textContent = name;
  $("cook-progress").textContent = `Steg ${index + 1} av ${steps.length}`;
  $("cook-progress-bar").style.width = `${((done.size) / steps.length) * 100}%`;
  $("cook-step").textContent = step;
  $("cook-step-check").checked = done.has(index);
  $("cook-prev").disabled = index === 0;
  $("cook-next").textContent = index === steps.length - 1 ? "Klart" : "Nästa steg";
}
$("cook-step-check").onchange = () => {
  if (!activeCook) return;
  if ($("cook-step-check").checked) activeCook.done.add(activeCook.index); else activeCook.done.delete(activeCook.index);
  renderCookingMode();
};
$("cook-prev").onclick = () => { if (activeCook && activeCook.index > 0) { activeCook.index--; renderCookingMode(); } };
$("cook-next").onclick = () => {
  if (!activeCook) return;
  if (activeCook.index < activeCook.steps.length - 1) { activeCook.index++; renderCookingMode(); }
  else { $("cook-dialog").close(); toast("Bra jobbat! Tillagningen är klar."); activeCook = null; }
};
$("cook-close").onclick = () => { $("cook-dialog").close(); activeCook = null; };

// ---------- Egna varor på inköpslistan ----------
function shoppingForm() {
  const input = el("input", { type: "text", maxLength: 100, autocomplete: "off", value: shoppingDraft,
    placeholder: "Lägg till vara (valfritt: Vara | mängd)" });
  input.setAttribute("aria-label", "Ny vara på inköpslistan");
  input.oninput = () => { shoppingDraft = input.value; };
  return el("form", { className: "quick-add", onsubmit: async (event) => {
    event.preventDefault();
    const [name, amount] = input.value.split("|");
    shoppingDraft = "";
    input.value = "";
    await addShopping(name, amount || "");
  } }, input, el("button", { type: "submit", textContent: "Lägg till" }));
}

async function putShopping(entry) {
  try {
    entry.id = await dbPut("shopping", entry);
  } catch (error) {
    toast(`Kunde inte spara: ${error.message}`);
    await reloadLocal();
    render();
  }
}

async function addShopping(name, amount = "") {
  const clean = String(name).trim().replace(/\s+/g, " ").slice(0, 100);
  if (!clean) return;
  if (shopping.some((s) => !s.done && keyOf(s.name) === keyOf(clean))) return toast(`${clean} ligger redan på listan.`);
  const entry = { name: clean, amount: String(amount).trim().slice(0, 40), done: false, addedAt: Date.now() };
  shopping.push(entry);
  render();
  await putShopping(entry);
  toast(`Lade ${clean} på inköpslistan.`, () => removeShopping(entry, false));
}

async function toggleShopping(entry) {
  entry.done = !entry.done;
  render();
  await putShopping(entry);
}

async function removeShopping(entry, withUndo = true) {
  shopping = shopping.filter((other) => other.id !== entry.id);
  render();
  try {
    await dbDelete("shopping", entry.id);
  } catch (error) {
    toast(`Kunde inte ta bort: ${error.message}`);
    await reloadLocal();
    render();
    return;
  }
  if (withUndo) toast(`Tog bort ${entry.name}`, () => { const back = { ...entry }; shopping.push(back); render(); return putShopping(back); });
}

function shoppingRow(entry) {
  const rowButton = el("button", { type: "button", className: "shop-row" + (entry.done ? " done" : ""),
    onclick: () => toggleShopping(entry) },
    el("span", { className: "box", textContent: entry.done ? "☑" : "☐" }),
    el("span", { className: "ing-name" }, el("span", { textContent: entry.name }),
      el("small", { textContent: entry.amount })));
  rowButton.setAttribute("aria-pressed", String(entry.done));
  const remove = el("button", { type: "button", className: "secondary", textContent: "✕", onclick: () => removeShopping(entry) });
  remove.setAttribute("aria-label", `Ta bort ${entry.name}`);
  return el("div", { className: "shop-line" }, rowButton, remove);
}

function renderShopping() {
  $("summary").textContent = "";
  const refocus = Boolean(document.activeElement && document.activeElement.closest && document.activeElement.closest(".quick-add"));
  const parts = [shoppingForm()];
  if (shopping.length) {
    const sorted = [...shopping].sort((x, y) => Number(x.done) - Number(y.done) || (x.addedAt || 0) - (y.addedAt || 0));
    parts.push(el("section", { className: "group" }, el("h2", { textContent: "Egna varor" }),
      el("div", { className: "shop" }, ...sorted.map(shoppingRow))));
  }
  let total = 0;
  let have = [];
  if (selected.size) {
    const list = shoppingList();
    total = list.total;
    have = list.have;
    const names = sortedRecipes().filter((r) => selected.has(r.id)).map(recipeLabel).join(", ");
    parts.push(el("p", { className: "muted hint", textContent: `Recept: ${names}` }));
    for (const group of list.groups) {
      parts.push(el("section", { className: "group" }, el("h2", { textContent: group.category }),
        el("div", { className: "shop" }, ...group.rows.map((entry) => {
          const on = checked.has(entry.key);
          const rowButton = el("button", { type: "button", className: "shop-row" + (on ? " done" : ""),
            onclick: () => toggleChecked(entry.key) },
            el("span", { className: "box", textContent: on ? "☑" : "☐" }),
            el("span", { className: "ing-name" },
              el("span", { textContent: entry.name }),
              el("small", { textContent: entry.recipes.join(", ") + (entry.state === "slut" ? " · slut i kylen" : "") })),
            el("span", { className: "amount", textContent: entry.amount }));
          rowButton.setAttribute("aria-pressed", String(on));
          return rowButton;
        }))));
    }
    if (!total) parts.push(el("p", { className: "empty-state", textContent: "Allt som behövs till recepten finns i kylen." }));
  }
  if (!selected.size && !shopping.length) {
    parts.push(el("div", { className: "empty-state" },
      el("p", { textContent: "Skriv en vara ovan, eller välj recept så samlas det som saknas här." }),
      el("div", { className: "buttons" },
        el("button", { type: "button", className: "secondary", textContent: "Till recepten", onclick: () => { tab = "recept"; render(); } }))));
  }
  if (total || shopping.length) {
    parts.push(el("div", { className: "buttons pad" },
      el("button", { type: "button", textContent: "Dela / kopiera listan", onclick: shareList }),
      el("button", { type: "button", className: "secondary", textContent: "Lägg avbockade i kylen", onclick: stockChecked })));
  }
  if (have.length) {
    parts.push(el("details", { className: "have" }, el("summary", { textContent: `Redan hemma (${have.length})` }),
      el("p", { className: "muted", textContent: have.join(", ") })));
  }
  $("list").replaceChildren(...parts);
  if (refocus) {
    const field = document.querySelector(".quick-add input");
    if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
  }
}

// ---------- Veckoplanering ----------
const dayFormat = new Intl.DateTimeFormat("sv-SE", { weekday: "long", day: "numeric", month: "short" });
const shortDay = new Intl.DateTimeFormat("sv-SE", { day: "numeric", month: "short" });

function mealRecipe(meal) {
  return meal.recipeId === undefined ? null : recipes.find((r) => String(r.id) === String(meal.recipeId)) || null;
}

async function putMeal(meal) {
  try {
    meal.id = await dbPut("meals", meal);
  } catch (error) {
    toast(`Kunde inte spara: ${error.message}`);
    await reloadLocal();
    render();
  }
}

async function removeMeal(meal) {
  meals = meals.filter((other) => other.id !== meal.id);
  render();
  try {
    await dbDelete("meals", meal.id);
  } catch (error) {
    toast(`Kunde inte ta bort: ${error.message}`);
    await reloadLocal();
    render();
    return;
  }
  toast(`Tog bort ${meal.name}`, () => { const back = { ...meal }; meals.push(back); render(); return putMeal(back); });
}

function shiftWeek(days) {
  weekAnchor = Logic.addDays(weekAnchor, days);
  render();
}

// Lägger veckans kommande recept bland de valda recepten, så att inköpslistan samlar det som saknas.
function addWeekToShopping(days) {
  const todayIso = Logic.isoDate(new Date());
  const ids = new Set(meals.filter((m) => days.includes(m.date) && m.date >= todayIso && mealRecipe(m)).map((m) => mealRecipe(m).id));
  if (!ids.size) return toast("Inga kommande recept planerade den här veckan.");
  ids.forEach((id) => selected.add(id));
  saveSelected();
  pruneChecked();
  tab = "inkop";
  render();
  window.scrollTo(0, 0);
  toast(`Lade ${ids.size} recept på inköpslistan.`);
}

function dayCard(iso, todayIso) {
  const date = Logic.parseIso(iso);
  const dayMeals = meals.filter((m) => m.date === iso).sort((x, y) => (x.addedAt || 0) - (y.addedAt || 0));
  const rows = dayMeals.map((meal) => {
    const recipe = mealRecipe(meal);
    const ready = recipe ? Logic.recipeReadiness(recipe, items, links) : null;
    const remove = el("button", { type: "button", className: "secondary", textContent: "✕", onclick: () => removeMeal(meal) });
    remove.setAttribute("aria-label", `Ta bort ${meal.name} från ${iso}`);
    return el("div", { className: "meal" },
      el("span", { className: "ing-name" },
        el("span", { textContent: recipe ? recipe.name : meal.name }),
        ready ? el("small", { className: ready.missing ? "" : "ok", textContent: ready.missing ? `Saknar ${ready.missing} av ${ready.total}` : "Allt finns" }) : ""),
      remove);
  });
  const add = el("button", { type: "button", className: "secondary small", textContent: "+ Lägg till", onclick: () => openPlan(null, iso) });
  return el("section", { className: "day" + (iso === todayIso ? " today" : "") },
    el("h3", { textContent: dayFormat.format(date) }), ...rows, add);
}

function renderWeek() {
  $("summary").textContent = "";
  const days = Logic.weekDays(weekAnchor);
  const first = Logic.parseIso(days[0]);
  const last = Logic.parseIso(days[6]);
  const todayIso = Logic.isoDate(new Date());
  const prev = el("button", { type: "button", className: "secondary", textContent: "‹", onclick: () => shiftWeek(-7) });
  prev.setAttribute("aria-label", "Förra veckan");
  const next = el("button", { type: "button", className: "secondary", textContent: "›", onclick: () => shiftWeek(7) });
  next.setAttribute("aria-label", "Nästa vecka");
  const nav = el("div", { className: "week-nav" }, prev,
    el("strong", { textContent: `Vecka ${Logic.isoWeek(first)} · ${shortDay.format(first)}–${shortDay.format(last)}` }), next,
    el("button", { type: "button", className: "secondary small", textContent: "Idag", onclick: () => { weekAnchor = new Date(); render(); } }));
  $("list").replaceChildren(nav,
    el("div", { className: "week" }, ...days.map((iso) => dayCard(iso, todayIso))),
    el("div", { className: "buttons pad" },
      el("button", { type: "button", textContent: "Lägg veckans recept på inköpslistan", onclick: () => addWeekToShopping(days) })));
}

// ---------- Planera måltid ----------
function openPlan(recipe, dateIso) {
  const date = dateIso || Logic.isoDate(Logic.parseIso(Logic.weekDays(weekAnchor).includes(Logic.isoDate(new Date())) ? Logic.isoDate(new Date()) : Logic.weekDays(weekAnchor)[0]));
  $("p-date").value = date;
  $("p-text").value = "";
  $("plan-error").hidden = true;
  $("p-recipe").replaceChildren(el("option", { value: "", textContent: "– Välj recept –" }),
    ...sortedRecipes().map((r) => el("option", { value: String(r.id),
      textContent: `${Logic.recipeReadiness(r, items, links).missing === 0 ? "✅ " : ""}${r.name}` })));
  $("p-recipe").value = recipe ? String(recipe.id) : "";
  $("plan-dialog").showModal();
}

$("plan-form").onsubmit = async (event) => {
  event.preventDefault();
  const date = $("p-date").value;
  const recipe = recipes.find((r) => String(r.id) === $("p-recipe").value);
  const free = $("p-text").value.trim().replace(/\s+/g, " ").slice(0, 100);
  const fail = (message) => { $("plan-error").textContent = message; $("plan-error").hidden = false; };
  if (!date) return fail("Välj en dag.");
  if (!recipe && !free) return fail("Välj ett recept eller skriv en egen måltid.");
  const meal = { date, name: recipe ? recipe.name : free, addedAt: Date.now() };
  if (recipe) meal.recipeId = recipe.id;
  $("plan-dialog").close();
  meals.push(meal);
  weekAnchor = Logic.parseIso(date);
  render();
  await putMeal(meal);
  toast(`Planerade ${meal.name} ${dayFormat.format(Logic.parseIso(date))}.`, () => removeMeal(meal));
};
$("plan-cancel").onclick = () => $("plan-dialog").close();

function render() {
  document.querySelectorAll(".tab").forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle("on", active);
    if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
  });
  $("search").hidden = tab !== "kylen";
  $("chips").hidden = tab !== "kylen";
  $("place-chips").hidden = tab !== "kylen";
  $("scan-btn").hidden = tab !== "kylen";
  $("page-title").textContent = { kylen: "Kylen", recept: "Recept", vecka: "Veckomeny", inkop: "Inköpslista" }[tab];
  $("add-btn").hidden = tab === "inkop" || tab === "recept";
  $("add-btn").textContent = { recept: "+ Nytt recept", vecka: "+ Planera måltid" }[tab] || "+ Ny vara";
  if (tab === "kylen") renderFridge();
  else if (tab === "recept") renderRecipes();
  else if (tab === "vecka") renderWeek();
  else renderShopping();
  const { groups } = shoppingList();
  const open = groups.reduce((sum, g) => sum + g.rows.filter((r) => !checked.has(r.key)).length, 0)
    + shopping.filter((s) => !s.done).length;
  $("shop-count").textContent = open ? `(${open})` : "";
  fillDatalists();
}

document.querySelectorAll(".tab").forEach((button) => {
  button.onclick = () => { tab = button.dataset.tab; render(); window.scrollTo(0, 0); };
});
$("search").oninput = (event) => { query = event.target.value; render(); };
$("scan-btn").onclick = openScanner;

// ---------- Val av recept och inköpslista ----------
function pruneChecked() {
  const keys = new Set(shoppingList().groups.flatMap((g) => g.rows.map((r) => r.key)));
  checked = new Set([...checked].filter((key) => keys.has(key)));
  saveChecked();
}

function toggleRecipe(recipe) {
  if (selected.has(recipe.id)) selected.delete(recipe.id); else selected.add(recipe.id);
  saveSelected();
  pruneChecked();
  render();
}

function clearSelection() {
  selected = new Set();
  checked = new Set();
  saveSelected();
  saveChecked();
  render();
}

function toggleChecked(key) {
  if (checked.has(key)) checked.delete(key); else checked.add(key);
  saveChecked();
  render();
}

// Efter inköp: lägg de avbockade varorna i kylen. Då räknas de som hemma och försvinner från listan.
async function stockChecked() {
  const rows = shoppingList().groups.flatMap((g) => g.rows).filter((r) => checked.has(r.key));
  const bought = shopping.filter((s) => s.done);
  if (!rows.length && !bought.length) return toast("Bocka av det du har köpt först.");
  const created = [];
  const changed = [];
  const removedOwn = [];
  for (const entry of rows) {
    const amount = parseAmount(entry.amount);
    const countLike = Boolean(amount) && !amount.approx && COUNT_UNITS.includes(amount.unit.toLowerCase());
    const n = countLike ? amount.n : 1;
    const names = new Set(matchedNames({ name: entry.name }));
    const existing = items.find((item) => names.has(keyOf(item.name)));
    if (existing) {
      changed.push({ ...existing });
      existing.qty = Math.round((existing.qty + n) * 100) / 100;
      await persist(existing);
    } else {
      const item = { name: entry.name, qty: n, unit: countLike ? amount.unit.toLowerCase() : "förp",
        place: ZONE_FOR_CATEGORY[rows.find((r) => r.key === entry.key).category] === "Frys" ? "Frys"
          : ZONE_FOR_CATEGORY[rows.find((r) => r.key === entry.key).category] === "Skafferi" ? "Skafferi" : "Kyl",
        zone: "Övrigt", note: countLike ? "" : entry.amount };
      items.push(item);
      await persist(item);
      created.push(item);
    }
  }
  // Egna varor: ökar en vara med samma namn, annars skapas en ny (1 st, plats Övrigt).
  for (const entry of bought) {
    const existing = items.find((item) => keyOf(item.name) === keyOf(entry.name));
    if (existing) {
      changed.push({ ...existing });
      existing.qty = Math.round((existing.qty + 1) * 100) / 100;
      await persist(existing);
    } else {
      const item = { name: entry.name, qty: 1, unit: "st", place: "Kyl", zone: "Övrigt", note: entry.amount };
      items.push(item);
      await persist(item);
      created.push(item);
    }
    removedOwn.push({ ...entry });
    await removeShopping(entry, false);
  }
  rows.forEach((entry) => checked.delete(entry.key));
  saveChecked();
  render();
  toast(`Lade ${rows.length + bought.length} varor i kylen.`, async () => {
    for (const item of created) await removeItem(item, false);
    for (const before of changed) await restore(before);
    for (const entry of removedOwn) { shopping.push(entry); await putShopping(entry); }
    render();
  });
}

async function shareList() {
  const lines = ["Inköpslista"];
  const own = shopping.filter((s) => !s.done);
  if (own.length) lines.push("", "Egna varor", ...own.map((s) => `- ${s.name}${s.amount ? ` ${s.amount}` : ""}`));
  for (const group of shoppingList().groups) {
    const rows = group.rows.filter((r) => !checked.has(r.key));
    if (!rows.length) continue;
    lines.push("", group.category, ...rows.map((r) => `- ${r.name}${r.amount ? ` ${r.amount}` : ""}`));
  }
  if (lines.length === 1) return toast("Inget att dela.");
  const text = lines.join("\n");
  try {
    if (navigator.share) { await navigator.share({ title: "Inköpslista", text }); return; }
  } catch (error) {
    if (error && error.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast("Listan kopierades.");
  } catch {
    toast("Kunde inte kopiera listan.");
  }
}

// ---------- Koppla ingrediens till vara ----------
function openLink(ingredient) {
  linkTarget = ingredient;
  const link = links[keyOf(ingredient.name)];
  linkChoice = new Set(link && link.always ? [] : matchedNames(ingredient));
  $("link-title").textContent = ingredient.name;
  $("link-always").checked = Boolean(link && link.always);
  $("link-search").value = "";
  renderLinkOptions();
  $("link-dialog").showModal();
}

function renderLinkOptions() {
  const needle = $("link-search").value.trim().toLocaleLowerCase("sv");
  const names = new Map();
  items.forEach((item) => { if (!names.has(keyOf(item.name))) names.set(keyOf(item.name), item.name); });
  const options = [...names.entries()]
    .filter(([key, name]) => !needle || key.includes(needle) || linkChoice.has(key))
    .sort((a, b) => collator.compare(a[1], b[1]))
    .map(([key, name]) => {
      const box = el("input", { type: "checkbox", checked: linkChoice.has(key) });
      box.onchange = () => { if (box.checked) linkChoice.add(key); else linkChoice.delete(key); };
      return el("label", { className: "check option" }, box, name);
    });
  $("link-options").replaceChildren(...(options.length ? options : [el("p", { className: "muted", textContent: "Inga varor hittades." })]));
}

$("link-search").oninput = renderLinkOptions;
$("link-cancel").onclick = () => $("link-dialog").close();
$("link-auto").onclick = async () => {
  delete links[keyOf(linkTarget.name)];
  $("link-dialog").close();
  await saveLinks();
  pruneChecked();
  render();
};
$("link-save").onclick = async () => {
  links[keyOf(linkTarget.name)] = $("link-always").checked ? { always: true } : { names: [...linkChoice] };
  $("link-dialog").close();
  await saveLinks();
  pruneChecked();
  render();
};

// ---------- Redigera / ny vara ----------
function openEdit(item) {
  editing = item;
  $("edit-title").textContent = item ? "Ändra vara" : "Ny vara";
  $("f-name").value = item ? item.name : "";
  $("f-qty").value = item ? String(item.qty).replace(".", ",") : "1";
  $("f-unit").value = item ? item.unit : "st";
  $("f-place").value = item ? placeOf(item) : placeFilter;
  $("f-zone").value = item ? zoneOf(item) : (zoneOrder(placeFilter).includes(filter) ? filter : "");
  $("f-note").value = item ? item.note : "";
  $("f-barcode").value = item && item.barcode ? item.barcode : "";
  $("edit-delete").hidden = !item;
  $("edit-error").hidden = true;
  $("edit-dialog").showModal();
  if (!item) $("f-name").focus();
}

$("f-place").addEventListener("change", () => {
  // En hyllplats från en annan förvaring ska inte följa med av misstag.
  $("f-zone").value = "Övrigt";
});

function formError(text) {
  $("edit-error").textContent = text;
  $("edit-error").hidden = false;
}

$("edit-form").onsubmit = async (event) => {
  event.preventDefault();
  const name = $("f-name").value.trim().replace(/\s+/g, " ");
  const qtyText = $("f-qty").value.trim().replace(",", ".");
  const qty = Number(qtyText);
  if (!name) return formError("Varan måste ha ett namn.");
  if (!qtyText || !/^\d+(\.\d+)?$/.test(qtyText) || qty > MAX_QTY) {
    return formError(`Antalet måste vara ett tal mellan 0 och ${MAX_QTY}.`);
  }
  const data = {
    name, qty: Math.round(qty * 100) / 100,
    unit: $("f-unit").value.trim().slice(0, 20) || "st",
    place: $("f-place").value,
    zone: $("f-zone").value.trim().replace(/\s+/g, " ").slice(0, 50) || "Övrigt",
    note: $("f-note").value.trim().slice(0, 200),
    barcode: $("f-barcode").value.trim().slice(0, 32),
  };
  $("edit-dialog").close();
  if (editing) {
    const before = { ...editing };
    Object.assign(editing, data);
    render();
    await persist(editing);
    toast(`Sparade ${name}`, () => restore(before));
  } else {
    const item = { ...data };
    items.push(item);
    await persist(item);
    render();
    toast(`Lade till ${name}`, () => removeItem(item, false));
  }
};

$("edit-cancel").onclick = () => $("edit-dialog").close();
$("edit-delete").onclick = async () => {
  $("edit-dialog").close();
  if (editing) await removeItem(editing);
};
$("add-btn").onclick = () => {
  if (tab === "recept") openRecipe(null);
  else if (tab === "vecka") openPlan(null);
  else openEdit(null);
};

// ---------- Redigera / nytt recept ----------
function parseIngredientLines(text) {
  const parsed = [];
  const bad = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    // Tabb, | eller ; som skiljetecken, så att rader kan klistras in direkt från Excel.
    const parts = line.split(/\t|\||;/).map((part) => part.trim());
    if (!parts[0]) { bad.push(index + 1); return; }
    parsed.push({ name: parts[0].slice(0, 100), amount: (parts[1] || "").slice(0, 40), category: (parts[2] || "").slice(0, 40) });
  });
  return { parsed, bad };
}

function openRecipe(recipe) {
  editingRecipe = recipe;
  $("recipe-title").textContent = recipe ? "Ändra recept" : "Nytt recept";
  $("r-name").value = recipe ? recipe.name : "";
  $("r-ingredients").value = recipe
    ? recipe.ingredients.map((i) => [i.name, i.amount, i.category].join(" | ")).join("\n") : "";
  $("r-instructions").value = recipe ? (recipe.instructions || "") : "";
  $("r-servings").value = recipe ? (recipe.servings || "") : "";
  $("r-prep-time").value = recipe ? (recipe.prepTime || "") : "";
  $("r-cook-time").value = recipe ? (recipe.cookTime || "") : "";
  $("r-image").value = recipe ? (recipe.image || "") : "";
  $("r-source-url").value = recipe ? (recipe.sourceUrl || "") : "";
  $("recipe-delete").hidden = !recipe;
  $("recipe-error").hidden = true;
  $("recipe-dialog").showModal();
  if (!recipe) $("r-name").focus();
}

function recipeError(text) {
  $("recipe-error").textContent = text;
  $("recipe-error").hidden = false;
}

async function persistRecipe(recipe) {
  try {
    recipe.id = await dbPut("recipes", recipe);
  } catch (error) {
    toast(`Kunde inte spara: ${error.message}`);
    await reloadLocal();
    render();
  }
}

async function restoreRecipe(before) {
  const index = recipes.findIndex((r) => r.id === before.id);
  if (index >= 0) recipes[index] = before; else recipes.push(before);
  pruneChecked();
  render();
  await persistRecipe(before);
}

function openRecipeImport() {
  $("recipe-import-url").value = "";
  $("recipe-import-text").value = "";
  $("recipe-import-error").hidden = true;
  $("recipe-import-dialog").showModal();
}

function showRecipeImportError(message) {
  $("recipe-import-error").textContent = message;
  $("recipe-import-error").hidden = false;
}

function reviewImportedRecipe(recipe) {
  if (!recipe || !recipe.ingredients || !recipe.ingredients.length) return showRecipeImportError("Importen innehöll inga ingredienser.");
  $("recipe-import-dialog").close();
  openRecipe(null);
  $("r-name").value = recipe.name || "Importerat recept";
  $("r-ingredients").value = recipe.ingredients.map((ingredient) =>
    [ingredient.name, ingredient.amount || "", ingredient.category || ""].join(" | ")).join("\n");
  $("r-instructions").value = recipe.instructions || "";
  $("r-servings").value = recipe.servings || "";
  $("r-prep-time").value = recipe.prepTime || "";
  $("r-cook-time").value = recipe.cookTime || "";
  $("r-image").value = recipe.image || "";
  $("r-source-url").value = recipe.sourceUrl || "";
  if (recipe.sourceUrl) toast("Receptet hämtades. Kontrollera uppgifterna innan du sparar.");
}

$("recipe-import-fetch").onclick = async () => {
  const button = $("recipe-import-fetch");
  button.disabled = true;
  $("recipe-import-error").hidden = true;
  try { reviewImportedRecipe(await RecipeImport.importUrl($("recipe-import-url").value)); }
  catch (error) { showRecipeImportError(error.message || "Kunde inte importera receptet."); }
  finally { button.disabled = false; }
};
$("recipe-import-parse").onclick = () => {
  try { $("recipe-import-error").hidden = true; reviewImportedRecipe(RecipeImport.parseText($("recipe-import-text").value)); }
  catch (error) { showRecipeImportError(error.message || "Kunde inte tolka recepttexten."); }
};
$("recipe-import-cancel").onclick = () => $("recipe-import-dialog").close();

$("recipe-form").onsubmit = async (event) => {
  event.preventDefault();
  const name = $("r-name").value.trim().replace(/\s+/g, " ");
  const { parsed, bad } = parseIngredientLines($("r-ingredients").value);
  if (!name) return recipeError("Receptet måste ha ett namn.");
  if (bad.length) return recipeError(`Rad ${bad.join(", ")} saknar ingrediens.`);
  if (!parsed.length) return recipeError("Lägg till minst en ingrediens.");
  $("recipe-dialog").close();
  if (editingRecipe) {
    const before = JSON.parse(JSON.stringify(editingRecipe));
    editingRecipe.name = name.slice(0, 120);
    editingRecipe.ingredients = parsed;
    editingRecipe.instructions = $("r-instructions").value.trim();
    editingRecipe.servings = $("r-servings").value.trim().slice(0, 20);
    editingRecipe.prepTime = $("r-prep-time").value.trim().slice(0, 40);
    editingRecipe.cookTime = $("r-cook-time").value.trim().slice(0, 40);
    editingRecipe.image = RecipeImport.imageUrl($("r-image").value);
    editingRecipe.sourceUrl = RecipeImport.imageUrl($("r-source-url").value);
    pruneChecked();
    render();
    await persistRecipe(editingRecipe);
    toast(`Sparade ${name}`, () => restoreRecipe(before));
  } else {
    const image = RecipeImport.imageUrl ? RecipeImport.imageUrl($("r-image").value) : $("r-image").value.trim();
    const recipe = { name: name.slice(0, 120), ingredients: parsed, instructions: $("r-instructions").value.trim(),
      servings: $("r-servings").value.trim().slice(0, 20), prepTime: $("r-prep-time").value.trim().slice(0, 40),
      cookTime: $("r-cook-time").value.trim().slice(0, 40), image, sourceUrl: RecipeImport.imageUrl($("r-source-url").value) };
    recipes.push(recipe);
    await persistRecipe(recipe);
    render();
    toast(`Lade till ${name}`);
  }
};

$("recipe-cancel").onclick = () => $("recipe-dialog").close();
$("recipe-delete").onclick = async () => {
  $("recipe-dialog").close();
  if (!editingRecipe) return;
  const gone = JSON.parse(JSON.stringify(editingRecipe));
  recipes = recipes.filter((r) => r.id !== gone.id);
  selected.delete(gone.id);
  expanded.delete(gone.id);
  saveSelected();
  pruneChecked();
  render();
  try { await dbDelete("recipes", gone.id); } catch (error) { toast(`Kunde inte ta bort: ${error.message}`); return; }
  toast(`Tog bort ${gone.name}`, () => restoreRecipe(gone));
};

// ---------- Säkerhetskopia, export och import ----------
function download(filename, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el("a", { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function exportBackup() {
  try {
    const payload = {
      app: "smart-fridge-tablet",
      version: 3,
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      data: {
        items: items.map((item) => ({ ...item, place: item.place || placeOf(item), zone: zoneOf(item) })),
        recipes: recipes.map((recipe) => ({ ...recipe, ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients : [] })),
        links: cleanLinks(links),
        selected: [...selected],
        checked: [...checked],
        meals: meals.map((meal) => ({ ...meal })),
        shopping: shopping.map((entry) => ({ ...entry })),
        settings: { wake: Boolean(wantWake) },
      },
    };
    download(`kyl-backup-${today()}.json`, "application/json", JSON.stringify(payload, null, 2));
    await metaSet("lastBackup", Date.now());
    checkBackup();
    toast("Komplett JSON-säkerhetskopia skapad.");
  } catch (error) {
    toast(`Kunde inte skapa säkerhetskopian: ${error.message}`);
  }
}

function exportCsv() {
  // Semikolon och decimalkomma så att svensk Excel öppnar filen rätt.
  const cell = (value) => {
    let text = String(value);
    if (/^[=+\-@]/.test(text)) text = `'${text}`; // skydd mot formler i Excel
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [["Förvaring", "Hyllplats", "Vara", "Antal", "Enhet", "Anteckning", "Streckkod"].map(cell).join(";")];
  for (const place of ["Kyl", "Frys", "Skafferi"]) {
    items.filter((item) => placeOf(item) === place).sort((a, b) => collator.compare(a.name, b.name)).forEach((item) =>
      lines.push([place, zoneOf(item), item.name, fmt(item.qty), item.unit, item.note, item.barcode || ""].map(cell).join(";")));
  }
  download(`kyl-${today()}.csv`, "text/csv;charset=utf-8", "﻿" + lines.join("\r\n"));
}

const text = (value, max, fallback = "") =>
  typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, max) : fallback;

function cleanImported(list) {
  const clean = [];
  let skipped = 0;
  for (const raw of list) {
    const name = raw && typeof raw.name === "string" ? text(raw.name, 100) : "";
    const qty = raw ? raw.qty : undefined;
    if (!name || typeof qty !== "number" || !Number.isFinite(qty) || qty < 0 || qty > MAX_QTY) {
      skipped++;
      continue;
    }
    const legacyZone = text(raw.zone, 50, "Övrigt");
    const inferredPlace = raw.place === "Kyl" || raw.place === "Frys" || raw.place === "Skafferi"
      ? raw.place : (legacyZone === "Frys" || legacyZone === "Skafferi" ? legacyZone : "Kyl");
    clean.push({ name, qty: Math.round(qty * 100) / 100, unit: text(raw.unit, 20, "st"),
      place: inferredPlace, zone: legacyZone === "Frys" || legacyZone === "Skafferi" ? "Övrigt" : legacyZone,
      note: text(raw.note, 200), barcode: text(raw.barcode, 32),
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now() });
  }
  return { clean, skipped };
}

function cleanRecipes(list) {
  const clean = [];
  for (const raw of list) {
    const name = raw ? text(raw.name, 120) : "";
    const ingredients = raw && Array.isArray(raw.ingredients) ? raw.ingredients
      .filter((i) => i && text(i.name, 100))
      .map((i) => ({ name: text(i.name, 100), amount: text(i.amount, 40), category: text(i.category, 40) })) : [];
    if (name && ingredients.length) clean.push({ ...(raw.id !== undefined ? { id: raw.id } : {}), name, ingredients,
      instructions: text(raw.instructions, 12000), servings: text(raw.servings, 20), prepTime: text(raw.prepTime, 40),
      cookTime: text(raw.cookTime, 40), image: RecipeImport.imageUrl(raw.image),
      sourceUrl: RecipeImport.imageUrl(raw.sourceUrl), favorite: raw.favorite === true });
  }
  return clean;
}

function cleanBackupRecords(list, kind) {
  if (!Array.isArray(list)) throw new Error(`Backup saknar en giltig lista för ${kind}.`);
  if (kind === "items") {
    const result = cleanImported(list);
    if (result.skipped) throw new Error(`${result.skipped} varor innehåller ogiltiga uppgifter. Ingen data har ändrats.`);
    return result.clean.map((item, index) => ({ ...item, ...(list[index].id !== undefined ? { id: list[index].id } : {}) }));
  }
  if (kind === "recipes") {
    const result = cleanRecipes(list);
    if (result.length !== list.length) throw new Error("En eller flera receptposter är ogiltiga. Ingen data har ändrats.");
    return result;
  }
  return list.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Ogiltig post i ${kind}.`);
    if (kind === "meals" && (!/^\d{4}-\d{2}-\d{2}$/.test(raw.date || "") || !text(raw.name, 120)))
      throw new Error("En planerad måltid saknar giltigt datum eller namn.");
    if (kind === "shopping" && !text(raw.name, 100)) throw new Error("En inköpsvara saknar namn.");
    return { ...raw };
  });
}

function validateCompleteBackup(parsed) {
  if (!parsed || typeof parsed !== "object") throw new Error("Filen känns inte igen som en Smart Fridge-backup.");
  // Äldre v1/v2-format innehåller bara varor, recept och kopplingar.
  if (Array.isArray(parsed) || (parsed.version !== 3 && parsed.schemaVersion !== 3)) {
    if (!Array.isArray(parsed) && parsed.app && parsed.app !== "smart-fridge-tablet") throw new Error("Filen kommer från en annan app.");
    const legacyItems = Array.isArray(parsed) ? parsed : parsed.items;
    if (!Array.isArray(legacyItems)) throw new Error("Äldre backup saknar varulistan.");
    return { legacy: true, items: cleanImported(legacyItems).clean,
      recipes: Array.isArray(parsed.recipes) ? cleanRecipes(parsed.recipes) : null,
      links: parsed.links ? cleanLinks(parsed.links) : null };
  }
  if (parsed.app !== "smart-fridge-tablet") throw new Error("Backupfilen har fel app-identifierare.");
  const source = parsed.data;
  if (!source || typeof source !== "object") throw new Error("Backupfilen saknar data-sektionen.");
  if (!source.settings || typeof source.settings !== "object" || typeof source.settings.wake !== "boolean")
    throw new Error("Backupfilen saknar giltiga inställningar.");
  const result = {
    items: cleanBackupRecords(source.items, "items"),
    recipes: cleanBackupRecords(source.recipes, "recipes"),
    meals: cleanBackupRecords(source.meals, "meals"),
    shopping: cleanBackupRecords(source.shopping, "shopping"),
    links: cleanLinks(source.links),
    selected: Array.isArray(source.selected) ? source.selected.filter((id) => typeof id === "string" || typeof id === "number") : [],
    checked: Array.isArray(source.checked) ? source.checked.filter((id) => typeof id === "string" || typeof id === "number") : [],
    settings: { wake: source.settings.wake },
  };
  return { legacy: false, ...result };
}

async function importFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return toast("Filen kunde inte läsas. Välj en JSON-fil.");
  }
  let backup;
  try { backup = validateCompleteBackup(parsed); }
  catch (error) { return toast(`Backupen kunde inte valideras: ${error.message}`); }

  if (backup.legacy) {
    const doItems = backup.items.length > 0;
    const doRecipes = Array.isArray(backup.recipes) && backup.recipes.length > 0;
    if (!doItems && !doRecipes && !backup.links) return toast("Inga giltiga varor eller recept hittades i filen.");
    const summary = [`${backup.items.length} varor`, ...(doRecipes ? [`${backup.recipes.length} recept`] : []), ...(backup.links ? ["receptkopplingar"] : [])];
    if (!confirm(`Äldre backup hittades. Importera ${summary.join(", ")}? Befintliga motsvarande uppgifter ersätts.`)) return;
    try {
      if (doItems) { await dbReplace("items", backup.items); await reloadLocal(); }
      if (doRecipes) { await dbReplace("recipes", backup.recipes); await reloadLocal(); selected = new Set(); checked = new Set(); await Promise.all([saveSelected(), saveChecked()]); }
      if (backup.links) { links = backup.links; await saveLinks(); }
    } catch (error) { return toast(`Importen misslyckades: ${error.message}`); }
    toast("Äldre backup importerad. Veckomeny och egna inköpsvaror kan inte återställas från detta äldre format.");
  } else {
    const counts = ["items", "recipes", "meals", "shopping"].map((key) => `${backup[key].length} ${({ items: "varor", recipes: "recept", meals: "planerade måltider", shopping: "egna inköpsvaror" })[key]}`);
    if (!confirm(`Återställa komplett backup?\n\n${counts.join("\n")}\nReceptkopplingar: ${Object.keys(backup.links).length}\nValda recept: ${backup.selected.length}\nAvbockningar: ${backup.checked.length}\n\nAlla motsvarande befintliga uppgifter ersätts.`)) return;
    try {
      if (cloud) {
        await cloud.restoreBackup(backup);
        await metaSet("wake", backup.settings.wake);
      } else await replaceAllLocalBackup(backup);
      wantWake = backup.settings.wake;
      if (wantWake) await setWake(true); else await setWake(false);
      items = backup.items; recipes = backup.recipes; meals = backup.meals; shopping = backup.shopping;
      links = backup.links; selected = new Set(backup.selected); checked = new Set(backup.checked);
      expanded = new Set();
    } catch (error) { return toast(`Återställningen misslyckades: ${error.message}. Kontrollera datan innan du försöker igen.`); }
    toast("Komplett backup återställd.");
  }
  filter = "alla";
  placeFilter = "Kyl";
  render();
  checkBackup();
}

async function checkBackup() {
  let last = 0;
  try { last = (await metaGet("lastBackup")) || 0; } catch { /* visa bannern ändå */ }
  $("backup-banner").hidden = cloud !== null || !((items.length || recipes.length) && Date.now() - last > BACKUP_DAYS * 864e5);
}

$("banner-export").onclick = exportBackup;

// ---------- Meny ----------
async function setWake(on) {
  try {
    if (on && "wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* stöds inte eller nekades */ }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && wantWake) setWake(true);
});

$("menu-btn").onclick = async () => {
  $("m-wake").checked = wantWake;
  let info = "";
  $("account-info").hidden = !cloud;
  $("m-logout").hidden = !cloud;
  if (cloud) $("account-info").textContent = cloudUser ? `Inloggad som ${cloudUser.email}` : "";
  try {
    if (cloud) {
      info = "Synkas via molnet och fungerar offline. Ändringar skickas när du är online igen.";
    } else if (navigator.storage && navigator.storage.persisted) {
      info = (await navigator.storage.persisted())
        ? "Lagringen är skyddad mot automatisk rensning."
        : "Lagringen kan rensas av webbläsaren vid brist på utrymme. Ta säkerhetskopior.";
    }
  } catch { /* hoppa över */ }
  $("storage-info").textContent = info;
  $("menu-dialog").showModal();
};
$("menu-close").onclick = () => $("menu-dialog").close();
$("m-export").onclick = exportBackup;
$("m-csv").onclick = exportCsv;
$("m-import").onclick = () => { $("menu-dialog").close(); $("import-file").click(); };
$("m-wake").onchange = async (event) => {
  wantWake = event.target.checked;
  await setWake(wantWake);
  await saveMeta("wake", wantWake);
};
$("import-file").onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) await importFile(file);
};

// ---------- Molnsynk (inloggning, live-uppdatering, status) ----------
function updateSync() {
  let text = "";
  if (cloud && cloudUser) {
    if (!navigator.onLine) text = "☁ offline" + (cloudStatus.pending ? ", väntar på att skicka" : "");
    else if (cloudStatus.pending && cloudStatus.fromCache) text = "☁ väntar på anslutning, ändringarna är sparade";
    else if (cloudStatus.pending) text = "☁ skickar…";
    else if (cloudStatus.serverError) text = `☁ molnfel (${cloudStatus.serverError.code})`;
    else if (cloudStatus.fromCache) text = "☁ väntar på molnet";
    else text = "☁ synkad";
  }
  $("sync").textContent = text ? ` · ${text}` : "";
}
window.addEventListener("online", () => {
  updateSync();
  if (cloud && cloudUser) cloud.checkServer();
});
window.addEventListener("offline", updateSync);

function applyRemote(data) {
  items = data.items;
  recipes = data.recipes;
  meals = data.meals;
  shopping = data.shopping;
  links = cleanLinks(data.links);
  const ids = new Set(recipes.map((recipe) => recipe.id));
  selected = new Set(data.selected.filter((id) => ids.has(id)));
  checked = new Set(data.checked);
  render();
}

function clearData() {
  items = []; recipes = []; meals = []; shopping = []; links = {}; selected = new Set(); checked = new Set(); expanded = new Set();
}

// Första gången på en enhet: erbjud att flytta det som bara låg lokalt upp till molnet.
async function offerMigration() {
  try {
    if (await metaGet("migrated")) return;
    const localItems = await getAll("items");
    const localRecipes = await getAll("recipes");
    if (!localItems.length && !localRecipes.length) return;
    await metaSet("migrated", true);
    if (!confirm(`Den här enheten har ${localItems.length} varor och ${localRecipes.length} recept som bara finns här. ` +
        "Ladda upp dem till molnet så att alla ser samma lista?")) return;
    const strip = ({ id, ...rest }) => rest;
    if (localItems.length) cloud.replace("items", localItems.map(strip));
    if (localRecipes.length) cloud.replace("recipes", localRecipes.map(strip));
    const localLinks = cleanLinks(await metaGet("links"));
    if (Object.keys(localLinks).length) cloud.metaSet("links", localLinks);
    toast("Laddade upp varor och recept till molnet.");
  } catch (error) {
    toast(`Kunde inte flytta lokal data: ${error.message}`);
  }
}

function showLogin(message = "") {
  $("login-error").textContent = message;
  $("login-error").hidden = !message;
  $("login-submit").disabled = false;
  if (!$("login-dialog").open) $("login-dialog").showModal();
}

$("login-dialog").addEventListener("cancel", (event) => event.preventDefault()); // går inte att stänga utan inloggning
$("login-form").onsubmit = async (event) => {
  event.preventDefault();
  $("login-submit").disabled = true;
  $("login-error").hidden = true;
  try {
    await cloud.signIn($("l-email").value.trim(), $("l-password").value);
    $("l-password").value = "";
  } catch (error) {
    showLogin(friendlyAuthError(error));
  }
};
$("m-logout").onclick = async () => {
  $("menu-dialog").close();
  if (cloud) await cloud.signOut();
};

async function startCloud() {
  $("list").replaceChildren(el("p", { className: "empty-state", textContent: "Ansluter…" }));
  try {
    cloud = await createCloud(CLOUD_CONFIG, {
      onAuth(user) {
        cloudUser = user;
        if (user) {
          if ($("login-dialog").open) $("login-dialog").close();
          cloud.start();
        } else {
          cloud.stop();
          clearData();
          cloudStatus = { pending: false, fromCache: true };
          render();
          showLogin();
        }
        updateSync();
      },
      onData: applyRemote,
      onStatus(status) { cloudStatus = status; updateSync(); },
      onError: (message) => toast(message),
      onServerEmpty: offerMigration,
    });
  } catch (error) {
    cloud = null;
    $("list").replaceChildren(el("div", { className: "empty-state" },
      el("p", { textContent: "Kunde inte starta synkningen. Kontrollera internetanslutningen första gången på en enhet." }),
      el("div", { className: "buttons" }, el("button", { type: "button", textContent: "Försök igen", onclick: () => location.reload() }))));
  }
}

// ---------- Start ----------
(async function init() {
  try {
    db = await openDb();
    if (!cloudEnabled) {
      items = await getAll("items");
      recipes = await getAll("recipes");
      meals = await getAll("meals");
      shopping = await getAll("shopping");
    }
  } catch (error) {
    $("list").textContent = `Kunde inte öppna databasen på den här enheten: ${error.message}`;
    return;
  }
  try {
    wantWake = Boolean(await metaGet("wake"));
    if (!cloudEnabled) {
      links = cleanLinks(await metaGet("links"));
      const ids = new Set(recipes.map((r) => r.id));
      selected = new Set(((await metaGet("selected")) || []).filter((id) => ids.has(id)));
      checked = new Set((await metaGet("checked")) || []);
    }
  } catch { /* börja om med tomma val */ }
  if (wantWake) setWake(true);
  if (cloudEnabled) await startCloud(); else render();
  checkBackup();
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignoreras */ }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();

// ---------- Streckkodsskanner ----------
let scannedProduct = null;

async function lookupScannedCode(code) {
  scannedProduct = null;
  $("scan-error").hidden = true;
  $("scan-result").hidden = true;
  $("scan-code").value = code;
  $("scan-status").textContent = "Söker efter produkten…";
  try {
    const product = await BarcodeScanner.lookup(code);
    scannedProduct = product;
    const details = [product.brand, product.quantity].filter(Boolean).join(" · ");
    $("scan-product").textContent = `${product.name}${details ? `\n${details}` : ""}\nStreckkod: ${product.barcode}`;
    $("scan-result").hidden = false;
    $("scan-status").textContent = "Produkten hittades. Kontrollera namnet innan du lägger till den.";
  } catch (error) {
    $("scan-error").textContent = error.message;
    $("scan-error").hidden = false;
    $("scan-status").textContent = "Du kan prova igen eller lägga till varan manuellt.";
  }
}

function openScanner() {
  scannedProduct = null;
  $("scan-code").value = "";
  $("scan-error").hidden = true;
  $("scan-result").hidden = true;
  $("scan-status").textContent = "Startar kameran…";
  $("scan-dialog").showModal();
  BarcodeScanner.start($("scan-video"), lookupScannedCode, (message) => {
    $("scan-status").textContent = message;
  });
}

$("scan-lookup").onclick = () => lookupScannedCode($("scan-code").value);
$("scan-code").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); lookupScannedCode($("scan-code").value); }
});
$("scan-add").onclick = () => {
  if (!scannedProduct) return;
  const product = scannedProduct;
  BarcodeScanner.stop();
  $("scan-dialog").close();
  const existing = items.find((item) => item.barcode === product.barcode);
  if (existing) {
    changeQty(existing, 1);
    return;
  }
  openEdit(null);
  $("f-name").value = product.name;
  $("f-place").value = placeFilter;
  $("f-zone").value = "Övrigt";
  $("f-barcode").value = product.barcode;
  $("f-note").value = [product.brand, product.quantity].filter(Boolean).join(" · ");
  $("f-qty").value = "1";
  $("f-unit").value = "st";
};
$("scan-manual").onclick = () => {
  const code = $("scan-code").value.trim();
  BarcodeScanner.stop();
  $("scan-dialog").close();
  openEdit(null);
  $("f-place").value = placeFilter;
  $("f-zone").value = "Övrigt";
  $("f-barcode").value = /^\d{8,14}$/.test(code) ? code : "";
};
$("scan-close").onclick = () => { BarcodeScanner.stop(); $("scan-dialog").close(); };
$("scan-dialog").addEventListener("cancel", () => BarcodeScanner.stop());
