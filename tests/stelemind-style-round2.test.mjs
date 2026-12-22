// Друге коло правок «Нових» (таск e7e9da44, Марко 16.12): фото LinkedIn, вибір акаунта, шухляда, дзвоник.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const triage = read("app/screens/home-triage.js");
const alerts = read("app/screens/account-alerts.js");
const server = read("server.mjs");
const html = read("app/index.html");
const css = read("app/styles/stelemind.css");

test("фото профілю береться з того самого запуску профілю LinkedIn, лише https, і ховається, якщо не відкрилось", () => {
  assert.match(server, /photo: linkedinPhotoUrl\(row\.photo \|\| row\.profilePicture\?\.url \|\| row\.profilePicture \|\| ""\)/);
  assert.match(server, /return \/\^https:/);
  assert.match(server, /photo: answer\.contact \? contactPhoto\(answer\.contact\.id\) : ""/);
  assert.match(server, /photo: contactPhoto\(job\.contactId\)/);
  assert.match(triage, /referrerpolicy="no-referrer" data-tri-photo/);
  assert.match(triage, /triage\.brokenPhotos\.add\(img\.getAttribute\("src"\)\)/);
});

test("писати з акаунта: вибір серед тих, у кого людина в друзях; решта сірі з причиною", () => {
  assert.match(triage, /dropdownHtml\(\{ id: "triage-send-from", field: "send-from"/);
  assert.match(triage, /disabled: true, hint: "не в друзях: лише запит у друзі"/);
  assert.match(triage, /else if \(field === "send-from"\) \{ readTexts\(\); triage\.sendFrom = event\.target\.value; renderTriage\(\); \}/);
});

test("затемнення під шухлядою не кнопка (не заливається при наведенні), прокрутка шухляди переживає перемальовку", () => {
  assert.match(triage, /<div class="tri-veil"/);
  assert.doesNotMatch(triage, /<button type="button" class="tri-veil"/);
  assert.match(triage, /drawer\.scrollTop = drawerScroll/);
  // Перемикачі шухляди — спільний switchHtml (app/controls.js), окремого вигляду в шухляді немає.
  assert.match(read("app/screens/triage-frames.js"), /switchHtml\(\{ on: on\(row\.id\)/);
});

test("дзвоник сповіщень у сайдбарі, панель поза склом сайдбару", () => {
  assert.match(html, /<div class="nav-settings-row">\s*<button class="nav-item" data-view="account"[^\n]*\n[^\n]*\n\s*<div class="account-alerts" id="accountAlerts" hidden><\/div>/);
  assert.match(alerts, /<i data-lucide="bell"><\/i>/);
  assert.match(alerts, /node\.id = "accountAlertsPanel"/);
  assert.match(css, /\.sidebar \.nav-settings-row > \.account-alerts \{/);
  // Профіль LinkedIn із фото переживає збереження стану, а фото дозбирується для вже готових карток.
  assert.match(server, /personProfile: input\.personProfile && typeof input\.personProfile === "object" \? input\.personProfile : null,/);
  assert.match(server, /personProfile: existing\.personProfile \|\| null,\n\s*personPosts: existing\.personPosts \|\| null,\n\s*beforeCall: existing\.beforeCall \|\| null,/);
  assert.match(server, /if \(answer\.contact && !contactPhoto\(answer\.contact\.id\)\) fetchContactPhoto\(answer\.contact, prepOptions\.productId\);/);
});
