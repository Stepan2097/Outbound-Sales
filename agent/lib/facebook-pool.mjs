/**
 * Facebook-профілі для пошуку (власник 09.12: «щоб таких проблем було менше шукай одночасно з 3 акаунтів»).
 * Кожен пошук — на окремому профілі, профіль, що довше простояв, іде першим, і один профіль не шукає
 * частіше ніж раз на GAP: навантаження розходиться по всіх, а не лягає на один, який Facebook і блокує.
 * Зайнятість — замок-тека на профіль (mkdir ексклюзивний), тож паралельні пошуки не беруть той самий.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from './atomic-write.mjs';

export const PROFILE_GAP_MS = 2 * 60_000;
/** Замок, старший за це, лишився від упалого процесу. */
export const LOCK_STALE_MS = 15 * 60_000;

/** Черговість: не на відпочинку, давно не шукав — першим. `wait` — скільки чекати до найближчого вільного. */
export function profileOrder(profiles, { cooldown = {}, usage = {}, busy = new Set(), now = Date.now(), gap = PROFILE_GAP_MS } = {}) {
  const resting = (profile) => cooldown[profile.id] > now;
  const pool = profiles.filter((profile) => !resting(profile));
  const free = pool.filter((profile) => !busy.has(profile.id));
  const ready = free.filter((profile) => !(now - (usage[profile.id] || 0) < gap))
    .sort((a, b) => (usage[a.id] || 0) - (usage[b.id] || 0));
  const soonest = free.length ? Math.min(...free.map((profile) => (usage[profile.id] || 0) + gap)) - now : Infinity;
  return { pool, ready, wait: ready.length ? 0 : Math.max(0, soonest) };
}

const lockDir = (dir, id) => path.join(dir, `fb-lock-${String(id).replace(/[^\w-]/g, '_')}`);
const lockAt = (lock) => { try { return fs.statSync(lock).mtimeMs; } catch { return 0; } };

/** Профілі, які зараз тримають інші пошуки (замки, не старші за LOCK_STALE_MS). */
export function busyProfiles(dir, now = Date.now()) {
  const busy = new Set();
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.startsWith('fb-lock-')) continue;
    const lock = path.join(dir, name);
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')); } catch { /* власник ще пише */ }
    if (owner?.id && now - (Number(owner.at) || lockAt(lock)) < LOCK_STALE_MS) busy.add(owner.id);
  }
  return busy;
}

/** Взяти профіль; null — його вже тримає інший пошук. Повертає функцію, що відпускає. */
export function lockProfile(dir, id, now = Date.now()) {
  const lock = lockDir(dir, id);
  let at = 0;
  try { at = Number(JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')).at) || lockAt(lock); } catch { at = lockAt(lock); }
  if (at && now - at >= LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
  try {
    fs.mkdirSync(lock);
  } catch {
    return null;
  }
  writeFileAtomicSync(path.join(lock, 'owner.json'), JSON.stringify({ id, pid: process.pid, at: now }));
  return () => fs.rmSync(lock, { recursive: true, force: true });
}
