// Tab-local display snapshots and short-lived safe reads. Every key belongs to
// the authenticated person, role and workspace; nothing is recalled before the
// shell has established that scope. Writes invalidate answers, never get cached.
// v3: знімки v2 могли нести рядок проксі з паролем (таск 8aa7ef3a) — вони стираються.
const PREFIX = "outbound:screen:v3:";
const LEGACY_PREFIXES = ["outbound:screen:v1:", "outbound:screen:v2:"];
const MAX_SNAPSHOT_CHARS = 512_000;
const MAX_SNAPSHOTS = 12;
const MAX_READS = 80;
const MAX_READ_CHARS = 2_000_000;
let scope = "";
let epoch = 0;
const resetHooks = new Set();
const invalidationHooks = new Set();
const reads = new Map();
const flights = new Set();
let readChars = 0;

export function getCacheScope() {
  return scope;
}

export function getCacheEpoch() {
  return epoch;
}

export function onCacheReset(hook) {
  resetHooks.add(hook);
  return () => resetHooks.delete(hook);
}

export function onReadsInvalidated(hook) {
  invalidationHooks.add(hook);
  return () => invalidationHooks.delete(hook);
}

export function setCacheScope(value) {
  const next = String(value || "");
  if (scope === next) return;
  // A reload starts with no scope. Preserve only this authenticated person's
  // snapshots then; a real session switch clears every previous answer.
  if (!scope && next) {
    invalidateScreens(next);
    resetScreenMemory();
  } else {
    forgetScreens();
  }
  scope = next;
}

// Snapshots live in IndexedDB (власник 17.11: «при перезавантаженні сторінки все одно довго
// грузить»): the queue of the whole team is 630 KB and the conversations more — past the 512 KB a
// sessionStorage snapshot may take, so exactly the heaviest screens were drawn from nothing after a
// reload. They are read into memory once, before the first screen opens (`loadScreens`), so a
// screen still recalls synchronously; writes go to memory at once and to the database behind it.
const DB_NAME = "outbound-screens";
const DB_STORE = "snapshots";
const MAX_DB_SNAPSHOTS = 24;
const snapshots = new Map();
let snapshotsFor = "";
let dbPromise = null;

function screensDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("no IndexedDB"));
      const request = window.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE, { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("blocked"));
    }).catch((error) => { dbPromise = null; throw error; });
  }
  return dbPromise;
}

function inStore(mode, work) {
  return screensDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, mode);
    const result = work(tx.objectStore(DB_STORE));
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

/** This person's snapshots into memory, before the first screen opens. Never longer than ~0.4 s. */
export async function loadScreens() {
  if (!scope || snapshotsFor === scope) return;
  const own = scope;
  const read = inStore("readonly", (store) => store.getAll()).then((rows) => {
    if (own !== scope) return;
    snapshots.clear();
    for (const row of rows || []) if (row?.scope === own && row.key) snapshots.set(row.key, { at: row.at, value: row.value });
    snapshotsFor = own;
    const warmup = snapshots.get("warmup");
    if (dropSavedProxies(warmup?.value)) {
      return inStore("readwrite", (store) => store.put({ id: own + ":warmup", scope: own, key: "warmup", ...warmup }));
    }
  });
  await Promise.race([read.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 400))]);
}

/** Знімок «Акаунтів» до 22.12 зберігав рядок проксі з логіном і паролем; лишається «є чи нема». */
export function dropSavedProxies(value) {
  let found = false;
  for (const profile of Array.isArray(value?.profiles) ? value.profiles : []) {
    if (typeof profile?.proxy !== "string") continue;
    profile.proxy = Boolean(profile.proxy);
    found = true;
  }
  return found;
}

function forgetDbSnapshots(keepScope = "") {
  if (!keepScope) snapshots.clear();
  if (snapshotsFor !== keepScope) { snapshots.clear(); snapshotsFor = ""; }
  inStore("readwrite", (store) => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (!keepScope || cursor.value?.scope !== keepScope) cursor.delete();
      cursor.continue();
    };
  }).catch(() => {});
}

/** `{ at, value }` as last remembered, or null. A snapshot is display-only. */
export function recallScreen(key) {
  if (!scope) return null;
  if (snapshotsFor === scope && snapshots.has(key)) return snapshots.get(key);
  try {
    const raw = window.sessionStorage.getItem(PREFIX + scope + ":" + key);
    if (!raw || raw.length > MAX_SNAPSHOT_CHARS) return null;
    const saved = JSON.parse(raw);
    return saved && Number.isFinite(saved.at) && "value" in saved ? saved : null;
  } catch { return null; }
}

