/**
 * "Is this account still signed in?" — the one question, asked without doing
 * anything else.
 *
 * It exists because of a gap in the schedule: the server hands out only
 * accounts whose health is `ok`, so the moment an account is marked
 * `needs_login` it stops being visited — and nothing ever notices that
 * somebody fixed it. This probe is what checks such an account without putting
 * it back in the rotation: it opens the profile, looks at the feed, and closes.
 * No requests, no likes, no messages, and the messenger is never opened.
 *
 * `settle` lives here rather than in `run-account.mjs` so that both the visit
 * and the probe read the same markers. Two copies of this judgement would
 * eventually disagree, and the disagreement would read as "the watcher says the
 * account is fine, the agent says it is not".
 */
import { REACTION_BUTTON } from './reactions.mjs';
import { passScreens } from './screen-step.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait for LinkedIn to settle, then say what we are looking at.
 *
 * Asking a fixed few seconds after `domcontentloaded` reads the wrong page: a
 * signed-in profile is sent to /login first and bounced back to the feed once
 * the session cookie checks out, so a snapshot taken mid-bounce reports a
 * healthy account as logged out. Poll for something conclusive instead: a real
 * password field, a checkpoint, or the feed.
 */
export async function settle(page, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const url = page.url();
    try {
      if (/\/checkpoint\//.test(url)) return { signedIn: false, url, reason: 'checkpoint' };
      // Read every marker in one pass and keep it: when this is wrong, the
      // question is always "which marker missed", and guessing that from a
      // screenshot after the browser has closed is how an afternoon goes.
      const seen = await page.evaluate((reaction) => ({
        loginForm: Boolean(document.querySelector('input#username, input[name="session_key"], input[name="session_password"]')),
        network: Boolean(document.querySelector('a[href*="/mynetwork"]')),
        post: Boolean(document.querySelector(reaction)),
        search: Boolean(document.querySelector('input[placeholder*="Search" i], input[placeholder*="Пошук" i], .search-global-typeahead__input')),
        text: (document.body?.innerText ?? '').length,
      }), REACTION_BUTTON);
      if (seen.loginForm) return { signedIn: false, url, reason: 'login form', seen };
      // The nav, the search box and a post each mean signed in on their own;
      // LinkedIn's class names are hashes, so no single one of them is safe to
      // depend on and `main` alone is on the logged-out page too.
      if (/\/feed/.test(url) && (seen.network || seen.post || seen.search)) {
        return { signedIn: true, url, reason: 'feed', seen };
      }
      last = seen;
    } catch {
      // The bounce navigated out from under the query. That is the very thing
      // being waited for, not a failure — look again on the next page.
    }
    await sleep(1500);
  }
  // Said after the whole wait, never instead of it: a live session is bounced
  // through /login first, so the page being a login page proves nothing until
  // the bounce has had its time. Afterwards it is the clearest thing we can
  // tell a person — "this account is logged out" rather than "timed out".
  const url = page.url();
  return {
    signedIn: false,
    url,
    reason: /\/(login|uas\/login|signup)/.test(url) ? 'сторінка входу' : 'timed out waiting for the feed',
    seen: last
  };
}

/** Signed in, but another LinkedIn page stands before the feed: the model's step, then the feed judged again. */
export async function pastScreens(page, state, decide) {
  const clicked = await passScreens(page, decide, { isDone: async () => /\/feed/.test(page.url()) });
  if (!clicked.length) return state;
  if (!/\/feed/.test(page.url())) await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { ...await settle(page), clicked };
}

/**
 * Open one profile in the runtime, look at the feed, close it.
 *
 * The browser is always closed, including when the look throws: a profile left
 * running is a profile the next visit is refused, and the account would then
 * look broken for a reason that has nothing to do with LinkedIn.
 */
export async function probeLogin({ api, chromium, profileRemoteId, timeoutMs = 40000, credentials = null, decide = null }) {
  const session = await api.open(profileRemoteId, chromium);
  try {
    const page = session.context.pages()[0] || await session.context.newPage();
    await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    let state = await settle(page, timeoutMs);
    // A parked account is opened by nobody else, so the saved password goes in here too.
    if (!state.signedIn && credentials && /login form|сторінка входу/.test(state.reason)) {
      if (await signInWithPassword(page, credentials).catch(() => false)) state = await settle(page, timeoutMs);
    }
    if (!state.signedIn && decide) state = await pastScreens(page, state, decide).catch(() => state);
    session.signedIn?.(state.signedIn);
    // Не ввійшли — що саме на екрані (власник 23.10: «чіткіше формулюй чому
    // заблокований, а краще скрін відправляй»): заголовок сторінки і знімок.
    if (!state.signedIn) {
      state.heading = await page.evaluate(() => {
        const line = [...document.querySelectorAll('h1, h2, main p')].map((el) => (el.innerText || '').trim()).find(Boolean);
        return line ? line.replace(/\s+/g, ' ').slice(0, 140) : null;
      }).catch(() => null);
      state.screenshot = await page.screenshot({ type: 'jpeg', quality: 70 }).catch(() => null);
      state.pageText = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 3000)).catch(() => '');
    }
    return { ...state, profile: session.profile?.name ?? null };
  } finally {
    await session.close().catch(() => {});
  }
}

