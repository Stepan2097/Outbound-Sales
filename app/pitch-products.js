// Продукти для LinkedIn — картки «Смислів» (WorkSpace, таск f78ffd9a, 16.10.2026).
// Одне джерело для вибору продукту в кампанії й на Головній; старі продукти AI-
// чернеток (advantage-course, AdAction) сюди не потрапляють.

import { recallScreen, rememberScreen } from "./cache.js";
import { api } from "./core.js";

let products = [];
let loading = null;

/** Список читається раз за сесію сторінки; `force` — після правок у «Смислах». */
export function loadPitchProducts({ force = false } = {}) {
  if (loading && !force) return loading;
  // Збережений список — одразу, свіжий — за ним (таск a4b0fdec): «Нові ліди» чекали на нього порожніми.
  const saved = !products.length && !force ? recallScreen("pitchProducts")?.value : null;
  if (Array.isArray(saved) && saved.length) products = saved;
  const fresh = api("/api/pitch")
    .then((book) => { products = (book?.products || []).map(({ id, name, badgeLabel, company }) => ({ id, name, badgeLabel: badgeLabel || "", company: company || "" })); rememberScreen("pitchProducts", products); return products; })
    .catch(() => { if (!products.length) loading = null; return products; }); // не прочиталось — наступне відкриття питає знову
  loading = products.length && !force ? Promise.resolve(products) : fresh;
  return loading;
}

export function pitchProducts() {
  return products;
}

export function pitchProductName(id) {
  return products.find((product) => product.id === id)?.name || null;
}