export function rememberScreen(key, value) {
  if (!scope) return;
  if (snapshotsFor === scope || !snapshotsFor) {
    const at = Date.now();
    const own = scope;
    snapshots.set(key, { at, value });
    snapshotsFor = own;
    const id = own + ":" + key;
    inStore("readwrite", (store) => {
      store.put({ id, scope: own, key, at, value });
      // The oldest go when there are too many; another person's never stay.
      const all = store.getAll();
      all.onsuccess = () => {
        const rows = all.result || [];
        for (const row of rows) if (row.scope !== own) store.delete(row.id);
        const mine = rows.filter((row) => row.scope === own && row.id !== id).sort((left, right) => left.at - right.at);
        while (mine.length >= MAX_DB_SNAPSHOTS) store.delete(mine.shift().id);
      };
    }).catch(() => {});
  }
  // Сховище вкладки — лише запасне: з IndexedDB складати мегабайт у рядок ще раз ні до чого.
  if (window.indexedDB) return;
  try {
    const raw = JSON.stringify({ at: Date.now(), value });
    if (raw.length > MAX_SNAPSHOT_CHARS) return;
    const ownPrefix = PREFIX + scope + ":";
    const keys = storageKeys().filter((stored) => stored.startsWith(ownPrefix));
    if (keys.length >= MAX_SNAPSHOTS && !keys.includes(ownPrefix + key)) window.sessionStorage.removeItem(keys[0]);
    window.sessionStorage.setItem(ownPrefix + key, raw);
  } catch { /* Storage unavailable/full: load normally. */ }
}

function storageKeys() {
  const keys = [];
  for (let index = 0; index < window.sessionStorage.length; index += 1) {
    const key = window.sessionStorage.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

export function invalidateScreens(keepScope = "") {
  forgetDbSnapshots(keepScope);
  try {
    const keepPrefix = keepScope ? PREFIX + keepScope + ":" : "";
    for (const key of storageKeys()) {
      if ((key.startsWith(PREFIX) || LEGACY_PREFIXES.some((prefix) => key.startsWith(prefix))) && (!keepPrefix || !key.startsWith(keepPrefix))) window.sessionStorage.removeItem(key);
    }
  } catch { /* Nothing stored, nothing to forget. */ }
}

export function forgetScreens() {
  invalidateScreens();
  resetScreenMemory();
}

function resetScreenMemory() {
  epoch += 1;
  invalidateReads();
  for (const hook of resetHooks) {
    try { hook(); } catch { /* One screen cannot keep another person's memory alive. */ }
  }
}

function abortFailure() {
  const error = new Error("Read cancelled");
  error.name = "AbortError";
  return error;
}

function removeRead(key, entry) {
  if (reads.get(key) !== entry) return;
  reads.delete(key);
  readChars -= entry.chars || 0;
}

export function invalidateReads(prefix = "", { retryPending = false } = {}) {
  for (const hook of invalidationHooks) {
    try { hook(prefix); } catch { /* Invalidation must finish even if a screen is gone. */ }
  }
  const affected = new Set();
  for (const [key, entry] of reads) {
    if (!entry.key.startsWith(prefix)) continue;
    removeRead(key, entry);
    affected.add(entry);
  }
  // Include resolved cache hits awaiting delivery, and retired reads still
  // serving callers. A write can land between resolution and that delivery.
  for (const entry of flights) if (entry.key.startsWith(prefix)) affected.add(entry);
  for (const entry of affected) {
    if (retryPending) {
      entry.retired = true;
      entry.version += 1;
    } else entry.controller.abort();
  }
}

/** Only call for GET-like, safe reads; loader receives a shared abort signal. */
export function cachedRead(key, loader, { ttlMs = 60_000, signal } = {}) {
  if (signal?.aborted) return Promise.reject(abortFailure());
  // In particular, an auth request must not share an anonymous cache entry.
  if (!scope) return Promise.resolve().then(() => loader({ signal }));
  const scopedKey = scope + ":" + key;
  const retry = (current) => {
    if (current.controller.signal.aborted || current.scope !== scope || current.epoch !== epoch) return Promise.reject(abortFailure());
    const version = current.version;
    return cachedRead(key, loader, { ttlMs, signal: current.controller.signal }).then((value) => {
      if (current.controller.signal.aborted || current.scope !== scope || current.epoch !== epoch) throw abortFailure();
      // Another write may land while the replacement itself is resolving.
      if (version !== current.version) return retry(current);
      current.retired = false;
      return value;
    });
  };
  let entry = reads.get(scopedKey);
  if (entry && !entry.pending && entry.expires <= Date.now()) {
    removeRead(scopedKey, entry);
    entry = null;
  }
  if (!entry) {
    entry = { key, scope, epoch, retired: false, version: 0, controller: new AbortController(), pending: true, waiters: 0, chars: 0 };
    reads.set(scopedKey, entry);
    const current = entry;
    flights.add(current);
    try {
      current.promise = Promise.resolve(loader({ signal: current.controller.signal }));
    } catch (error) { current.promise = Promise.reject(error); }
    current.promise = current.promise.then((value) => {
      if (current.retired) return retry(current);
      if (current.controller.signal.aborted || current.scope !== scope || current.epoch !== epoch || reads.get(scopedKey) !== current) throw abortFailure();
      current.pending = false;
      current.value = value;
      current.expires = Date.now() + ttlMs;
      // Bound this tab's memory even when somebody searches many folders.
      try { current.chars = JSON.stringify(value).length; } catch { current.chars = MAX_READ_CHARS + 1; }
      readChars += current.chars;
      while (reads.size > MAX_READS || readChars > MAX_READ_CHARS) {
        const oldest = [...reads].find(([, candidate]) => !candidate.pending);
        if (!oldest) break;
        removeRead(...oldest);
      }
      return value;
    }, (error) => {
      if (current.retired) return retry(current);
      removeRead(scopedKey, current);
      throw error;
    }).finally(() => {
      current.pending = false;
      if (!current.waiters) flights.delete(current);
    });
  }
  const current = entry;
  const answer = current.pending ? current.promise : Promise.resolve(current.value);
  current.waiters += 1;
  flights.add(current);
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", cancel);
      current.waiters -= 1;
      if (!current.pending && !current.waiters) flights.delete(current);
      callback(value);
    };
    const cancel = () => {
      finish(reject, abortFailure());
      if (!current.waiters) {
        removeRead(scopedKey, current);
        current.controller.abort();
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    const deliver = (value) => {
      if (finished) return;
      if (current.controller.signal.aborted || current.scope !== scope || current.epoch !== epoch) finish(reject, abortFailure());
      else if (current.retired) retry(current).then(deliver, (error) => finish(reject, error));
      else finish(resolve, value);
    };
    answer.then(deliver, (error) => finish(reject, error));
    if (signal?.aborted) cancel();
  });
}

// ── Збережені відповіді сторінок (власник 02.11: «всі сторінки мають кешуватися
// щоб постійно не завантажуватися з нуля») ──────────────────────────────────
//
// Остання відповідь читання, яке сторінка позначила `stale` (core.js, api),
// лежить у localStorage цієї людини: нова вкладка й перезавантаження одразу
// малюють її, а свіжа відповідь приходить слідом. Лише для показу; запис нічого
// звідси не бере. Чужі збережені відповіді стираються, щойно входить інша людина.
const READ_PREFIX = "outbound:read:v1:";
const MAX_SAVED_READ_CHARS = 400_000;
const MAX_SAVED_READS_CHARS = 3_000_000;
const SAVED_READ_DAYS = 7;

function localKeys() {
  const keys = [];
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(READ_PREFIX)) keys.push(key);
    }
  } catch { /* No storage — nothing saved. */ }
  return keys;
}

