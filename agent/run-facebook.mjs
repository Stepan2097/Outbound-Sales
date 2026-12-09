#!/usr/bin/env node
/**
 * Один пошук профілю Facebook (власник 01.12). Запускає воркер, коли в черзі порталу є пошук:
 *
 *   node agent/run-facebook.mjs --job <base64 {id, person}> --portal https://…
 *
 * Бере один із наших Facebook-профілів в Anty (той, що довше не шукав, не зайнятий іншим пошуком —
 * agent/lib/facebook-pool.mjs; воркер запускає до трьох пошуків одночасно), відкриває його
 * браузер, читає публічну сторінку LinkedIn людини й пошук людей у Facebook (agent/lib/facebook.mjs),
 * віддає кандидатів порталу й закриває браузер. Нічого не пише, нікого не додає, нічого не лайкає.
 * Профіль, на якому з'явилась перевірка чи обмеження, відпочиває 6 годин; не залогінений — пів години.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORTAL } from './lib/env.mjs';
import { Portal } from './lib/portal.mjs';
import { AntyApi } from './lib/anty-api.mjs';
import { cloudFromEnv } from './lib/anty-cloud.mjs';
import { facebookReady, keepFacebookSession, lookup } from './lib/facebook.mjs';
import { writeFileAtomicSync } from './lib/atomic-write.mjs';
import { busyProfiles, lockProfile, profileOrder } from './lib/facebook-pool.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNS = path.join(here, 'runs');
const COOLDOWN = path.join(RUNS, 'facebook-cooldown.json');
const USAGE = path.join(RUNS, 'facebook-usage.json');
/** Скільки чекати, поки звільниться профіль, зайнятий сусіднім пошуком чи щойно використаний. */
const WAIT_FREE_MS = 4 * 60_000;
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const log = (...a) => console.log(new Date().toISOString().replace('T', ' ').slice(0, 19), 'fb', ...a);

const job = JSON.parse(Buffer.from(String(arg('job', '')), 'base64').toString('utf8') || '{}');
const portal = new Portal(arg('portal', DEFAULT_PORTAL));
fs.mkdirSync(RUNS, { recursive: true });

const readCooldown = () => { try { return JSON.parse(fs.readFileSync(COOLDOWN, 'utf8')); } catch { return {}; } };
const rest = (id, ms) => { const all = readCooldown(); all[id] = Date.now() + ms; try { writeFileAtomicSync(COOLDOWN, JSON.stringify(all)); } catch { /* best effort */ } };
const readUsage = () => { try { return JSON.parse(fs.readFileSync(USAGE, 'utf8')); } catch { return {}; } };
const used = (id) => { const all = readUsage(); all[id] = Date.now(); try { writeFileAtomicSync(USAGE, JSON.stringify(all)); } catch { /* best effort */ } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Наступний вільний профіль під замком; чекає до WAIT_FREE_MS, якщо всі зайняті чи щойно шукали. */
async function takeProfile(profiles, tried) {
  const until = Date.now() + WAIT_FREE_MS;
  for (;;) {
    const left = profiles.filter((profile) => !tried.has(profile.id));
    const { pool, ready, wait } = profileOrder(left, { cooldown: readCooldown(), usage: readUsage(), busy: busyProfiles(RUNS) });
    if (!pool.length) return null;
    for (const profile of ready) {
      const release = lockProfile(RUNS, profile.id);
      if (release) { used(profile.id); return { profile, release }; }
    }
    if (Date.now() + Math.min(wait, 15_000) > until) return null;
    await sleep(Math.max(2_000, Math.min(wait, 15_000)));
  }
}

async function main() {
  if (!job.id || !job.person?.name) throw new Error('немає завдання');
  if (!process.env.WARMUP_ANTY_API) {
    await portal.facebookResult({ id: job.id, error: 'Пошук Facebook працює лише із серверною Anty (WARMUP_ANTY_API не задано).' });
    return;
  }
  const profiles = await portal.facebookProfiles();
  if (!profiles.length) {
    await portal.facebookResult({ id: job.id, error: 'В Anty немає жодного Facebook-профілю: постав профілю тег facebook чи початкову сторінку facebook.com.' });
    return;
  }
  if (!profileOrder(profiles, { cooldown: readCooldown() }).pool.length) {
    await portal.facebookResult({ id: job.id, error: 'Усі Facebook-профілі зараз відпочивають (перевірка, обмеження чи вихід з акаунта), спробуй пізніше.' });
    return;
  }
  const cloud = cloudFromEnv({ agentDir: here, log });
  const api = new AntyApi(process.env.WARMUP_ANTY_API, { cloud: cloud.enabled ? cloud : null, log });
  const why = [];
  const tried = new Set();
  for (;;) {
    const taken = await takeProfile(profiles, tried);
    if (!taken) break;
    const { profile, release } = taken;
    tried.add(profile.id);
    let session = null;
    let held = null;
    try {
      // Без проксі не шукаємо: 08.12 з IP сервера Facebook вилогінив fb 2, а 09.12 заблокував fb 1 і fb 2
      // («могло бути зламано»). Профіль без проксі AntyApi відкривати відмовляється.
      session = await api.open(profile.id, chromium);
      held = path.join(RUNS, `fb-open-${session.profile.id}.json`);
      writeFileAtomicSync(held, JSON.stringify({ profileId: session.profile.id, ownerToken: session.ownerToken, account: profile.name, jobId: job.id, at: new Date().toISOString() }));
      const page = session.context.pages()[0] || await session.context.newPage();
      // Профіль закривається з пушем сесії в хмару Anty: вилогінена сесія з сервера не має затерти
      // робочу на десктопі власника (08.12 «fb 2»), тож при невдачі повертаємо cookie, з якими відкрили.
      const restore = await keepFacebookSession(session.context);
      const problem = await facebookReady(page);
      if (problem) {
        await restore();
        why.push(`${profile.name}: ${problem}`);
        rest(profile.id, /перевірка/.test(problem) ? 6 * 3600_000 : 30 * 60_000);
        log(`${profile.name}: ${problem}`);
        continue;
      }
      const found = await lookup(page, job.person, { log });
      if (found.trouble) {
        why.push(`${profile.name}: ${found.trouble}`);
        rest(profile.id, /перевірка/.test(found.trouble) ? 6 * 3600_000 : 30 * 60_000);
        log(`${profile.name}: ${found.trouble}`);
        continue;
      }
      const answer = await portal.facebookResult({ id: job.id, profile: profile.name, linkedin: found.linkedin, candidates: found.candidates });
      log(`${profile.name}: ${found.candidates.length} кандидатів, портал ${answer.success ? 'прийняв' : `відмовив: ${answer.error}`}`);
      if (answer.success) return;
      why.push(`${profile.name}: портал не прийняв результат (${answer.error || answer.status})`);
    } catch (error) {
      why.push(`${profile.name}: ${error.message}`);
      log(`${profile.name}: ${error.message}`);
    } finally {
      try { await session?.close(); } catch (error) { log(`⚠️ ${profile.name}: браузер не закрився: ${error.message}`); }
      if (held && session) fs.rmSync(held, { force: true });
      release();
    }
  }
  if (!why.length) why.push('усі вільні профілі зайняті іншими пошуками');
  await portal.facebookResult({ id: job.id, error: `Facebook-профілі не відкрили пошук: ${why.join('; ')}`.slice(0, 300) });
}

main().then(() => process.exit(0)).catch(async (error) => {
  log(`❌ ${error.message}`);
  await portal.facebookResult({ id: job.id, error: `Агент упав: ${error.message}`.slice(0, 300) }).catch(() => {});
  process.exit(1);
});
