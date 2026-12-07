// Gör att appen startar och fungerar utan internet.
const CACHE = "smart-fridge-v12";
const FILES = ["./", "index.html", "app.js", "style.css", "manifest.webmanifest", "firebase-config.js", "cloud.js", "logic.js", "scanner.js", "recipe-import.js", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()));
});

// Först nätverket (så uppdateringar slår igenom), annars det som sparats.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Appens egna filer och Firebase-biblioteken sparas, så att appen startar även offline.
  const own = url.origin === location.origin;
  const library = url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
  if (request.method !== "GET" || !(own || library)) return;
  event.respondWith(
    fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    }).catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match("index.html"))));
});