/** The saved answer to this read, or undefined. */
export function recallRead(path) {
  if (!scope) return undefined;
  try {
    const raw = window.localStorage.getItem(READ_PREFIX + scope + ":" + path);
    if (!raw) return undefined;
    const saved = JSON.parse(raw);
    if (!Number.isFinite(saved?.at) || Date.now() - saved.at > SAVED_READ_DAYS * 86_400_000) return undefined;
    return saved.value;
  } catch { return undefined; }
}

export function rememberRead(path, value) {
  if (!scope) return;
  try {
    const raw = JSON.stringify({ at: Date.now(), value });
    if (raw.length > MAX_SAVED_READ_CHARS) return;
    const own = READ_PREFIX + scope + ":";
    // Somebody else's answers never stay beside this person's.
    const keys = localKeys();
    for (const key of keys) if (!key.startsWith(own)) window.localStorage.removeItem(key);
    const mine = keys.filter((key) => key.startsWith(own) && key !== own + path)
      // Час стоїть на початку запису: розбирати заради нього до 3 МБ JSON на кожне читання задорого.
      .map((key) => { const text = window.localStorage.getItem(key) || ""; return { key, at: Number(/^\{"at":(\d+)/.exec(text.slice(0, 40))?.[1]) || 0, size: text.length }; })
      .sort((left, right) => left.at - right.at);
    let total = mine.reduce((sum, row) => sum + row.size, 0) + raw.length;
    while (total > MAX_SAVED_READS_CHARS && mine.length) {
      const oldest = mine.shift();
      window.localStorage.removeItem(oldest.key);
      total -= oldest.size;
    }
    window.localStorage.setItem(own + path, raw);
  } catch { /* Storage full or blocked: the page just loads. */ }
}

/** Sign-out and a change of person forget every saved answer. */
export function forgetReads() {
  try { for (const key of localKeys()) window.localStorage.removeItem(key); } catch { /* Nothing to forget. */ }
}
