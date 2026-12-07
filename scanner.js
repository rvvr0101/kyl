"use strict";

// Streckkodsskanner med BarcodeDetector (Chrome/Android) och uppslagning i Open Food Facts.
// Manuell streckkodsinmatning fungerar även när kamera-API saknas.
window.BarcodeScanner = (() => {
  let stream = null;
  let timer = 0;
  let running = false;

  function stop() {
    running = false;
    if (timer) clearTimeout(timer);
    timer = 0;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }

  async function start(video, onCode, onStatus) {
    stop();
    if (!("BarcodeDetector" in window)) {
      onStatus("Kameraskanning stöds inte i den här webbläsaren. Skriv streckkoden manuellt.");
      return false;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      onStatus("Kameran kräver en säker HTTPS-adress. Skriv streckkoden manuellt.");
      return false;
    }

    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const wanted = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"].filter((format) => supported.includes(format));
      if (!wanted.length) {
        onStatus("Webbläsaren saknar stöd för vanliga matstreckkoder. Skriv koden manuellt.");
        return false;
      }
      const detector = new window.BarcodeDetector({ formats: wanted });
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      video.srcObject = stream;
      await video.play();
      running = true;
      onStatus("Kamera aktiv. Håll streckkoden stilla framför kameran.");

      const detect = async () => {
        if (!running) return;
        try {
          const codes = await detector.detect(video);
          const value = codes.find((code) => code.rawValue && /^\d{8,14}$/.test(code.rawValue));
          if (value) {
            stop();
            onCode(value.rawValue);
            return;
          }
        } catch {
          onStatus("Kunde inte läsa bilden från kameran. Prova att rikta om den eller skriv koden.");
        }
        if (running) timer = setTimeout(detect, 180);
      };
      detect();
      return true;
    } catch (error) {
      stop();
      const message = error && error.name === "NotAllowedError"
        ? "Kameraåtkomst nekades. Tillåt kamera för webbplatsen eller skriv streckkoden manuellt."
        : error && error.name === "NotFoundError"
          ? "Ingen kamera hittades. Skriv streckkoden manuellt."
          : "Kunde inte starta kameran. Kontrollera kamerabehörigheten eller skriv koden manuellt.";
      onStatus(message);
      return false;
    }
  }

  async function lookup(code) {
    const value = String(code || "").trim();
    if (!/^\d{8,14}$/.test(value)) throw new Error("Ange en streckkod med 8–14 siffror.");
    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(value)}.json?fields=code,product_name,brands,quantity,categories_tags`;
    let response;
    try {
      response = await fetch(url, { headers: { Accept: "application/json" } });
    } catch {
      throw new Error("Kunde inte nå produktdatabasen. Kontrollera internetanslutningen.");
    }
    if (!response.ok) throw new Error("Produktdatabasen svarade inte. Försök igen senare.");
    const data = await response.json();
    if (data.status !== 1 || !data.product) throw new Error("Ingen produkt hittades för streckkoden. Du kan lägga till varan manuellt.");
    const product = data.product;
    const name = String(product.product_name || "").trim();
    if (!name) throw new Error("Streckkoden hittades, men produkten saknar namn i databasen.");
    return {
      barcode: value,
      name: name.slice(0, 100),
      brand: String(product.brands || "").trim().slice(0, 100),
      quantity: String(product.quantity || "").trim().slice(0, 60),
      categories: Array.isArray(product.categories_tags) ? product.categories_tags.slice(0, 8) : [],
    };
  }

  return { start, stop, lookup };
})();