/**
 * Чому акаунт не ввійшов — реченням для людини, а не технічним словом
 * («checkpoint», «login form»). Що саме сказав LinkedIn — заголовком сторінки.
 */
export function describeLoginState(state = {}) {
  const url = String(state.url || '');
  const heading = state.heading ? ` На екрані: «${state.heading}».` : '';
  const text = `${state.heading || ''} ${url}`;
  let why;
  if (/restrict|обмеж|suspend|заблок/i.test(text)) why = 'LinkedIn обмежив акаунт';
  else if (/\/checkpoint\/challenge|captcha|verification|підтверд|verify/i.test(text) || state.reason === 'checkpoint') why = 'LinkedIn просить підтвердити, що це ви (код на пошту, капча або перевірка безпеки)';
  else if (state.reason === 'login form') why = 'LinkedIn вийшов із сесії — на сторінці форма входу (пошта й пароль)';
  else if (state.reason === 'сторінка входу') why = 'LinkedIn відкриває сторінку входу замість стрічки — сесію скинуто';
  else if (/timed out/.test(String(state.reason))) why = 'стрічка не відкрилась за 40 с — LinkedIn або проксі не відповідає';
  else why = `LinkedIn не пустив у стрічку (${state.reason || 'невідомо чому'})`;
  return `${why}.${heading}`;
}

/**
 * Mark the sign-in form a person would see. LinkedIn's «Welcome back» page
 * (22.12, Susana Alvarez) holds two copies of the form, one under the other,
 * outside any <form>, with hashed ids and `type=button` — so it is found by what
 * is on top at the middle of the password field, and by the button's own words.
 */
export function markSignIn() {
  const onTop = (el) => {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return Boolean(hit && (hit === el || el.contains(hit)));
  };
  document.querySelectorAll('[data-sign-in]').forEach((el) => el.removeAttribute('data-sign-in'));
  const password = [...document.querySelectorAll('input[type="password"]')].find(onTop);
  if (!password) return null;
  const words = /^(sign in|log in|увійти|войти|iniciar sesión)$/i;
  const button = [...document.querySelectorAll('button')].find((el) =>
    onTop(el) && (el.type === 'submit' || words.test((el.innerText || '').trim())) && words.test((el.innerText || '').trim()));
  const user = [...document.querySelectorAll('input#username, input[name="session_key"], input[autocomplete~="username"]')].find(onTop);
  password.setAttribute('data-sign-in', 'password');
  button?.setAttribute('data-sign-in', 'button');
  user?.setAttribute('data-sign-in', 'user');
  return { button: Boolean(button), user: Boolean(user), userEmpty: Boolean(user && !user.value.trim()) };
}

/**
 * The sign-in page, filled from the account's saved login (власник 21.12:
 * «скрипт на сторінці логіну підставить пароль»). Only on linkedin.com and only
 * when a password field is on the screen: a checkpoint or a code is left as it
 * is. The password is asked for after the form is found, because the portal
 * counts every time it hands one out. It is typed, never logged. Returns true
 * when the form was submitted; the caller settles again and judges the result.
 */
export async function signInWithPassword(page, credentials, { leaveMs = 30000 } = {}) {
  const at = new URL(page.url());
  if (!/(^|\.)linkedin\.com$/.test(at.hostname) || !/\/(login|uas\/login)/.test(at.pathname)) return false;
  const form = await page.evaluate(markSignIn);
  if (!form) return false;
  const { login = null, password = null } = await credentials() ?? {};
  if (!password || (form.userEmpty && !login)) return false;
  if (form.userEmpty) await page.locator('[data-sign-in="user"]').pressSequentially(login, { delay: 60 });
  const field = page.locator('[data-sign-in="password"]');
  await field.fill('');
  try {
    await field.pressSequentially(password, { delay: 70 });
  } catch {
    // Playwright's own message can quote what was being typed.
    throw new Error('поле пароля не прийняло введення');
  }
  await sleep(600);
  if (form.button) await page.locator('[data-sign-in="button"]').click();
  else await field.press('Enter');
  // The form stays on the screen while LinkedIn answers; judged now, it would read as refused.
  const deadline = Date.now() + leaveMs;
  while (Date.now() < deadline && /\/(login|uas\/login)/.test(new URL(page.url()).pathname)) await sleep(500);
  return true;
}
