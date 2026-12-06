"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_ZONES = ["Översta hyllan", "Dörr", "Mittenhylla", "Nedersta hyllan", "Vänster låda", "Höger låda"];
const DEFAULT_UNITS = ["st", "pkt", "burk", "port", "förp"];
const BACKUP_DAYS = 14;
const MAX_QTY = 9999;

let db;
let items = [];
let filter = "alla";
let query = "";
let editing = null;
let undoAction = null;
let toastTimer = 0;
let wakeLock = null;
let wantWake = false;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const numberFormat = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 2 });
const fmt = (value) => numberFormat.format(value);
const today = () => new Date().toLocaleDateString("sv-SE");
const collator = new Intl.Collator("sv");

// ---------- Databas (IndexedDB, ligger på surfplattan) ----------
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
    const open = indexedDB.open("smart-fridge-tablet", 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("items", { keyPath: "id", autoIncrement: true });
      open.result.createObjectStore("meta");
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

const dbAll = () => request(db.transaction("items").objectStore("items").getAll());

async function dbPut(item) {
  const tx = db.transaction("items", "readwrite");
  const finished = done(tx);
  const id = await request(tx.objectStore("items").put(item));
  await finished;
  return id;
}

async function dbDelete(id) {
  const tx = db.transaction("items", "readwrite");
  const finished = done(tx);
  tx.objectStore("items").delete(id);
  await finished;
}

async function dbReplaceAll(newItems) {
  const tx = db.transaction("items", "readwrite");
  const finished = done(tx);
  const store = tx.objectStore("items");
  store.clear();
  newItems.forEach((item) => store.add(item));
  await finished;
}

const metaGet = (key) => request(db.transaction("meta").objectStore("meta").get(key));

async function metaSet(key, value) {
  const tx = db.transaction("meta", "readwrite");
  const finished = done(tx);
  tx.objectStore("meta").put(value, key);
  await finished;
}

// ---------- Ändringar ----------
async function persist(item) {
  item.updatedAt = Date.now();
  try {
    item.id = await dbPut(item);
  } catch (error) {
    toast(`Kunde inte spara: ${error.message}`);
    items = await dbAll();
    render();
  }
}

async function changeQty(item, delta) {
  const next = Math.max(0, Math.round((item.qty + delta) * 100) / 100);
  if (next === item.qty) return;
  const before = { ...item };
  item.qty = next;
  render();
  await persist(item);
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
    await dbDelete(item.id);
  } catch (error) {
    toast(`Kunde inte ta bort: ${error.message}`);
    items = await dbAll();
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

// ---------- Visning ----------
function zoneOrder() {
  const used = new Set(items.map((item) => item.zone));
  const extra = [];
  for (const zone of used) if (!DEFAULT_ZONES.includes(zone)) extra.push(zone);
  return [...DEFAULT_ZONES.filter((zone) => used.has(zone)), ...extra];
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
  return el("div", { className: "row" + (item.qty === 0 ? " empty" : "") }, info, minus, qty, plus);
}

function render() {
  const zones = zoneOrder();
  const outCount = items.filter((item) => item.qty === 0).length;
  if (filter === "slut" && !outCount) filter = "alla";
  if (filter !== "alla" && filter !== "slut" && !zones.includes(filter)) filter = "alla";

  const chips = [["alla", `Alla (${items.length})`],
    ...zones.map((zone) => [zone, `${zone} (${items.filter((i) => i.zone === zone).length})`])];
  if (outCount) chips.push(["slut", `Slut (${outCount})`]);
  $("chips").replaceChildren(...chips.map(([key, label]) => el("button", {
    type: "button", className: "chip" + (key === filter ? " on" : ""), textContent: label,
    onclick: () => { filter = key; render(); },
  })));
  $("summary").textContent = items.length
    ? `${items.length} varor${outCount ? ` · ${outCount} slut` : ""}` : "Tom";

  const needle = query.trim().toLocaleLowerCase("sv");
  const shown = items.filter((item) =>
    (filter === "alla" || (filter === "slut" ? item.qty === 0 : item.zone === filter)) &&
    (!needle || `${item.name} ${item.note} ${item.zone}`.toLocaleLowerCase("sv").includes(needle)));

  const groups = [];
  for (const zone of zones) {
    const inZone = shown.filter((item) => item.zone === zone).sort((a, b) => collator.compare(a.name, b.name));
    if (inZone.length) {
      groups.push(el("section", { className: "group" },
        el("h2", { textContent: zone }), el("div", { className: "rows" }, ...inZone.map(row))));
    }
  }
  if (!items.length) {
    groups.push(el("div", { className: "empty-state" },
      el("p", { textContent: "Inga varor än." }),
      el("div", { className: "buttons" },
        el("button", { type: "button", textContent: "Importera från fil", onclick: () => $("import-file").click() }),
        el("button", { type: "button", className: "secondary", textContent: "Lägg till vara", onclick: () => openEdit(null) }))));
  } else if (!shown.length) {
    groups.push(el("p", { className: "empty-state", textContent: "Inget matchar." }));
  }
  $("list").replaceChildren(...groups);
  fillDatalists();
}

$("search").oninput = (event) => { query = event.target.value; render(); };

// ---------- Redigera / ny vara ----------
function openEdit(item) {
  editing = item;
  $("edit-title").textContent = item ? "Ändra vara" : "Ny vara";
  $("f-name").value = item ? item.name : "";
  $("f-qty").value = item ? String(item.qty).replace(".", ",") : "1";
  $("f-unit").value = item ? item.unit : "st";
  $("f-zone").value = item ? item.zone : (zoneOrder().includes(filter) ? filter : "");
  $("f-note").value = item ? item.note : "";
  $("edit-delete").hidden = !item;
  $("edit-error").hidden = true;
  $("edit-dialog").showModal();
  if (!item) $("f-name").focus();
}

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
    zone: $("f-zone").value.trim().replace(/\s+/g, " ").slice(0, 50) || "Övrigt",
    note: $("f-note").value.trim().slice(0, 200),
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
$("add-btn").onclick = () => openEdit(null);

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
  const payload = {
    app: "smart-fridge-tablet", version: 1, exportedAt: new Date().toISOString(),
    items: items.map(({ name, qty, unit, zone, note }) => ({ name, qty, unit, zone, note })),
  };
  download(`kyl-backup-${today()}.json`, "application/json", JSON.stringify(payload, null, 2));
  await metaSet("lastBackup", Date.now());
  checkBackup();
}

function exportCsv() {
  // Semikolon och decimalkomma så att svensk Excel öppnar filen rätt.
  const cell = (value) => {
    let text = String(value);
    if (/^[=+\-@]/.test(text)) text = `'${text}`; // skydd mot formler i Excel
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [["Plats", "Vara", "Antal", "Enhet", "Anteckning"].map(cell).join(";")];
  for (const zone of zoneOrder()) {
    items.filter((item) => item.zone === zone).sort((a, b) => collator.compare(a.name, b.name)).forEach((item) =>
      lines.push([item.zone, item.name, fmt(item.qty), item.unit, item.note].map(cell).join(";")));
  }
  download(`kyl-${today()}.csv`, "text/csv;charset=utf-8", "﻿" + lines.join("\r\n"));
}

function cleanImported(list) {
  const clean = [];
  let skipped = 0;
  for (const raw of list) {
    const name = raw && typeof raw.name === "string" ? raw.name.trim().replace(/\s+/g, " ").slice(0, 100) : "";
    const qty = raw ? raw.qty : undefined;
    if (!name || typeof qty !== "number" || !Number.isFinite(qty) || qty < 0 || qty > MAX_QTY) {
      skipped++;
      continue;
    }
    const text = (value, max, fallback) =>
      typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;
    clean.push({ name, qty: Math.round(qty * 100) / 100, unit: text(raw.unit, 20, "st"),
      zone: text(raw.zone, 50, "Övrigt"), note: text(raw.note, 200, ""), updatedAt: Date.now() });
  }
  return { clean, skipped };
}

async function importFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    return toast("Filen kunde inte läsas. Välj en JSON-fil.");
  }
  const list = Array.isArray(parsed) ? parsed : parsed && parsed.items;
  if (!Array.isArray(list)) return toast("Filen innehåller ingen varulista.");
  const { clean, skipped } = cleanImported(list);
  if (!clean.length) return toast("Inga giltiga varor hittades i filen.");
  if (items.length && !confirm(`Ersätta de ${items.length} varor som finns nu med ${clean.length} från filen?`)) return;
  try {
    await dbReplaceAll(clean);
    items = await dbAll();
  } catch (error) {
    return toast(`Importen misslyckades: ${error.message}`);
  }
  filter = "alla";
  render();
  checkBackup();
  toast(`Importerade ${clean.length} varor${skipped ? ` (${skipped} hoppades över)` : ""}.`);
}

async function checkBackup() {
  let last = 0;
  try { last = (await metaGet("lastBackup")) || 0; } catch { /* visa bannern ändå */ }
  $("backup-banner").hidden = !(items.length && Date.now() - last > BACKUP_DAYS * 864e5);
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
  try {
    if (navigator.storage && navigator.storage.persisted) {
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
  try { await metaSet("wake", wantWake); } catch { /* ignoreras */ }
};
$("import-file").onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) await importFile(file);
};

// ---------- Start ----------
(async function init() {
  try {
    db = await openDb();
    items = await dbAll();
  } catch (error) {
    $("list").textContent = `Kunde inte öppna databasen på den här enheten: ${error.message}`;
    return;
  }
  try { wantWake = Boolean(await metaGet("wake")); } catch { /* ignoreras */ }
  if (wantWake) setWake(true);
  render();
  checkBackup();
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignoreras */ }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
