/**
 * Reading LinkedIn's messenger, deliberately split in two.
 *
 * The half that runs inside the page (`harvest*`) only **collects**: hrefs,
 * alt texts, `time` elements and lines of text, exactly as LinkedIn wrote them.
 * The half that runs in node (`conversationRow`, `buildThread`, `parseStamp`)
 * only **decides**: who sent what, when, and what a message's stable id is.
 *
 * The split is the whole reason any of this can be trusted without a session.
 * A live run is not ours to spend — these are real accounts, an unscheduled
 * visit is a signal to LinkedIn, and the session window is four hours a day —
 * so the deciding half is a pure function over plain data and is tested with
 * nothing but node, and the collecting half is run against saved fixtures in a
 * local page that has never heard of linkedin.com. See `inbox-dom.test.mjs`.
 *
 * The collecting functions are handed to `page.evaluate`, which serialises them
 * to source and re-creates them inside the page. Nothing outside the function
 * body survives that trip: no imports, no module constants, no shared helpers.
 * So each one repeats its own two-line helpers. That is not an accident and it
 * is not worth "fixing" — the first refactor that hoists them out is also the
 * first run that reads zero threads.
 *
 * What it reads and what it refuses to read: LinkedIn's class names are hashes
 * (`_5dfaadcf _11c561b9 …`) and rotate, the same lesson `settle()` and the like
 * button already record. So the anchors are the spine — a conversation *is* a
 * link to `/messaging/thread/<id>`, an author *is* a link to `/in/<slug>` — and
 * class names are only ever a hint that is tried first and survived without.
 */
import { createHash } from 'node:crypto';

// ── inside the page ────────────────────────────────────────────────────────

/**
 * The conversation list — by its links where they exist, by its shape where
 * they do not.
 *
 * Runs in the page. Returns raw strings only; `conversationRow()` below turns
 * them into something with a name and a date.
 *
 * A link was the whole spine of this file: a conversation *was* an anchor to
 * `/messaging/thread/<id>`, and the id out of that href was the one thing
 * LinkedIn could not rename without breaking its own router. On 08.10.2026 it
 * renamed it anyway — by removing it. A live messenger now has **no**
 * `/messaging/thread/` anchors at all: rows are `li` elements with a `tabindex`
 * and a click handler, the id is nowhere in the DOM, and the sweep read zero
 * conversations off a page carrying twenty-three timestamps.
 *
 * So there is a second way to see a row, used only when the first finds
 * nothing: an `li` that holds a `time` and an `img[alt]` and no `li` of its
 * own. That is the shape of a conversation card and not much else on the page,
 * and both parts are there for the screen reader rather than the layout. Such a
 * row carries no key — it is marked with `data-outbound-row` so the sweep can
 * click the same element it read, and the thread id is taken from the address
 * bar once the click lands.
 *
 * The anchor path is kept first and unchanged: if the links come back, nothing
 * about this changes with them.
 */
export const ROW_MARK = 'data-outbound-row';

