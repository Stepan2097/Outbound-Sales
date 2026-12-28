/**
 * Sending the replies somebody wrote on the Inbox screen.
 *
 * The portal owns no browser, so a reply written there is only asked for. It is
 * sent here, from the account's own session, after the day's actions and the
 * inbox read — the same visit, the same window, the same hands: opened by its
 * address, read for a moment, typed key by key, sent with the button, and
 * confirmed only when the message is on the page.
 *
 * **Three things this is careful about, because none of them can be undone.**
 *
 * 1. *A cancelled reply is not typed.* The plan was cut earlier; before every one
 *    the portal is asked `outbox.prepare`, and a person may have taken it back in
 *    between. A no — or "stop everything" because a warning arrived — ends it.
 * 2. *Nothing is sent that is not certain.* The field must be found exactly (a
 *    page with two is not guessed at), must hold exactly what was written, and
 *    the button must be live. Anything else is reported as not sent, the field is
 *    cleared so no half-typed draft sits in somebody's real messenger, and the
 *    person is told why.
 * 3. *Never twice.* Sent is reported only when the message is on the page, and a
 *    reply that went out but could not be reported is the dangerous case: the
 *    portal would hand it out again tomorrow. So the report is retried, the visit
 *    stops if it cannot be made, and — the second guard — a conversation whose
 *    last message is already ours with the very same words is not typed into again.
 *
 * What this cannot prove is that LinkedIn's composer behaves like the saved copy
 * of it (`agent/fixtures`). The hints are tried first and the structure after,
 * exactly as the reader does, and `how` says which one answered.
 */
import { VisitStopped, reportWithRetry, profileCard, profileSlug, relation, nameTokens } from './connections.mjs';
import { harvestThread, buildThread } from './inbox-dom.mjs';
import { settleThread } from './inbox.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

/** The text as it is compared: what the page shows is not what was typed, to the whitespace. */
export function flatText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Mark the composer and its send button on the page, or say why not.
 *
 * Runs in the page. Exactly one composer or none: a messenger overlay open on
 * top of the thread gives two, and typing into the wrong one sends words to the
 * wrong person.
 */
