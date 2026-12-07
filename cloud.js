"use strict";

// Synkning mellan enheter via Firebase (Firestore + inloggning med e-post och lösenord).
// Används bara när firebase-config.js är ifylld, annars körs appen lokalt på enheten.

const FIREBASE_BASE = "https://www.gstatic.com/firebasejs/10.14.1/";

function friendlyError(error) {
  const code = (error && error.code) || "";
  if (code === "permission-denied" || code === "firestore/permission-denied") {
    return "Åtkomst nekad. Kontrollera att din e-post finns i Firestore-reglerna.";
  }
  if (code === "unavailable") return "Ingen kontakt med molnet just nu. Ändringar skickas när du är online igen.";
  if (code === "not-found") return "Varan finns inte längre i molnet (någon har tagit bort den).";
  return `Synkfel: ${(error && error.message) || code || "okänt fel"}`;
}

function friendlyAuthError(error) {
  const code = (error && error.code) || "";
  if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].includes(code)) {
    return "Fel e-post eller lösenord.";
  }
  if (code === "auth/network-request-failed") return "Ingen internetanslutning.";
  if (code === "auth/too-many-requests") return "För många försök. Vänta en stund och försök igen.";
  return `Inloggningen misslyckades${code ? ` (${code})` : ""}.`;
}

