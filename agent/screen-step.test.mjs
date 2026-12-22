import assert from 'node:assert/strict';
import test from 'node:test';
import { mayClick, mayStep, passScreens } from './lib/screen-step.mjs';

const EU = 'https://www.linkedin.com/connect-services/?session_redirect=x';

test('капча, чекпоінт, вхід, обмеження й чужий сайт — не для ШІ', () => {
  assert.equal(mayStep({ url: EU, text: 'Keep your LinkedIn services, like Jobs, connected?' }), true);
  for (const url of ['https://www.linkedin.com/checkpoint/challenge/1', 'https://www.linkedin.com/login/', 'https://linkedin.com.example.net/x', 'сміття']) assert.equal(mayStep({ url, text: '' }), false);
  for (const text of ['Please complete the captcha', 'Your account is restricted', 'Verify your identity', 'Введіть код підтвердження']) assert.equal(mayStep({ url: EU, text }), false);
});

test('згоду, оплату, видалення й вихід натиснути не можна, відмову можна', () => {
  for (const label of ['Yes, keep all connected', 'Accept', 'I agree', 'Try Premium', 'Delete', 'Sign out', 'Verify now', 'Прийняти', 'Дозволити', '']) assert.equal(mayClick(label), false, label);
  for (const label of ['Connect none', 'Not now', 'Skip', 'Reject', 'Continue', 'Done', 'Закрити', 'Пропустити', 'Відхилити']) assert.equal(mayClick(label), true, label);
});

function screen(choices, { url = EU } = {}) {
  const did = [];
  let at = url;
  return { did, url: () => at, screenshot: async () => Buffer.from('x'),
    evaluate: async (fn) => (fn.name === 'markChoices' ? choices : 'Keep your services connected?'),
    locator: (selector) => ({ click: async () => { did.push(choices[Number(selector.match(/\d+/)[0])]); at = 'https://www.linkedin.com/feed/'; } }) };
}
const options = (page) => ({ isDone: async () => /feed/.test(page.url()), pauseMs: 0 });

test('модель вибирає номер — натискається саме ця кнопка', async () => {
  const page = screen(['Learn more', 'Yes, keep all connected', 'Connect none']);
  assert.deepEqual(await passScreens(page, async () => ({ index: 2 }), options(page)), ['Connect none']);
  assert.deepEqual(page.did, ['Connect none']);
});

test('модель вибрала згоду, нічого чи неіснуюче — нічого не натискається', async () => {
  for (const answer of [{ index: 1 }, { index: null }, { index: 9 }, null]) {
    const page = screen(['Learn more', 'Yes, keep all connected', 'Connect none']);
    assert.deepEqual(await passScreens(page, async () => answer, options(page)), []);
    assert.deepEqual(page.did, []);
  }
});

test('кроків не більше трьох', async () => {
  const page = screen(['Continue']);
  assert.equal((await passScreens(page, async () => ({ index: 0 }), { isDone: async () => false, pauseMs: 0 })).length, 3);
});
