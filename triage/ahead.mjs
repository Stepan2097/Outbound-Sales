/**
 * Хто наступний у черзі «Головної» і що для нього робиться заздалегідь (власник 08.12: «має перевірятися
 * автоматично і 5 наперед, і потім я по одному пройшовся, перейшов до наступного, і воно по 6 вже шукай фб»).
 * Підготовка (адреси, компанія, листи) — на двох наступних, пошук Facebook — на п'ятьох.
 *
 * Без мережі: `next(cursor, skip)` дає наступного з черги, `prepare` і `facebook` роблять своє для людини.
 */
export const PREPARE_AHEAD = 2;
export const FACEBOOK_AHEAD = 5;

export async function walkAhead({ answer, skip = [], next, prepare, facebook, prepareAhead = PREPARE_AHEAD, facebookAhead = FACEBOOK_AHEAD }) {
  if (!answer?.contact) return { queued: false };
  let cursor = answer.cursor;
  const passed = [...skip, String(answer.contact.id)];
  let queued = false;
  for (let ahead = 0; ahead < Math.max(prepareAhead, facebookAhead); ahead += 1) {
    const found = await next(cursor, passed).catch(() => null);
    if (!found?.contact) break;
    if (ahead < prepareAhead) prepare(found.contact);
    if (ahead < facebookAhead && await facebook(found.contact)) queued = true;
    passed.push(String(found.contact.id));
    cursor = found.cursor;
  }
  return { queued };
}