export function markComposer(scope = 'document') {
  // Every root: the document and every open shadow root under it. The marks are
  // cleared everywhere; the composer is looked for in the document on a
  // conversation page, and only inside shadow roots for the window LinkedIn
  // opens over a profile (15.10.2026: `#interop-outlet`) — so a bubble of some
  // other conversation never becomes a second candidate on a conversation page.
  const roots = [document];
  for (let at = 0; at < roots.length; at += 1) {
    for (const el of roots[at].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  const all = (selector, where) => where.flatMap((root) => [...root.querySelectorAll(selector)]);
  for (const old of all('[data-outbound-composer], [data-outbound-send]', roots)) {
    old.removeAttribute('data-outbound-composer');
    old.removeAttribute('data-outbound-send');
  }
  // The window over a profile: its shadow roots first; when none holds a field,
  // the document — the window as LinkedIn drew it before 15.10.
  const pick = (searched, label) => {
    for (const selector of [
      'form[class*="msg-form"] [contenteditable="true"][role="textbox"]',
      '[class*="msg-form__contenteditable"][contenteditable="true"]',
    ]) {
      const hits = all(selector, searched);
      if (hits.length) return { hits, how: `${label}class hint` };
    }
    return { hits: all('[contenteditable="true"][role="textbox"]', searched).filter((el) => el.closest('form')), how: `${label}structure` };
  };
  let { hits: found, how } = scope === 'overlay' ? pick(roots.slice(1), 'overlay ') : pick([document], '');
  if (scope === 'overlay' && !found.length) ({ hits: found, how } = pick([document], ''));
  if (found.length !== 1) return { ok: false, count: found.length, how };

  const composer = found[0];
  composer.setAttribute('data-outbound-composer', '1');
  const form = composer.closest('form') || composer.parentElement || document;
  let send = form.querySelector('button[class*="send-button"], button[type="submit"]');
  if (!send) {
    send = [...form.querySelectorAll('button')].find((button) =>
      /^(send|надіслати|відправити)$/i.test((button.getAttribute('aria-label') || button.textContent || '').trim()));
  }
  if (send) send.setAttribute('data-outbound-send', '1');
  return { ok: true, how, hasSend: Boolean(send) };
}

// The marked field and button may sit in a shadow root (the window over a
// profile), so these look through every open one.
function deepOne(selector) {
  const roots = [document];
  for (let at = 0; at < roots.length; at += 1) {
    const hit = roots[at].querySelector(selector);
    if (hit) return hit;
    for (const el of roots[at].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  return null;
}
const composerText = (page) => page.evaluate((find) => new Function(`return (${find})`)()('[data-outbound-composer]')?.innerText ?? '', deepOne.toString());
const composerFocused = (page) => page.evaluate((find) => {
  const composer = new Function(`return (${find})`)()('[data-outbound-composer]');
  // Focus inside a shadow root shows on the document as its host: follow it down.
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return Boolean(composer) && (active === composer || composer.contains(active));
}, deepOne.toString());
const sendIsLive = (page) => page.evaluate((find) => {
  const button = new Function(`return (${find})`)()('[data-outbound-send]');
  return Boolean(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
}, deepOne.toString());

/** Press where the element is, the way every other click in this folder does. */
async function pressOn(page, handle, pace) {
  await handle.scrollIntoViewIfNeeded().catch(() => {});
  const box = await handle.boundingBox().catch(() => null);
  if (!box) { await handle.click({ timeout: 8000 }); return; }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
  await sleep(rand(150, 400) * pace);
  await page.mouse.down(); await sleep(rand(40, 110) * pace); await page.mouse.up();
}

/**
 * A line cut into the runs it is typed in, 14 to 48 characters each — by
 * characters and not by code units. A run that ends between the two halves of an
 * emoji is typed as two broken halves, or not at all, and a reply that loses its
 * ending is exactly what is checked for after typing and refused.
 */
export function chunkLine(line, pick = () => rand(14, 48)) {
  const characters = Array.from(line);
  const chunks = [];
  for (let from = 0; from < characters.length;) {
    const size = Math.max(1, Math.round(pick()));
    chunks.push(characters.slice(from, from + size).join(''));
    from += size;
  }
  return chunks;
}

/** Type it as a person would: in runs, with pauses between them, a new line being Shift+Enter. */
async function typeOut(page, text, pace) {
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at += 1) {
    const chunks = chunkLine(lines[at]);
    for (let index = 0; index < chunks.length; index += 1) {
      await page.keyboard.type(chunks[index], { delay: Math.max(1, rand(35, 95) * pace) });
      if (index + 1 < chunks.length) await sleep(rand(80, 380) * pace);
    }
    if (at + 1 < lines.length) {
      await page.keyboard.press('Shift+Enter');
      await sleep(rand(150, 500) * pace);
    }
  }
}

/** Empty the field, so a reply that did not go does not wait in a real messenger as a draft. */
async function clearComposer(page) {
  try {
    const field = await page.$('[data-outbound-composer]');
    if (!field) return;
    if (!(await composerText(page)).trim()) return;
    await field.click({ timeout: 4000 });
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+A`);
    await page.keyboard.press('Backspace');
  } catch { /* the page is going away anyway */ }
}

/** «Повідомлення» on a profile: the short label, which names nobody, or a long one that names this person. */
const MESSAGE = /^(message|повідомлення|написати|сообщение|написать)$/i;
const MESSAGE_LONG = /^(message|надіслати повідомлення|написати|отправить сообщение|написать)\s+.+/i;

/**
 * Whose conversation windows are open over the page; and mark the close button
 * of the first one that is not this person's.
 *
 * Runs in the page. LinkedIn reopens the windows of the last visit by itself,
 * and late: on 28.12.2026 the window of the person written to an hour earlier
 * was not there before «Message» was pressed and stood beside the new one after.
 * Had it come alone, one field would have been found, in somebody else's
 * conversation. So a window is told by the name on it (header, recipient, card;
 * never the messages), and one without a readable header is nobody's.
 * `names` is a list of token lists: any of them, whole, is this person.
 */
export function inspectWindows(names = []) {
  const roots = [document];
  for (let at = 0; at < roots.length; at += 1) {
    for (const el of roots[at].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  for (const root of roots) for (const old of root.querySelectorAll('[data-outbound-close]')) old.removeAttribute('data-outbound-close');
  const FIELD = '[contenteditable="true"][role="textbox"]';
  const HEADER = 'header, [class*="bubble-header"]';
  const MESSAGES = '[class*="message-list__event"], [class*="event-listitem"], [class*="message-list-content"] > li, form';
  const CLOSE = /^(close (your )?(draft )?(conversation|message)|закрити (вашу |свою )?(чернетку |розмову|бесіду|повідомлення))/i;
  const label = (button) => (button.getAttribute('aria-label') || button.textContent || '').replace(/\s+/g, ' ').trim();
  const words = (box) => {
    const found = [];
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest(MESSAGES)) found.push(walker.currentNode.data);
    return new Set(found.join(' ').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u));
  };
  const out = { fields: 0, ours: 0, others: 0, marked: false, seen: [] };
  for (const root of roots) {
    for (const field of root.querySelectorAll(FIELD)) {
      if (!field.closest('form')) continue;
      out.fields += 1;
      let box = field.parentElement;
      while (box && !box.querySelector(HEADER)) box = box.parentElement;
      if (!box || box === document.body || box.querySelectorAll(FIELD).length > 1) { out.others += 1; continue; }
      const on = words(box);
      if (names.some((tokens) => tokens.length && tokens.every((token) => on.has(token)))) { out.ours += 1; continue; }
      out.others += 1;
      const buttons = [...box.querySelectorAll('button')].filter((button) => button.closest(HEADER));
      const close = buttons.filter((button) => CLOSE.test(label(button)) || button.querySelector('[data-test-icon^="close"]'));
      if (close.length === 1 && !out.marked) { close[0].setAttribute('data-outbound-close', '1'); out.marked = true; }
      // What the header offers, cut short: the next fix is made from this.
      if (close.length !== 1) out.seen.push(...buttons.slice(0, 6).map((button) => label(button).split(' ').slice(0, 3).join(' ')));
    }
  }
  return out;
}

/** Close everybody else's window, one by one, as a person would, and say what is left. What stays open is refused by the caller. */
async function closeOthers(page, names, { guard, pace, log }) {
  let now = await page.evaluate(inspectWindows, names);
  for (let i = 0; now.others > 0 && i < 5; i += 1) {
    if (!now.marked) { log(`  відкрите чуже вікно розмови, а кнопки «Закрити» не знайшов: ${JSON.stringify(now.seen)}`); break; }
    const before = now.others;
    await guard();
    await pressOn(page, await page.$('[data-outbound-close]'), pace);
    const until = Date.now() + Math.max(1000, 5000 * pace);
    while (now.others >= before && Date.now() < until) {
      await sleep(Math.max(50, 300 * pace));
      now = await page.evaluate(inspectWindows, names);
    }
    if (now.others >= before) { log('  чуже вікно розмови не закрилось'); break; }
    log('  закрив чуже вікно розмови');
    await sleep(rand(500, 1200) * pace);
    now = await page.evaluate(inspectWindows, names);
  }
  return now;
}

/**
 * Open the person's profile and, from its header, the conversation with them.
 *
 * Only the header of this person's own profile (`profileCard`, the same anchor
 * the invitations use), never a «Повідомлення» on somebody in the asides; only
 * when LinkedIn says we are connected (first degree) — a Message to anybody else
 * is an InMail, which is a paid product and not a first message; and only when
 * the conversation it opens has exactly one composer, which `markComposer`
 * checks afterwards like for any reply.
 */
async function openFromProfile(page, reply, { origin, guard, pace, shot = async () => {}, log = () => {} }) {
  const slug = profileSlug(reply.linkedin);
  if (!slug) return { fail: 'немає посилання на профіль' };
  const response = await page.goto(`${origin}/in/${encodeURIComponent(slug)}/`, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await sleep(rand(1800, 3500) * pace);
  await guard();
  if (response?.status() === 404 || /^\/404\/?$/.test(new URL(page.url()).pathname)) return { fail: 'профілю більше немає' };
  // By the path alone: where the page landed is LinkedIn's own address, and what
  // matters is whose profile it is.
  const landed = decodeURIComponent(new URL(page.url()).pathname.match(/^\/in\/([^/]+)\/?$/)?.[1] ?? '').toLowerCase();
  if (landed !== slug) return { fail: 'LinkedIn відкрив не цей профіль' };

  const card = await profileCard(page, reply.name || '', slug);
  if (!card) return { fail: 'не знайшов шапку профілю цієї людини' };
  if (await relation(card) !== 'accepted') return { fail: 'LinkedIn не показує цю людину у ваших контактах (1-й ступінь) — перше повідомлення не надсилав' };

  let control = null;
  const tokens = nameTokens(reply.name || '');
  for (const role of ['button', 'link']) {
    const found = card.getByRole(role, { name: MESSAGE });
    for (let i = 0; !control && i < await found.count(); i += 1) {
      if (await found.nth(i).isVisible()) control = found.nth(i);
    }
    if (control) break;
    const long = card.getByRole(role, { name: MESSAGE_LONG });
    for (let i = 0; !control && tokens.length && i < await long.count(); i += 1) {
      const label = ((await long.nth(i).getAttribute('aria-label')) || (await long.nth(i).innerText()))
        .normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
      if (tokens.every((token) => label.includes(token)) && await long.nth(i).isVisible()) control = long.nth(i);
    }
    if (control) break;
  }
  if (!control) return { fail: 'у шапці профілю немає кнопки «Повідомлення»' };

  await sleep(rand(600, 1500) * pace);
  await guard();
  // The windows LinkedIn reopened from the last visit come a few seconds after
  // the page. Those already here are closed first: one can lie over the button.
  const heading = await card.locator('h1, h2').first().innerText({ timeout: 2000 }).catch(() => '');
  const names = [nameTokens(reply.name || ''), nameTokens(heading)].filter((list) => list.length);
  await sleep(rand(2500, 4500) * pace);
  await closeOthers(page, [], { guard, pace, log });
  await pressOn(page, control, pace);
  // The conversation opens over the page a moment later, not at once — and what
  // is waited for is this person's own window, not just a new field.
  const deadline = Date.now() + Math.max(2000, 12_000 * pace);
  let opened = false;
  while (!opened && Date.now() < deadline) {
    await sleep(Math.max(50, 500 * pace));
    opened = (await page.evaluate(inspectWindows, names)).ours > 0;
  }
  await guard();
  if (!opened) {
    // 15.10: the window LinkedIn opened was on screen, yet no field counted. What
    // the page holds at that moment — fields in the document and inside shadow
    // roots, the address — goes to the log and a screenshot, so the next fix is
    // made from evidence rather than from a guess. Nothing here types or sends.
    const seen = await page.evaluate(() => {
      const fields = [];
      const walk = (root, depth) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.matches('[contenteditable], textarea')) fields.push(`${depth ? `shadow${depth}:` : ''}${el.tagName.toLowerCase()}[ce=${el.getAttribute('contenteditable')}][role=${el.getAttribute('role')}]${el.closest('form') ? ' in form' : ''}`);
          if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
        }
      };
      walk(document, 0);
      return { url: location.pathname, fields: fields.slice(0, 8) };
    }).catch(() => null);
    log(`  діагностика: ${JSON.stringify(seen)}`);
    await shot(page, 'first-message-not-open').catch(() => {});
    return { fail: 'натиснув «Повідомлення», але розмова не відкрилась' };
  }
  await closeOthers(page, names, { guard, pace, log });
  return { names, harvest: await page.evaluate(harvestThread, 'overlay').catch(() => ({ items: [] })) };
}

/** How many times these words stand in the conversation as it is drawn. */
function timesSaid(harvest, snippet) {
  return (harvest?.items ?? []).filter((item) => {
    const said = item.paragraphs?.length ? item.paragraphs.join(' ') : (item.text ?? '');
    return flatText(said).includes(snippet);
  }).length;
}

const snippetOf = (text) => flatText(text).slice(0, 60);

/**
 * Send each reply in the plan, one conversation at a time.
 *
 * Returns what happened to each — `sent`, `failed` or `skipped` — and never
 * throws for a reply that did not go: that is one reply's failure, reported on
 * the page for the person who wrote it. A warning on the page, or a report the
 * portal would not take, stops the visit (`VisitStopped`), as everywhere else.
 */
export async function sendReplies(page, {
  portal,
  items = [],
  self,
  guard = async () => {},
  log = () => {},
  shot = async () => {},
  nowMs = Date.now(),
  origin = 'https://www.linkedin.com',
  pace = 1,
  // How long to wait for the sent message to show up in the conversation, and
  // how long between two tries at a report. Parameters with one real value each,
  // so the failures can be run in seconds against a saved page; a live run
  // leaves them alone.
  confirmMs = 20_000,
  retryWait = sleep,
} = {}) {
  const result = { sent: 0, failed: 0, skipped: 0, notes: [] };
  const fail = async (item, reason) => {
    result.failed += 1;
    result.notes.push(`${item.threadKey}: ${reason}`);
    log(`  ⚠️ відповідь не пішла (${item.name ?? item.threadKey}): ${reason}`);
    await clearComposer(page);
    await reportWithRetry(() => portal.outboxFailed(item.id, reason), { sleep: retryWait, attempts: 3 });
  };

  for (const item of items) {
    await guard();
    const who = item.name ?? item.threadKey;

    const prepared = await reportWithRetry(() => portal.outboxPrepare(item.id), { sleep: retryWait, attempts: 3 });
    if (prepared.stopAll) throw new VisitStopped('Server stopped this account');
    if (!prepared.allowed || !prepared.reply) {
      result.skipped += 1;
      result.notes.push(`${item.threadKey}: пропущено — ${prepared.reason ?? 'не дозволено'}`);
      log(`  ↷ відповідь для ${who} пропущена: ${prepared.reason ?? 'не дозволено'}`);
      // The day's limit ends the lot; a cancelled one is only itself.
      if (prepared.reason === 'limit') break;
      continue;
    }
    // What is typed is what the portal says now, not what the plan said earlier.
    const { text, threadKey } = prepared.reply;
    const first = prepared.reply.kind === 'first';

    try {
      let harvestBefore;
      let names = [];
      if (first) {
        // The first message to somebody who accepted: there is no conversation
        // yet to open by its address, so it is opened from their profile.
        const opened = await openFromProfile(page, { ...prepared.reply, name: prepared.reply.name ?? item.name }, { origin, guard, pace, shot, log });
        if (opened.fail) { await fail(item, opened.fail); continue; }
        harvestBefore = opened.harvest;
        names = opened.names;
      } else {
        await page.goto(`${origin}/messaging/thread/${encodeURIComponent(threadKey)}/`,
          { waitUntil: 'domcontentloaded', timeout: 45_000 });
        await guard();
        const settled = await settleThread(page, { threadKey }, { pace });
        await guard();
        if (!settled.ok) { await fail(item, 'розмова не відкрилась'); continue; }
        harvestBefore = settled.harvest;
      }

      // The second guard against sending the same words twice.
      const before = buildThread({ threadKey, harvest: harvestBefore, self, nowMs });
      const last = before.payload?.messages?.at(-1);
      if (last && last.direction === 'out' && flatText(last.body) === flatText(text)) {
        await fail(item, 'такі самі слова вже стоять останніми в розмові від цього акаунта — вдруге не надсилав; перевірте розмову');
        continue;
      }

      await sleep(rand(2500, 6000) * pace);   // reading what they wrote
      const scope = first ? 'overlay' : 'document';
      // A window may have come while the page was being read.
      if (first) await closeOthers(page, names, { guard, pace, log });
      const marked = await page.evaluate(markComposer, scope);
      if (first && marked.ok) {
        const windows = await page.evaluate(inspectWindows, names);
        if (windows.ours !== 1 || windows.others) { await fail(item, 'відкрите вікно розмови не цієї людини, нічого не набирав'); continue; }
      }
      if (!marked.ok) {
        await fail(item, marked.count > 1
          ? `на сторінці ${marked.count} полів для повідомлення — не знаю, у яке писати`
          : 'не знайшов поле для повідомлення');
        continue;
      }
      if (!marked.hasSend) { await fail(item, 'не знайшов кнопку «Надіслати»'); continue; }
      await guard();

      const field = await page.$('[data-outbound-composer]');
      await pressOn(page, field, pace);
      await sleep(rand(400, 1100) * pace);
      // Keys go to whatever has the cursor. A click at the spot the field was
      // measured at can land beside it when the page shifted in between (an
      // image arriving above it), and typing then would go nowhere — or, worse,
      // into something else. So: once more, by the element itself, and if the
      // cursor is still not in the field, nothing is typed.
      if (!await composerFocused(page)) {
        await field.click({ timeout: 4000 }).catch(() => {});
        await sleep(rand(200, 500) * pace);
      }
      if (!await composerFocused(page)) { await fail(item, 'не вдалось поставити курсор у поле — нічого не набирав'); continue; }
      await typeOut(page, text, pace);
      await sleep(rand(700, 1800) * pace);
      await guard();

      const typed = await composerText(page);
      if (flatText(typed) !== flatText(text)) {
        await fail(item, `у полі після набору не те, що написано (є: «${typed.replace(/\s+/g, ' ').trim().slice(0, 80)}») — нічого не надсилав`);
        continue;
      }
      let live = false;
      for (let tries = 0; tries < 8 && !live; tries += 1) {
        live = await sendIsLive(page);
        if (!live) await sleep(Math.max(50, 500 * pace));
      }
      if (!live) { await fail(item, 'кнопка «Надіслати» не стала активною — нічого не надсилав'); continue; }

      const snippet = snippetOf(text);
      const said = timesSaid(await page.evaluate(harvestThread, scope), snippet);
      await shot(page, '7-reply-typed');
      await pressOn(page, await page.$('[data-outbound-send]'), pace);

      // Sent means seen: the message is in the conversation, one more time than
      // before. The field emptying is not enough — it empties on a failure too.
      let seen = null;
      const deadline = Date.now() + confirmMs;
      while (Date.now() < deadline) {
        await sleep(Math.max(50, 1000 * pace));
        const harvest = await page.evaluate(harvestThread, scope).catch(() => null);
        if (harvest && timesSaid(harvest, snippet) > said) { seen = harvest; break; }
      }
      if (!seen) {
        await fail(item, 'натиснув «Надіслати», але повідомлення в розмові не з’явилось — невідомо, чи пішло; перевірте розмову й не надсилайте вдруге');
        continue;
      }

      // The one report that must not be lost: a reply that went out and is not
      // recorded is handed out again tomorrow.
      const answer = await reportWithRetry(() => portal.outboxSent(item.id), { sleep: retryWait, attempts: 3 });
      if (!answer.success) throw new VisitStopped(`Reply report refused: ${answer.error}`);
      result.sent += 1;
      log(`  ✉️ ${first ? 'перше повідомлення' : 'відповідь'} надіслано: ${who}`);

      // And the conversation as it is now, through the ordinary door, so the
      // message the portal shows is LinkedIn's own and not a copy of what was typed.
      // A first message has no conversation key yet; the next inbox read finds it.
      if (!first) {
        const built = buildThread({ threadKey, harvest: seen, self, nowMs: Date.now() });
        if (!built.skip) await portal.inboxThread(built.payload).catch(() => {});
      }
    } catch (error) {
      if (error instanceof VisitStopped) throw error;
      // Whatever happened after the typing began, it is not known to have sent.
      await fail(item, `збій під час відправки: ${error.message}`);
    }

    await sleep(rand(20_000, 60_000) * pace);
  }
  return result;
}
