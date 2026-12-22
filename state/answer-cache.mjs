import { allTableWrites } from "../warmup/rest.mjs";

/**
 * Answers of the heavy screens, kept between requests (власник 17.11: «всі сторінки і дані мають
 * кешуватися для того щоб весь інтерфейс літав»).
 *
 * A person's own change is never answered with the screen from before it: a finished write
 * request from the interface throws every kept answer away, and the next request makes a fresh
 * one. Everything else that changes the data — the agents writing events every few seconds, the
 * reconciler, somebody's CRM — makes a kept answer stale, not void: it is given at once and made
 * again behind it, so the next look has the change. Untouched, an answer is fresh for `ttlMs`.
 */
const entries = new Map();
const MAX_ENTRIES = 300;
const SHARE_PENDING_MS = 15_000;
let requestWrites = 0;

/** A person's write request finished: every kept answer is from before it. */
export function noteWrite() {
  requestWrites += 1;
}

/**
 * `everyWrite: false` — an answer that a person's write elsewhere only stales, like an agent's write: given
 * at once and made again behind it. For the slow, shared ones (Павло 11.12: «сторінка Workspace довго
 * завантажується»: the conversation list took 2–3 s to make and every leadgen's draft or read mark threw it
 * away). The writes that do change such an answer drop it themselves with `forgetAnswers`.
 *
 * `wait: true` — a stale answer is not given, its remake is awaited: for an answer built into another kept
 * one, which would otherwise be made fresh out of yesterday's part.
 */
export async function cachedAnswer(key, make, { ttlMs = 20_000, staleMs = 10 * 60_000, everyWrite = true, wait = false } = {}) {
  // The test runner changes its fixtures without writing; there every answer is made.
  if (process.env.NODE_TEST_CONTEXT && !process.env.ANSWER_CACHE_IN_TESTS) return make();
  const kept = entries.get(key);
  const sameRequests = kept?.requests === requestWrites;
  if (kept && (sameRequests || !everyWrite)) {
    // One answer being made is shared — but not one that hangs: past this, the next asker makes
    // its own, so a database read that never returns does not hold every screen behind it.
    if (kept.promise && Date.now() - kept.started < SHARE_PENDING_MS) return kept.promise;
    const age = Date.now() - kept.at;
    if (age < ttlMs && !kept.revised && sameRequests && kept.tables === allTableWrites()) return kept.value;
    if (age < staleMs && !kept.promise) {
      if (!kept.refreshing) {
        const requests = requestWrites;
        const revised = kept.revised;
        kept.refreshing = Promise.resolve().then(make).then((value) => {
          // Read before the change that was put into the kept answer meanwhile: it would undo it.
          if (kept.revised !== revised) { kept.refreshing = null; return null; }
          store(key, value, everyWrite ? requests : null);
          return { value };
        }, () => { kept.refreshing = null; return null; });
      }
      if (!wait) return kept.value;
      const remade = await kept.refreshing;
      if (remade) return remade.value;
    }
  }
  const requests = requestWrites;
  const pending = { requests, promise: null, started: Date.now() };
  pending.promise = Promise.resolve().then(make).then((value) => {
    store(key, value, everyWrite ? requests : null);
    return value;
  }, (error) => {
    if (entries.get(key) === pending) entries.delete(key);
    throw error;
  });
  entries.set(key, pending);
  return pending.promise;
}

// A refresh that a person's write overtook is not kept: it may be from before that write.
// `requests` null: an answer writes do not void (everyWrite false) — kept whatever was written meanwhile.
function store(key, value, requests) {
  if (requests !== null && requests !== requestWrites) return;
  entries.delete(key);
  entries.set(key, { value, at: Date.now(), requests: requests ?? requestWrites, tables: allTableWrites() });
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
}

/**
 * Put a known small change into the kept answers instead of dropping them: the next look has it at once,
 * and the whole answer is made again behind it. One still being made is dropped: it may be from before.
 */
export function reviseAnswers(prefix, change) {
  for (const [key, kept] of [...entries]) {
    if (!key.startsWith(prefix)) continue;
    if (kept.promise) { entries.delete(key); continue; }
    change(kept.value);
    kept.revised = (kept.revised || 0) + 1;
  }
}

/** Drop the kept answers whose key starts with `prefix`: the write that changed them says so itself. */
export function forgetAnswers(prefix) {
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
}