export function harvestConversations() {
  const flat = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const notes = [];

  // Counted whether or not anything is found, because this is what makes a
  // zero readable. A messaging page carrying nine timestamps and no links to
  // conversations is not an empty inbox — it is a list that stopped being
  // links, and somebody has to be told. An inbox that is genuinely empty has
  // no timestamps on it either.
  const times = document.querySelectorAll('time').length;
  const chars = (document.body?.innerText ?? '').length;

  // 21.12 (таск 2d65d058): у новій розмітці LinkedIn (акаунт Mary) немає ні li, ні <time>: рядок це
  // [role=listitem] з кнопкою, аватаркою у figure і часом простим текстом («11:18», «20 груд.», «Сб»).
  const STAMP = /^(?:\d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?|\d{1,2}\s+[a-zа-яіїєґ]{3,9}\.?(?:\s+\d{4})?|[a-zа-яіїєґ]{3,9}\s+\d{1,2}(?:,\s*\d{4})?|yesterday|вчора|mon|tue|wed|thu|fri|sat|sun|пн|вт|ср|чт|пт|сб|нд)$/i;
  const timeLeaf = (card) => [...card.querySelectorAll('span, p, div')]
    .find((el) => !el.children.length && STAMP.test(flat(el))) ?? null;
  const roleCards = () => [...document.querySelectorAll('[role="listitem"]')].filter((el) =>
    !el.querySelector('[role="listitem"]') && el.querySelector('[role="button"][tabindex]')
    && el.querySelector('img[alt]') && timeLeaf(el)
    && !el.querySelector('a[href*="/messaging/thread/"]')
    && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));

  /** The strings one card gives up, however the card was found. */
  const describe = (card, order) => ({
    // The avatar's alt text is the participant's name in every build so far,
    // and it is written for screen readers rather than for layout, which is
    // why it survives redesigns that move every visible element.
    alts: [...card.querySelectorAll('img[alt]')]
      .map((img) => (img.getAttribute('alt') || '').trim())
      .filter(Boolean),
    slugs: [...card.querySelectorAll('a[href*="/in/"]')]
      .map((el) => ((el.getAttribute('href') || el.href || '').match(/\/in\/([^/?#]+)/) || [])[1])
      .filter(Boolean),
    // innerText keeps the card's line breaks, which is what separates the
    // name from the snippet. A card rendered as one line falls back to the
    // middot LinkedIn uses to join them.
    lines: ((card.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean).length > 1
      ? (card.innerText || '').split('\n')
      : flat(card).split('·')
    ).map((s) => s.trim()).filter(Boolean).slice(0, 8),
    stampIso: card.querySelector('time')?.getAttribute('datetime') ?? null,
    stampText: flat(card.querySelector('time')) || flat(timeLeaf(card)) || null,
    order,
  });

  const anchors = [...document.querySelectorAll('a[href*="/messaging/thread/"]')];
  // 21.12 (таск 2d65d058): у Mary рядки списку без посилань, але відкрита розмова дає одне посилання
  // на сторінці. Через нього список читався як «з посиланнями», і з дня на день бралась одна розмова
  // з усіх. Одне посилання на один ключ при кількох рядках списку означає список без посилань.
  const threadKeysOnPage = new Set(anchors
    .map((a) => ((a.getAttribute('href') || a.href || '').match(/\/messaging\/thread\/([^/?#]+)/) || [])[1])
    .filter((key) => key && !/^(new|compose)$/i.test(key)));
  const listCards = () => [...document.querySelectorAll('li')].filter((li) =>
    li.querySelector('time') && li.querySelector('img[alt]') && !li.querySelector('li')
    && !li.querySelector('a[href*="/messaging/thread/"]')
    && (li.offsetWidth || li.offsetHeight || li.getClientRects().length));
  const rowCards = () => { const li = listCards(); if (li.length >= 2) return li; const role = roleCards(); return role.length > li.length ? role : li; };
  const openThreadOnly = threadKeysOnPage.size <= 1 && rowCards().length >= 2;
  if (!anchors.length || openThreadOnly) {
    document.querySelectorAll(`[${'data-outbound-row'}]`).forEach((node) => node.removeAttribute('data-outbound-row'));
    const cards = rowCards();
    if (openThreadOnly) notes.push(`на сторінці лише посилання відкритої розмови, а рядків списку ${cards.length}: читаю список без посилань`);
    if (!cards.length) {
      notes.push(`жодного посилання на /messaging/thread/ (${location.pathname}, ${chars} символів тексту, ${times} міток часу)`);
      return { rows: [], notes, chars, times, url: location.href };
    }
    notes.push(`список без посилань: беру ${cards.length} рядків за часом і аватаркою (${location.pathname})`);
    const rows = cards.map((card, index) => {
      (card.matches('[role="listitem"]') ? (card.querySelector('[role="button"][tabindex]') ?? card) : card).setAttribute('data-outbound-row', String(index));
      // No key until the click lands: the id lives only in the address bar.
      return { threadKey: null, rowMark: index, href: null, ...describe(card, index) };
    });
    return { rows, notes, chars, times, url: location.href };
  }

  /**
   * The card this link belongs to: climb while the subtree still holds exactly
   * one thread link, and stop at the list item. One more level and the "card"
   * is the whole list, which is how a reader starts attributing the second
   * person's name to the first person's conversation.
   */
  const cardOf = (a) => {
    let node = a;
    let best = a;
    for (let i = 0; i < 6 && node; i += 1) {
      if (node.querySelectorAll('a[href*="/messaging/thread/"]').length > 1) break;
      best = node;
      if (node.tagName === 'LI') break;
      node = node.parentElement;
    }
    return best;
  };

  const rows = [];
  const seen = new Set();
  for (const a of anchors) {
    // getAttribute, not .href: in a page loaded from a data: URL (which is how
    // the fixtures are tested) .href does not resolve to an absolute URL, and
    // the regex below has to match both shapes anyway.
    const href = a.getAttribute('href') || a.href || '';
    const raw = (href.match(/\/messaging\/thread\/([^/?#]+)/) || [])[1];
    if (!raw) continue;
    let threadKey = raw;
    try { threadKey = decodeURIComponent(raw); } catch { /* a key we cannot decode is still a key */ }
    // `/messaging/thread/new/` is the composer, not a conversation.
    if (/^(new|compose)$/i.test(threadKey)) continue;
    if (seen.has(threadKey)) continue;
    seen.add(threadKey);

    const card = cardOf(a);
    rows.push({ threadKey, href, rowMark: null, ...describe(card, rows.length) });
  }

  // 21.12 (таск 2d65d058): у Mary список з кількох розмов, а читається одна, і не через рядки li.
  // Будову сторінки кажемо числами й назвами тегів, без жодного імені чи тексту, щоб знайти рядок.
  if (rows.length === 1) {
    const avatars = [...document.querySelectorAll('img[alt]')].filter((img) => (img.offsetWidth || img.getClientRects().length));
    const shape = (el) => el ? `${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''}${el.hasAttribute('tabindex') ? '[tabindex]' : ''}` : '-';
    const chain = (img) => { const out = []; let node = img.parentElement; for (let i = 0; i < 7 && node; i += 1) { out.push(shape(node)); node = node.parentElement; } return out.join('<'); };
    notes.push(`будова: li ${document.querySelectorAll('li').length}, li з time ${[...document.querySelectorAll('li')].filter((li) => li.querySelector('time')).length}, li з img[alt] ${[...document.querySelectorAll('li')].filter((li) => li.querySelector('img[alt]')).length}, time ${times}, role=listitem ${document.querySelectorAll('[role="listitem"]').length}, видимих аватарок ${avatars.length}`);
    for (const img of avatars.slice(0, 4)) notes.push(`аватарка: ${chain(img)}`);
  }

  if (!rows.length) notes.push(`знайшов ${anchors.length} посилань, але жодного ключа розмови в них`);
  return { rows, notes, chars, times, url: location.href };
}

/**
 * One conversation's messages, as they sit in the page.
 *
 * Runs in the page. Two things here are worth knowing before changing it.
 *
 * First, LinkedIn groups consecutive messages from one sender under a single
 * header: the second and third bubbles carry no name, no avatar and no profile
 * link at all. A reader that demands an author per item silently drops most of
 * a conversation. So the author is reported as `null` where it is missing and
 * carried forward in `buildThread()`, where it can be tested.
 *
 * Second, the messenger renders the conversation *list* on the same page. Both
 * are lists of items with timestamps, and the list is usually the longer one,
 * so any "find the biggest list" heuristic finds the wrong one. The guard is
 * structural: a message list contains no links to other conversations.
 */
export function harvestThread(scope = 'document') {
  const flat = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const notes = [];
  // The message window LinkedIn opens over a profile (a first message) lives in
  // a shadow root (`#interop-outlet`, 15.10.2026), out of reach of a query on
  // the document — and the profile around it is full of lists that would pass
  // for a conversation. Asked for the overlay, the search stays inside the
  // shadow root that holds a message form; a conversation page is read as before.
  let root = document;
  if (scope === 'overlay') {
    const stack = [document];
    root = null;
    while (stack.length && !root) {
      const here = stack.shift();
      for (const el of here.querySelectorAll('*')) {
        if (!el.shadowRoot) continue;
        if (el.shadowRoot.querySelector('form [contenteditable="true"][role="textbox"]')) { root = el.shadowRoot; break; }
        stack.push(el.shadowRoot);
      }
    }
    // The window as LinkedIn drew it before: in the document itself.
    if (!root) root = document;
  }

  // Tried in order. The class hints are LinkedIn's own semantic names, which
  // have outlived several redesigns of the feed; the substring match means a
  // rename to `msg-s-message-list__event--v2` still lands. When they go, the
  // structural pass below still works, and `how` says which one answered — a
  // run that quietly changes strategy is a run that has started to rot.
  let how = 'class hint';
  let items = [...root.querySelectorAll(
    'li[class*="message-list__event"], li[class*="event-listitem"], li[class*="msg-s-message-list"]',
  )];

  if (!items.length) {
    how = 'structure';
    let best = [];
    for (const list of root.querySelectorAll('ul, ol, [role="list"]')) {
      // The conversation list. Not this one. Nor a menu (21.12, таск 2d65d058: in Mary's markup the
      // only ul on the page is the navigation, and its first item was read as message #0).
      // In the new markup (знімок Mary 21.12) the conversation list re-renders after a click and
      // loses its marks; its rows are still told apart by their own [role=button] wrapper, which
      // no message has.
      if (list.querySelector('a[href*="/messaging/thread/"], [data-outbound-row], [role="button"][tabindex]') || list.closest('nav, header')) continue;
      // Messages and the day separators between them («Сьогодні», «20 груд.»: an <hr> and a date).
      const own = list.matches('[role="list"]')
        ? [...list.querySelectorAll('[role="listitem"], :scope > div > div:has(> hr), :scope > div:has(> hr)')].filter((el) => el.parentElement.closest('[role="list"]') === list)
        : [...list.children];
      const kids = own.filter((li) => li.querySelector('p, time') || flat(li).length > 20);
      if (kids.length > best.length) best = kids;
    }
    items = best;
  }

  if (!items.length) {
    notes.push(`жодного повідомлення на ${location.pathname} (${(document.body?.innerText ?? '').length} символів тексту)`);
    return { items: [], header: [], how, notes, url: location.href, chars: (document.body?.innerText ?? '').length };
  }

  const STAMP = /^(?:\d{1,2}:\d{2}(?:\s?[ap]\.?\s?m\.?)?)$/i;
  const timeLeaf = (el) => [...el.querySelectorAll('span, div, p')].find((n) => !n.children.length && STAMP.test(flat(n))) ?? null;
  const out = items.map((li, index) => {
    // A day separator of the new markup: no message, only the date that the times under it need.
    if (!li.matches('[role="listitem"], li') && li.querySelector(':scope > hr, hr')) {
      return { index, externalId: null, slug: null, linkText: null, alts: [], stampIso: null, stampText: flat(li) || null, paragraphs: [], text: flat(li), hasMedia: false };
    }
    const link = li.querySelector('a[href*="/in/"]');
    const timeEl = li.querySelector('time');
    // Not the sender's name line, the «·» or the time: those are <p> too in the new markup.
    const paragraphs = [...li.querySelectorAll('p')]
      .filter((p) => !p.querySelector('a[href*="/in/"]') && !STAMP.test(flat(p)) && flat(p).length > 1)
      .map((p) => (p.innerText || p.textContent || '').trim()).filter(Boolean);
    return {
      index,
      externalId: [li, ...li.querySelectorAll('[data-event-urn], [data-message-urn], [data-entity-urn], [data-urn], [data-id]')]
        .flatMap((node) => ['data-event-urn', 'data-message-urn', 'data-entity-urn', 'data-urn', 'data-id'].map((key) => node.getAttribute(key)))
        .find((value) => value && /^urn:li:.*(?:message|msg)/i.test(value)) ?? null,
      slug: link ? ((link.getAttribute('href') || link.href || '').match(/\/in\/([^/?#]+)/) || [])[1] ?? null : null,
      // The author's name lives in three places depending on the build: the
      // profile link's text, the avatar's alt, or a bare heading. All three are
      // reported and `buildThread()` picks; none of them is load-bearing alone.
      linkText: link ? flat(link) : null,
      alts: [...li.querySelectorAll('img[alt]')].map((img) => (img.getAttribute('alt') || '').trim()).filter(Boolean),
      stampIso: timeEl?.getAttribute('datetime') ?? null,
      stampText: flat(timeEl) || flat(timeLeaf(li)) || null,
      paragraphs,
      // The fallback body, for a build where the bubble is not a <p>. Kept
      // separately so the node side can prefer the paragraphs and still have
      // something when there are none.
      text: (li.innerText || flat(li) || '').trim(),
      // An attachment, a sticker, a video — and not the sender's own avatar,
      // which is an `img` too. An avatar-only row used to count as media, and a
      // row that is only somebody's picture is a card, not a message.
      hasMedia: [...li.querySelectorAll('img[src], video')].some((el) =>
        !el.closest('a[href*="/in/"]') && !/^(переглянути\s+профіль|view\b.*\bprofile)/i.test(el.getAttribute('alt') || ''))
        || Boolean(li.querySelector('a[href*="/dms/"], [class*="attachment"]')),
    };
  });

  // 21.12 (таск 2d65d058): when no message has any author hint, record how the thread is built
  // (tags and counts only, no names or text) so the next markup can be read from evidence.
  if (out.length && !out.some((it) => it.slug || it.linkText || it.alts.length)) {
    const chain = (el) => { const parts = []; for (let n = el, i = 0; n && n !== document.body && i < 7; n = n.parentElement, i += 1) parts.push(n.tagName.toLowerCase() + (n.getAttribute('role') ? `[role=${n.getAttribute('role')}]` : '')); return parts.join('<'); };
    const count = (sel) => root.querySelectorAll(sel).length;
    notes.push(`будова розмови (${how}): елементів ${out.length}, li ${count('li')}, role=listitem ${count('[role="listitem"]')}, img[alt] ${count('img[alt]')}, a /in/ ${count('a[href*="/in/"]')}, time ${count('time')}, p ${count('p')}, aria-busy ${count('[aria-busy="true"]')}`);
    notes.push(`перший елемент: ${chain(items[0])}`);
    const alt = root.querySelector('main img[alt]:not([alt=""])') || root.querySelector('img[alt]:not([alt=""])');
    if (alt) notes.push(`аватарка в розмові: ${chain(alt)}`);
    const p = root.querySelector('main p') || root.querySelector('p');
    if (p) notes.push(`абзац у розмові: ${chain(p)}`);
  }

  return {
    items: out,
    // The top of the thread: the participant's name and headline are here in
    // every build, and it is the only place they are when the conversation is
    // one long run of messages from us.
    header: [...document.querySelectorAll('a[href*="/in/"]')].slice(0, 6).map((el) => ({
      slug: ((el.getAttribute('href') || el.href || '').match(/\/in\/([^/?#]+)/) || [])[1] ?? null,
      text: flat(el),
    })),
    headerLines: (document.querySelector('header, [class*="msg-entity-lockup"], [class*="thread"]')?.innerText ?? '')
      .split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 6),
    how,
    notes,
    url: location.href,
    chars: (document.body?.innerText ?? '').length,
  };
}

// ── in node, where it can be tested ────────────────────────────────────────

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const UNITS = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: MINUTE, min: MINUTE, mins: MINUTE, minute: MINUTE, minutes: MINUTE,
  h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR,
  d: DAY, day: DAY, days: DAY,
  w: 7 * DAY, wk: 7 * DAY, wks: 7 * DAY, week: 7 * DAY, weeks: 7 * DAY,
  mo: 30 * DAY, mos: 30 * DAY, month: 30 * DAY, months: 30 * DAY,
  y: 365 * DAY, yr: 365 * DAY, yrs: 365 * DAY, year: 365 * DAY, years: 365 * DAY,
  // A LinkedIn set to Ukrainian (11.10.2026): «5 хв», «2 год», «3 дн.», «1 тиж.».
  с: 1000, сек: 1000, хв: MINUTE, хвилин: MINUTE, год: HOUR, годин: HOUR,
  д: DAY, дн: DAY, дні: DAY, днів: DAY, день: DAY, тиж: 7 * DAY, тижні: 7 * DAY, тижнів: 7 * DAY,
  міс: 30 * DAY, р: 365 * DAY, рік: 365 * DAY, роки: 365 * DAY, років: 365 * DAY,
};

// «10 жовт.», «15 вер.», «3 листопада 2025 р.» — the month by its first letters.
const UK_MONTHS = [['січ', 0], ['лют', 1], ['бер', 2], ['квіт', 3], ['трав', 4], ['черв', 5], ['лип', 6], ['серп', 7], ['вер', 8], ['жовт', 9], ['лист', 10], ['груд', 11]];

/** The date and clock of a moment in a time zone; without one, in this process's own. */
function zoned(ms, timeZone = undefined) {
  const parts = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms))) parts[type] = Number(value);
  return parts;
}

/** The moment a date and a clock mean in a time zone. Twice, because the offset is that of the answer and not of the guess. */
function fromZoned([year, month, day], hour, minute, timeZone) {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let at = wanted;
  for (let i = 0; i < 2; i += 1) {
    const seen = zoned(at, timeZone);
    at += wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
  }
  return at;
}

/**
 * What a LinkedIn timestamp means, in milliseconds.
 *
 * The messenger writes the same moment five different ways depending on where
 * it is on screen: `datetime="2026-09-16T08:12:00Z"` on a `time` element in the
 * thread, a bare `2h` in the conversation list, `Yesterday` and `10:32 AM` on
 * the day separators, `Sep 12` once it is older than a week, and a raw epoch in
 * some builds. Only the first is unambiguous.
 *
 * `precision` is the honest part: `exact` came from a machine-readable
 * attribute, `about` was computed from a relative label, `day` knows the date
 * and not the hour, `unknown` is a guess the caller should not store as fact.
 */
export function parseStamp(raw, nowMs = Date.now(), timeZone = undefined) {
  const stamp = readStamp(raw, nowMs, timeZone);
  if (stamp.at == null) return stamp;
  // `until`: the last moment the label can mean. LinkedIn writes the page's own
  // clock and, from the next day on, only the date: «Dec 28» is a reply that came
  // at any hour of that day, not at noon (29.12, таск 3a50f445).
  if (stamp.precision === 'day') {
    const here = stamp.relative ? zoned(stamp.at, timeZone) : null;
    const on = new Date(stamp.at);
    const day = here ? [here.year, here.month, here.day] : [on.getUTCFullYear(), on.getUTCMonth() + 1, on.getUTCDate()];
    return { at: stamp.at, precision: 'day', day, until: fromZoned([day[0], day[1], day[2] + 1], 0, 0, timeZone) - 1 };
  }
  return { at: stamp.at, precision: stamp.precision, until: stamp.at + (stamp.precision === 'about' ? 59_999 : 0) };
}

function readStamp(raw, nowMs, timeZone) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { at: null, precision: 'unknown' };

  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const at = Date.parse(text);
    if (Number.isFinite(at)) return { at, precision: 'exact' };
  }
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text);
    return { at: n < 1e12 ? n * 1000 : n, precision: 'exact' };
  }
  if (/^(now|just now|зараз)$/i.test(text)) return { at: nowMs, precision: 'about' };
  if (/^(today|сьогодні)$/i.test(text)) return { at: nowMs, precision: 'day', relative: true };
  if (/^(yesterday|вчора)$/i.test(text)) return { at: nowMs - DAY, precision: 'day', relative: true };

  const rel = text.match(/^(\d+)\s*([a-zа-яіїєґ]+)\.?\s*(ago|тому)?$/i);
  if (rel && UNITS[rel[2].toLowerCase()]) {
    return { at: nowMs - Number(rel[1]) * UNITS[rel[2].toLowerCase()], precision: 'about' };
  }

  // `Sep 12` / `12 Sep` / `Sep 12, 2025`. Without a year LinkedIn means the
  // most recent one, so a date that lands in the future belongs to last year —
  // which is the whole bug that makes a December sync re-read January.
  const named = text.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?$/);
  if (named) {
    const year = named[3] ? Number(named[3]) : new Date(nowMs).getUTCFullYear();
    const at = Date.parse(`${named[1]} ${named[2]}, ${year} 12:00:00 GMT`);
    if (Number.isFinite(at)) {
      return { at: at > nowMs + DAY && !named[3] ? at - 365 * DAY : at, precision: 'day' };
    }
  }
  const dayFirst = text.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?(?:,?\s*(\d{4}))?$/);
  if (dayFirst) {
    const year = dayFirst[3] ? Number(dayFirst[3]) : new Date(nowMs).getUTCFullYear();
    const at = Date.parse(`${dayFirst[2]} ${dayFirst[1]}, ${year} 12:00:00 GMT`);
    if (Number.isFinite(at)) {
      return { at: at > nowMs + DAY && !dayFirst[3] ? at - 365 * DAY : at, precision: 'day' };
    }
  }

  const ukrainian = text.match(/^(\d{1,2})\s+([а-яіїєґ]{3,12})\.?(?:,?\s*(\d{4}))?(?:\s*р\.?)?$/i);
  const month = ukrainian && UK_MONTHS.find(([prefix]) => ukrainian[2].toLowerCase().startsWith(prefix));
  if (month) {
    const year = ukrainian[3] ? Number(ukrainian[3]) : new Date(nowMs).getUTCFullYear();
    const at = Date.UTC(year, month[1], Number(ukrainian[1]), 12);
    return { at: at > nowMs + DAY && !ukrainian[3] ? at - 365 * DAY : at, precision: 'day' };
  }

  // `10:32 AM` — a time with no date. On its own that is only useful next to a
  // day separator, which `buildThread()` supplies; here it means "today".
  const clock = text.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i);
  if (clock) {
    // In the zone the page shows it in, not this machine's: the agent runs in
    // UTC, and Luisa's «10:44 AM» was 16:44 there (28.12, таск 3a50f445).
    const now = zoned(nowMs, timeZone);
    let hour = Number(clock[1]) % 12;
    if (/pm/i.test(clock[3] ?? '')) hour += 12;
    if (!clock[3]) hour = Number(clock[1]);
    return { at: fromZoned([now.year, now.month, now.day], hour, Number(clock[2]), timeZone), precision: 'about' };
  }

  return { at: null, precision: 'unknown' };
}

/**
 * A person's name, out of a string LinkedIn wrote for a screen reader.
 *
 * An avatar's alt text is not the name but a sentence about it — "Переглянути
 * профіль Sinan", "View Sinan's profile" — and read as a name it filed a
 * conversation under three words that every other conversation begins with the
 * same way. What is left when the sentence is taken off is the name, or nothing.
 */
export function personNameFrom(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  const owner = /^view\s+(.+?)['’]s\s+profile(?:\s+(?:photo|picture))?$/i.exec(text);
  if (owner) return owner[1].trim();
  // 21.12 (таск 2d65d058): the Ukrainian build of the new messenger says «Переглянути профіль
  // учасника Mary Lindsay». Left on, «учасника» made our own messages someone else's.
  return text.replace(/^(?:переглянути\s+профіль(?:\s+(?:учасника|користувача))?|view\s+(?:the\s+)?profile\s+of|view\s+profile)(?:\s+|$)/i, '').trim();
}

/** A name as a link at the top of a thread says it: without the presence line after it. */
export function headerName(value) {
  return personNameFrom(value)
    .replace(/\s+(?:статус|status)(?=[\s«"]|$).*$/i, '')
    .replace(/\s+(?:мобільний|mobile|онлайн|online)(?=[\s•]|$).*$/i, '')
    .trim();
}

/**
 * A conversation list row, read into something with a name and an age.
 *
 * Two places claim to hold the name and they disagree on group threads: the
 * avatar's alt text is one person, the visible row says "Anna Bauer, Tomás
 * Ruiz". The alt is the safer source in general — it is written for screen
 * readers rather than for layout — but when the visible line *contains* it,
 * the visible line is the same answer more completely, so it wins. That keeps
 * a group conversation from being filed under whoever's avatar loaded first,
 * which downstream is an outreach row moved to `connected` for one member of a
 * group chat that was never about them.
 */
export function conversationRow(raw, nowMs = Date.now(), timeZone = undefined) {
  const alt = (raw.alts ?? []).map(personNameFrom).find((a) => a && a.length > 1 && !/^linkedin$|logo|banner|background|icon/i.test(a)) ?? null;
  // A line that ends with the row's own timestamp is a name and a time
  // rendered as one line — which is how the list looks when LinkedIn puts the
  // `time` inside the same row element as the name. The stamp is read from the
  // `time` element itself, so here it is only in the way: without this the
  // conversation is filed under «Marta Kowalczyk 2h».
  const withoutStamp = (line) => {
    const stamp = String(raw.stampText ?? '').trim();
    if (!stamp) return line;
    const trimmed = line.endsWith(stamp) ? line.slice(0, -stamp.length) : line;
    return trimmed.replace(/[\s·,-]+$/, '').trim();
  };
  const visible = (raw.lines ?? [])
    .map(withoutStamp)
    .find((line) => line.length > 1 && line !== raw.stampText) ?? null;
  const name = (alt && visible && visible.toLowerCase().includes(alt.toLowerCase())) ? visible : (alt ?? visible);
  const lines = (raw.lines ?? []).filter((line) => line !== name && line !== raw.stampText);
  const stamp = parseStamp(raw.stampIso ?? raw.stampText, nowMs, timeZone);
  return {
    threadKey: raw.threadKey,
    href: raw.href ?? null,
    rowMark: raw.rowMark ?? null,
    name,
    slug: (raw.slugs ?? [])[0] ?? null,
    preview: lines.length ? lines[lines.length - 1].slice(0, 200) : null,
    stampText: raw.stampText ?? null,
    at: stamp.at,
    until: stamp.until ?? null,
    precision: stamp.precision,
    order: raw.order ?? 0,
  };
}

/**
 * Which conversations this run should open.
 *
 * Two rules from the contract and one from experience. The contract's: at most
 * `limit` a run, and stop at the first row older than the last sync, because
 * the list is newest-first and reading the whole history every morning is both
 * slow and a pattern in itself.
 *
 * Experience's: a row whose age we could not work out counts as new. The two
 * mistakes are not symmetrical — re-reading a conversation costs one page view
 * and is then thrown away by the portal's duplicate suppression, while skipping
 * one loses a reply silently, which is the failure nobody notices for a week.
 */
export function pickConversations(rows, { since = null, limit = 20 } = {}) {
  const picked = [];
  const skipped = [];
  for (const row of rows) {
    if (picked.length >= limit) { skipped.push({ threadKey: row.threadKey, why: 'ліміт' }); continue; }
    if (since && row.at != null && (row.until ?? row.at) < since) {
      // Newest-first, so everything below this is older too.
      skipped.push({ threadKey: row.threadKey, why: 'старіше за останню синхронізацію' });
      break;
    }
    picked.push(row);
  }
  return { picked, skipped };
}

/**
 * The body, as LinkedIn gave it.
 *
 * Deliberately *not* trimmed to the portal's 4 000 characters: the portal
 * truncates, and it marks the cut in its own words, so a body cut here would
 * only take the marker away from the one place that knows the limit. Emoji,
 * newlines and text that arrived looking like markup all pass through
 * untouched — the portal's screens escape on the way out, and a reader who
 * sanitises is a reader that quietly edits a stranger's words.
 *
 * The cap that is left is a guard against the absurd — a pasted contract, a
 * log file — where the only question is whether it travels over the wire, not
 * what gets stored. It sits far above the portal's limit so that in every case
 * the portal is the thing doing the truncating.
 */
export function trimBody(body, max = 20_000) {
  const text = String(body ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
  return text.length <= max ? text : text.slice(0, max);
}

/**
 * A message's id, and why it is built the way it is.
 *
 * LinkedIn does not put a message id anywhere in the DOM, so the contract
 * allows a hash of time and body. The trap is the word "time": if the hash
 * includes a timestamp the agent *computed* — "2h ago" resolved against the
 * clock — then the same message hashes differently on every run, the portal's
 * duplicate suppression never matches, and one reply is stored twenty times
 * over a fortnight. So the hash takes the raw stamp *as LinkedIn wrote it*, and
 * takes nothing at all when there is no stamp, rather than taking a guess.
 */
export function externalIdFor({ threadKey, direction, body, stampToken, occurrence = 0 }) {
  // ISO datetimes are stable. Relative or human-formatted labels are not.
  const absolute = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(stampToken ?? '')) ? stampToken : '';
  const parts = [threadKey, direction, String(absolute), String(body ?? ''), String(occurrence)];
  return createHash('sha1').update(parts.join('\0')).digest('hex');
}

/**
 * One conversation, turned into the payload the portal takes.
 *
 * `self` is who we are — `{ slug, name }` as `run-account.mjs` read them off
 * the feed. It is required, and the sync refuses to run without at least one of
 * the two, because direction is the one field here that is worse wrong than
 * missing: an outbound message filed as inbound tells the portal a stranger
 * replied, which moves an outreach row to `connected` and writes an activity
 * into the CRM that the sales team will read as a lead answering.
 */
export function buildThread({ threadKey, harvest, self, listRow = null, nowMs = Date.now(), timeZone = undefined, maxMessages = Infinity }) {
  const notes = [...(harvest.notes ?? [])];
  if (!self?.slug && !self?.name) {
    return { skip: 'не знаю, хто ми — напрямок повідомлень визначити нічим', notes };
  }

  const selfSlug = self.slug ? String(self.slug).toLowerCase() : null;
  const selfName = self.name ? String(self.name).toLowerCase().replace(/\s+/g, ' ').trim() : null;

  const isSelf = (item) => {
    if (selfSlug && item.slug && String(item.slug).toLowerCase() === selfSlug) return true;
    const names = [item.linkText, ...(item.alts ?? [])].filter(Boolean).map((n) => personNameFrom(n).toLowerCase());
    if (selfName && names.some((n) => n === selfName)) return true;
    // Some builds label our own group header "You" rather than with our name.
    return names.some((n) => /^(you|ви|ти)$/.test(n));
  };

  const messages = [];
  const occurrences = new Map();
  const participants = new Map();
  let author = null;          // carried forward across a grouped run of bubbles
  let heading = null;         // the day separator the following messages belong to
  let headingDay = null;      // the same, as a date
  let lastAt = null;
  let cards = 0;              // rows that said nothing: a picture, a notice

  for (const item of harvest.items ?? []) {
    const bodyRaw = item.paragraphs?.length ? item.paragraphs.join('\n') : (item.text ?? '');
    const body = trimBody(bodyRaw);
    const stampToken = item.stampIso ?? item.stampText ?? null;

    // A day separator: a date and nothing else. It is not a message, but it is
    // the only thing that tells `10:32 AM` which day it is. "Nothing else" is
    // the test, rather than "short text" — a message whose whole body is "ok"
    // is short too, and filing it as a separator loses it.
    const asHeading = !item.slug
      && !item.paragraphs?.length
      && Boolean(item.stampText)
      && body.replace(item.stampText, '').replace(/\s+/g, ' ').trim().length === 0;
    if (asHeading) {
      const parsed = parseStamp(item.stampText, nowMs, timeZone);
      if (parsed.at != null) { heading = parsed.at; headingDay = parsed.day ?? null; }
      continue;
    }

    // Nothing was said: no text and no attachment. That is a profile card, an
    // avatar, a notice LinkedIn put into the thread — and it used to become a
    // message whose whole body was «[no text]», filed under the name of its own
    // alt text, "Переглянути профіль Sinan". It says nothing, so it is not a
    // message, and it does not speak for anybody either: it must not decide who
    // the next grouped bubble belongs to. (An attachment has media and is kept.)
    if (!body && !item.hasMedia) {
      cards += 1;
      notes.push(`елемент #${item.index} без тексту й вкладення — службова картка, не повідомлення`);
      continue;
    }

    if (item.slug || item.linkText || item.alts?.length) {
      author = {
        slug: item.slug ?? null,
        // 22.12 (таск 2d65d058): the new messenger's name link says only «Rodolfo», while the
        // avatar's alt has the whole name. The longer of the two is the name.
        name: [item.linkText, ...(item.alts ?? [])].map((n) => headerName(n)).filter(Boolean)
          .sort((a, b) => b.length - a.length)[0] || null,
        self: isSelf(item),
      };
    }
    if (!author) {
      // A message before any author has been seen. LinkedIn only does this when
      // the reader scrolled into the middle of a thread; attributing it by
      // guess is exactly the mistake this file refuses to make.
      notes.push(`повідомлення #${item.index} без автора — пропускаю`);
      continue;
    }

    if (!author.self && (author.slug || author.name)) {
      const key = author.slug ?? author.name;
      const held = participants.get(key) ?? { slug: author.slug ?? null, name: author.name ?? null, count: 0 };
      held.count += 1;
      held.slug = held.slug ?? author.slug ?? null;
      held.name = held.name ?? author.name ?? null;
      participants.set(key, held);
    }

    if (!body) {
      // An attachment, a sticker, a voice note. Storing nothing would make the
      // thread look emptier than it is on a day when the only inbound thing
      // that happened was a file.
      notes.push(`повідомлення #${item.index} без тексту${item.hasMedia ? ' (вкладення)' : ''}`);
    }

    const stamp = parseStamp(item.stampIso ?? item.stampText, nowMs, timeZone);
    let at = stamp.at;
    if (at != null && stamp.precision === 'about' && heading != null && !item.stampIso) {
      // `10:32 AM` under a `Sep 12` heading: keep the hour, move it to the day.
      const clock = zoned(at, timeZone);
      const on = zoned(heading, timeZone);
      at = fromZoned(headingDay ?? [on.year, on.month, on.day], clock.hour, clock.minute, timeZone);
    }
    // Nothing on the bubble itself: the day separator above it, or the message
    // before it, are both readings of the page rather than guesses about it.
    if (at == null) at = heading ?? lastAt ?? listRow?.at ?? null;
    // Messages read top to bottom are oldest to newest. A stamp that goes
    // backwards is a parse that went wrong, not a conversation that did.
    if (at != null && lastAt != null && at < lastAt) at = lastAt;
    if (at != null) lastAt = at;

    const direction = author.self ? 'out' : 'in';
    const occurrenceKey = `${direction}\0${body}`;
    const occurrence = occurrences.get(occurrenceKey) ?? 0;
    occurrences.set(occurrenceKey, occurrence + 1);
    const message = {
      // Built from the stamp LinkedIn *wrote*, never from the one we worked
      // out — see `externalIdFor`. `at` moves every run; `stampToken` does not.
      externalId: item.externalId || externalIdFor({ threadKey, direction, body: body || '[no text]', stampToken: item.stampIso, occurrence }),
      direction,
      // Reached with no text only for an attachment: a row with neither is a
      // card, and was set aside above. The id keeps hashing the old placeholder,
      // so an attachment stored before this change is still the same message.
      body: body || '[attachment]',
    };
    // And when there is no time to be had anywhere: send the label as written
    // rather than a manufactured timestamp. The portal stores its own
    // received-at and keeps the raw string beside it, which is recoverable
    // later; an invented ISO date looks like a reading and is not one.
    if (item.stampIso && /^\d{4}-\d{2}-\d{2}T/.test(item.stampIso) && Number.isFinite(Date.parse(item.stampIso))) {
      message.sentAt = new Date(item.stampIso).toISOString();
    } else if (stampToken) message.sentAt = String(stampToken);
    else notes.push(`повідомлення #${item.index} без жодної мітки часу`);
    messages.push(message);
  }

  // The participant is whoever is not us and said the most. A group chat has
  // several; the portal's shape holds one, so the loudest is the honest choice
  // and the rest are in the bodies.
  const ranked = [...participants.values()].sort((a, b) => b.count - a.count);
  // A thread we did all the talking in has no ranked participant at all, so the
  // top of the page is the only place their name is. It has to skip *us* by
  // both slug and name: when the account's own slug is unknown — which is the
  // normal state — a slug-only filter hands back our own profile link.
  // 22.12 (таск 2d65d058): in the new messenger a link at the top carries the presence line
  // («… Статус «доступний» Мобільний • 8 хв тому»), a read receipt is a link too («Ким
  // переглянуто: … о 15:34.»), and our own link can say only our first name. Without this a
  // thread we did all the talking in was filed under that whole line, or under us.
  const fromHeader = (harvest.header ?? []).find((h) => {
    if (!h.slug) return false;
    if (selfSlug && h.slug.toLowerCase() === selfSlug) return false;
    if (/^\s*(?:ким\s+переглянуто|переглянуто|seen\s+by)(?=[\s:]|$)/i.test(String(h.text ?? ''))) return false;
    const name = headerName(h.text).toLowerCase();
    if (!name) return false;
    if (selfName && (name === selfName || selfName.startsWith(`${name} `))) return false;
    return true;
  });
  // A conversation that had only cards in it is not a conversation: nobody said
  // anything, and filing it would put a person in the inbox, unread, for a
  // picture. The sweep notes why and moves on.
  if (!messages.length && cards) {
    return { skip: `лише службові картки (${cards}), жодного повідомлення — це не розмова`, notes, cards };
  }

  // The list row names whoever was clicked, and the thread on screen can be a
  // different conversation: on 21.10 a thread with Gabriel was filed under
  // «Flávio Mendes de Oliveira», the row's name, with Gabriel's own link from
  // the top of the page. So the thread's own words come first — an author in
  // it, then the name on its link at the top — and the row's name only when
  // the thread says nothing, or the row's link is the thread's.
  const threadSlug = ranked[0]?.slug ?? fromHeader?.slug ?? null;
  const rowIsThread = !threadSlug || (listRow?.slug && String(listRow.slug).toLowerCase() === String(threadSlug).toLowerCase());
  const rowName = rowIsThread ? listRow?.name : null;
  const participant = {
    name: [ranked[0]?.name, headerName(fromHeader?.text), rowName].find(Boolean) ?? 'Unknown',
    slug: threadSlug ?? listRow?.slug ?? null,
    headline: headlineFrom(harvest, ranked[0]?.name ?? rowName ?? null),
  };

  const capped = messages.length > maxMessages ? messages.slice(-maxMessages) : messages;
  if (capped.length < messages.length) {
    notes.push(`довга розмова: лишив останні ${maxMessages} з ${messages.length}`);
  }

  return {
    payload: { threadKey, participant, messages: capped },
    inbound: capped.filter((m) => m.direction === 'in').length,
    cards,
    how: harvest.how ?? null,
    notes,
  };
}

/**
 * The headline, if the page happens to say it.
 *
 * Always optional — the contract takes null — so this never tries hard. The
 * line after the participant's name at the top of the thread is the headline in
 * every build so far, and a wrong guess here is worth less than a crash.
 */
function headlineFrom(harvest, name) {
  const lines = (harvest.headerLines ?? []).map((l) => l.trim()).filter(Boolean);
  if (!name) return null;
  const i = lines.findIndex((l) => l.toLowerCase() === String(name).toLowerCase());
  if (i < 0 || i + 1 >= lines.length) return null;
  const next = lines[i + 1];
  if (!next || next.length > 220 || /^\d/.test(next)) return null;
  return next;
}

/**
 * The messenger's markup with everything personal taken out (21.12.2026, таск 2d65d058): tags,
 * roles, tabindex, aria flags and classes stay; text becomes its length (a time like «13:57» stays
 * as «00:00»), names in alt and aria-label become ALT and LABEL, profile and thread links keep only
 * their shape. Saved next to the screenshots when the list has no links, so the next LinkedIn
 * markup is copied into a fixture instead of guessed at. Runs in the page; self-contained.
 */
export function skeletonOf() {
  const keep = new Set(['role', 'tabindex', 'class', 'type', 'contenteditable', 'data-outbound-row', 'datetime']);
  const out = [];
  const walk = (node, depth) => {
    if (depth > 60) return;
    if (node.nodeType === 3) {
      const t = node.textContent.replace(/\s+/g, ' ').trim();
      if (t) out.push(/^\d{1,2}:\d{2}$/.test(t) ? '00:00' : `[${t.length}]`);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (['script', 'style', 'svg', 'noscript', 'iframe', 'link', 'meta'].includes(tag)) return;
    const attrs = [];
    for (const a of node.attributes) {
      if (keep.has(a.name) || a.name.startsWith('aria-') && a.name !== 'aria-label') attrs.push(`${a.name}="${a.value.replace(/"/g, '')}"`);
      else if (a.name === 'alt' || a.name === 'aria-label') attrs.push(`${a.name}="${a.value ? (a.name === 'alt' ? 'ALT' : 'LABEL') : ''}"`);
      else if (a.name === 'href') attrs.push(`href="${a.value.replace(/\/in\/[^/?#]+/, '/in/SLUG').replace(/\/messaging\/thread\/[^/?#]+/, '/messaging/thread/KEY').replace(/[?#].*$/, '')}"`);
    }
    out.push(`<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>`);
    for (const c of node.childNodes) walk(c, depth + 1);
    if (!['img', 'br', 'input', 'hr'].includes(tag)) out.push(`</${tag}>`);
  };
  walk(document.querySelector('main') || document.body, 0);
  return out.join('');
}
