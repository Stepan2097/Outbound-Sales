/**
 * A LinkedIn page standing between a signed-in account and its feed — «Keep your
 * services connected?» (EU, Susana 22.12), a tip, an offer — passed by the portal's
 * model instead of parking the account (власник 22.12: «мала запуститися по апі
 * аішка і розрулити ситуацію»).
 *
 * The model only picks one of the buttons it is shown. What it may never do is
 * decided here, not by it: the page's text is somebody else's words. A sign-in page,
 * a checkpoint, a captcha, an identity check, a restriction stay for a person; so does
 * any button that agrees, pays, uploads, deletes or signs out.
 */
const MAX_STEPS = 3;
const HANDS_OFF_PATH = /\/(checkpoint|challenge|login|uas|authwall|signup|premium|payments?|psettings|mypreferences)(\/|$)/i;
const HANDS_OFF_TEXT = /captcha|not a robot|не робот|verify (your|it.s|that)|verification code|confirm (your identity|it.s you)|security check|unusual activity|temporarily (restricted|limited)|account (is |has been )?(restricted|suspended)|підтверд\S* (особу|що це ви)|код підтвердження|перевірк\S* безпеки|обмежен\S* (акаунт|обліков)|акаунт\S* обмежен/i;
const HANDS_OFF_LABEL = /\b(yes|accept|agree|allow|enable|turn on|keep all|connect all|select all|consent|buy|pay|subscribe|premium|trial|upgrade|upload|verify|delete|close account|deactivate|hibernate|appeal|sign (out|in)|log ?(out|in)|send|submit|post|invite|import|sync)\b|^так$|прийня|погодж|згод|дозвол|увімкн|купит|оплат|підпис|завантаж|підтверд|видал|вийти|увійти|надісл|синхроніз/iu;

export function mayStep({ url, text }) {
  let at;
  try { at = new URL(url); } catch { return false; }
  return /(^|\.)linkedin\.com$/.test(at.hostname) && !HANDS_OFF_PATH.test(at.pathname) && !HANDS_OFF_TEXT.test(String(text || ''));
}

export const mayClick = (label) => Boolean(label) && !HANDS_OFF_LABEL.test(label);

/** Runs in the page: the visible buttons and same-site links, each marked with its number. */
export function markChoices() {
  document.querySelectorAll('[data-screen-step]').forEach((el) => el.removeAttribute('data-screen-step'));
  const out = [];
  for (const el of document.querySelectorAll('button, a[href], [role="button"]')) {
    const box = el.getBoundingClientRect();
    const label = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label || !box.width || !box.height || el.disabled || out.length >= 25) continue;
    if (el.tagName === 'A' && !/(^|\.)linkedin\.com$/.test(new URL(el.href, location.href).hostname)) continue;
    el.setAttribute('data-screen-step', String(out.length));
    out.push(label);
  }
  return out;
}

/** `decide({ shot, text, url, choices })` → { index, why } or null. Returns what was clicked, for the log. */
export async function passScreens(page, decide, { isDone, pauseMs = 4000 } = {}) {
  const clicked = [];
  while (clicked.length < MAX_STEPS) {
    const url = page.url();
    const text = await page.evaluate(() => (document.body?.innerText ?? '').slice(0, 3000));
    if (!mayStep({ url, text })) break;
    const choices = await page.evaluate(markChoices);
    if (!choices.some(mayClick)) break;
    const shot = (await page.screenshot({ type: 'jpeg', quality: 60 })).toString('base64');
    const answer = await decide({ shot, text, url, choices: choices.map((label) => (mayClick(label) ? label : `${label} [заборонено]`)) });
    const label = Number.isInteger(answer?.index) ? choices[answer.index] : null;
    if (!mayClick(label)) break;
    // The model took seconds: a page that moved on meanwhile has other buttons.
    if (page.url() !== url) break;
    await page.locator(`[data-screen-step="${answer.index}"]`).click({ timeout: 10000 });
    clicked.push(label);
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    if (await isDone?.()) break;
  }
  return clicked;
}