// hooks: onAuth(user|null), onData(data), onStatus({pending, fromCache}), onError(text), onServerEmpty()
async function createCloud(config, hooks) {
  const [appSdk, authSdk, fs] = await Promise.all([
    import(FIREBASE_BASE + "firebase-app.js"),
    import(FIREBASE_BASE + "firebase-auth.js"),
    import(FIREBASE_BASE + "firebase-firestore.js"),
  ]);
  const app = appSdk.initializeApp({
    apiKey: config.apiKey, authDomain: config.authDomain, projectId: config.projectId, appId: config.appId,
  });
  const auth = authSdk.getAuth(app);
  let db;
  try {
    // Sparar en kopia på enheten så att appen fungerar offline och skickar ändringar när den är online igen.
    db = fs.initializeFirestore(app, {
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
    });
  } catch {
    db = fs.getFirestore(app);
  }

  const cache = { items: [], recipes: [], links: {}, selected: [], checked: [], meals: [], shopping: [] };
  const status = {};
  let unsubscribers = [];
  let emptyReported = false;
  let serverReachable = false;
  let serverProbeRunning = false;
  let serverError = null;
  let sessionGeneration = 0;

  // Skrivningar bekräftas först när servern svarat, så appen väntar aldrig på dem (fungerar offline).
  const write = (promise) => { Promise.resolve(promise).catch((error) => hooks.onError(friendlyError(error))); };
  const clean = (data) => JSON.parse(JSON.stringify(data));
  const linkId = (key) => "k_" + encodeURIComponent(key);
  const linkKey = (id) => decodeURIComponent(id.slice(2));

  function publish() {
    const sources = Object.values(status);
    hooks.onData({ items: cache.items, recipes: cache.recipes, links: cache.links,
      selected: cache.selected, checked: cache.checked, meals: cache.meals, shopping: cache.shopping });
    // Kylen och recepten är huvuddata. En metadatauppdatering från en sekundär
    // samling (t.ex. shared-state) ska inte hålla statusen på "ansluter" för evigt.
    const primaryReady = Boolean(status.items && status.recipes);
    // Snapshotar kan först komma från IndexedDB. Bekräfta serverkontakt separat
    // så att en återställd inloggningssession inte lämnar statusen i "ansluter".
    const primaryFromCache = !serverReachable || !primaryReady;
    hooks.onStatus({ pending: sources.some((s) => s.pending), fromCache: primaryFromCache, serverReachable, serverError });
    if (!emptyReported && status.items && status.recipes && !status.items.fromCache && !status.recipes.fromCache
        && !cache.items.length && !cache.recipes.length) {
      emptyReported = true;
      hooks.onServerEmpty();
    }
  }

  function watch(ref, name, apply) {
    return fs.onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
      apply(snap);
      status[name] = { pending: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache };
      if ((name === "items" || name === "recipes") && !snap.metadata.fromCache) {
        serverReachable = true;
        serverError = null;
      }
      publish();
    }, (error) => {
      status[name] = { pending: false, fromCache: true, error: true };
      serverError = { code: error?.code || "unknown", message: error?.message || String(error), source: name };
      console.error("[Smart Fridge] Firestore listener failed", serverError);
      publish();
      hooks.onError(friendlyError(error));
    });
  }

  async function checkServer() {
    if (!navigator.onLine || serverProbeRunning) return;
    const generation = sessionGeneration;
    serverReachable = false;
    publish();
    serverProbeRunning = true;
    try {
      // Forcera en serverläsning efter auth-återställning. Detta skiljer en
      // fungerande molnanslutning från att appen enbart visar lokal cache.
      await Promise.all([
        fs.getDocsFromServer(fs.collection(db, "items")),
        fs.getDocsFromServer(fs.collection(db, "recipes")),
      ]);
      if (generation === sessionGeneration) {
        serverReachable = true;
        serverError = null;
        publish();
      }
    } catch (error) {
      if (generation === sessionGeneration) {
        serverReachable = false;
        serverError = { code: error?.code || "unknown", message: error?.message || String(error), source: "server-probe" };
        console.error("[Smart Fridge] Server connectivity check failed", serverError);
        publish();
        hooks.onError(friendlyError(error));
      }
    } finally {
      if (generation === sessionGeneration) serverProbeRunning = false;
    }
  }

  function start() {
    stop();
    unsubscribers = [
      watch(fs.collection(db, "items"), "items", (snap) => {
        cache.items = snap.docs.map((d) => {
          const data = d.data();
          // Två som minskar samtidigt kan ge under noll. Det visas som slut.
          return { ...data, id: d.id, qty: Math.max(0, Number(data.qty) || 0) };
        });
      }),
      watch(fs.collection(db, "recipes"), "recipes", (snap) => {
        cache.recipes = snap.docs.map((d) => ({ ...d.data(), id: d.id,
          ingredients: Array.isArray(d.data().ingredients) ? d.data().ingredients : [] }));
      }),
      watch(fs.collection(db, "links"), "links", (snap) => {
        cache.links = Object.fromEntries(snap.docs.map((d) => [linkKey(d.id), d.data()]));
      }),
      watch(fs.collection(db, "meals"), "meals", (snap) => {
        cache.meals = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      }),
      watch(fs.collection(db, "shopping"), "shopping", (snap) => {
        cache.shopping = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      }),
      watch(fs.doc(db, "state", "shared"), "shared", (snap) => {
        const data = snap.exists() ? snap.data() : {};
        cache.selected = Array.isArray(data.selected) ? data.selected : [];
        cache.checked = Array.isArray(data.checked) ? data.checked : [];
      }),
    ];
    checkServer();
  }

  function stop() {
    sessionGeneration += 1;
    serverProbeRunning = false;
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers = [];
    Object.keys(status).forEach((key) => delete status[key]);
    Object.assign(cache, { items: [], recipes: [], links: {}, selected: [], checked: [], meals: [], shopping: [] });
    emptyReported = false;
    serverReachable = false;
    serverError = null;
  }

  function commitInChunks(operations) {
    for (let i = 0; i < operations.length; i += 400) {
      const batch = fs.writeBatch(db);
      operations.slice(i, i + 400).forEach((operation) => operation(batch));
      write(batch.commit());
    }
  }

  authSdk.onAuthStateChanged(auth, (user) => hooks.onAuth(user ? { email: user.email } : null));

  return {
    signIn: (email, password) => authSdk.signInWithEmailAndPassword(auth, email, password),
    signOut: () => authSdk.signOut(auth),
    start,
    stop,
    checkServer,

    // Sparar och returnerar id direkt (Firestore skapar id lokalt, även offline).
    put(store, value) {
      const { id, ...data } = value;
      const ref = id ? fs.doc(db, store, String(id)) : fs.doc(fs.collection(db, store));
      write(fs.setDoc(ref, clean(data)));
      return ref.id;
    },

    remove(store, id) {
      write(fs.deleteDoc(fs.doc(db, store, String(id))));
    },

    replace(store, list) {
      const operations = [];
      cache[store].forEach((old) => operations.push((batch) => batch.delete(fs.doc(db, store, old.id))));
      list.forEach((value) => {
        const { id, ...data } = value;
        operations.push((batch) => batch.set(fs.doc(fs.collection(db, store)), clean(data)));
      });
      commitInChunks(operations);
    },

    async restoreBackup(data) {
      const operations = [];
      for (const store of ["items", "recipes", "meals", "shopping"]) {
        // Läs från servern så att vi inte missar dokument som ännu inte hunnit in i onSnapshot-cachen.
        const current = await fs.getDocsFromServer(fs.collection(db, store));
        for (const old of current.docs) operations.push((batch) => batch.delete(old.ref));
        for (const record of data[store]) {
          if (record.id === undefined || record.id === null || String(record.id) === "")
            throw new Error(`Post i ${store} saknar ID.`);
          const { id, ...fields } = record;
          operations.push((batch) => batch.set(fs.doc(db, store, String(id)), clean(fields)));
        }
      }
      const currentLinks = await fs.getDocsFromServer(fs.collection(db, "links"));
      for (const old of currentLinks.docs) operations.push((batch) => batch.delete(old.ref));
      for (const [name, link] of Object.entries(data.links))
        operations.push((batch) => batch.set(fs.doc(db, "links", linkId(name)), clean(link)));
      operations.push((batch) => batch.set(fs.doc(db, "state", "shared"), {
        selected: data.selected, checked: data.checked,
      }));
      // Firestore tillåter högst 500 operationer per batch. Vänta på varje batch
      // så att fel rapporteras till importören i stället för att döljas i bakgrunden.
      for (let i = 0; i < operations.length; i += 450) {
        const batch = fs.writeBatch(db);
        operations.slice(i, i + 450).forEach((operation) => operation(batch));
        await batch.commit();
      }
      cache.items = data.items.map((item) => ({ ...item, id: String(item.id) }));
      cache.recipes = data.recipes.map((recipe) => ({ ...recipe, id: String(recipe.id) }));
      cache.meals = data.meals.map((meal) => ({ ...meal, id: String(meal.id) }));
      cache.shopping = data.shopping.map((entry) => ({ ...entry, id: String(entry.id) }));
      cache.links = clean(data.links);
      cache.selected = [...data.selected];
      cache.checked = [...data.checked];
      publish();
    },

    // Ändrar antal som en differens, så att två personer som tar samma vara samtidigt båda räknas.
    adjust(id, delta) {
      write(fs.updateDoc(fs.doc(db, "items", String(id)), { qty: fs.increment(delta), updatedAt: Date.now() }));
    },

    metaSet(key, value) {
      if (key === "links") {
        const operations = [];
        for (const [name, link] of Object.entries(value)) {
          if (JSON.stringify(cache.links[name]) !== JSON.stringify(link)) {
            operations.push((batch) => batch.set(fs.doc(db, "links", linkId(name)), clean(link)));
          }
        }
        for (const name of Object.keys(cache.links)) {
          if (!(name in value)) operations.push((batch) => batch.delete(fs.doc(db, "links", linkId(name))));
        }
        commitInChunks(operations);
      } else if (key === "selected" || key === "checked") {
        const before = new Set(cache[key]);
        const after = new Set(value);
        const added = [...after].filter((x) => !before.has(x));
        const removed = [...before].filter((x) => !after.has(x));
        const ref = fs.doc(db, "state", "shared");
        if (added.length) write(fs.setDoc(ref, { [key]: fs.arrayUnion(...added) }, { merge: true }));
        if (removed.length) write(fs.setDoc(ref, { [key]: fs.arrayRemove(...removed) }, { merge: true }));
      }
    },
  };
}
