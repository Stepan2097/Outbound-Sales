// Вхідні → «Журнал пошт» (ESP 7): відповіді, автовідповіді, bounce з
// кодами, відписки й тривоги по сендерах — з журналу, найновіше вгорі.
// Папка Unibox поруч із листами (app/screens/mail-inbox.js), що показує, що
// саме зробив читач пошт із кожною подією.

import { answerTurn, api, escapeAttr, escapeHtml, onScreen, patchHtml, refreshIcons } from "../core.js";

onScreen("mail-inbox", { open: () => void loadEspInbox(), fresh: () => void loadEspInbox() });

// Останній прочитаний журнал: помилка читання його не стирає.
let shown = "";
const turn = answerTurn();

const KIND = {
  "message.replied": ["відповів", "tone-live"],
  "message.autoreplied": ["автовідповідь", "tone-muted"],
  "message.bounced": ["bounce", "tone-warn"],
  "contact.unsubscribed": ["відписався", "tone-warn"],
  "sender.alert": ["тривога по сендеру", "tone-bad"]
};

function bounceMeaning(code) {
  if (/^5\.1\.1/.test(code)) return "адреси немає — у виключення";
  if (/^5\.7\./.test(code)) return "відмова за політикою — тривога по сендеру";
  if (/^4\./.test(code)) return "тимчасово — рахується окремо, ланцюжок іде далі";
  return "постійна відмова — ланцюжок зупинено";
}

function detail(event) {
  if (event.type === "message.bounced") return `${escapeHtml(event.code)} · ${escapeHtml(bounceMeaning(event.code || ""))}`;
  if (event.type === "message.autoreplied") return event.returnDate ? `повернеться ${escapeHtml(event.returnDate)} — наступний лист після того` : "наступний лист перенесено на 3 робочі дні";
  if (event.type === "contact.unsubscribed") return escapeHtml(event.via === "mailto" ? "через List-Unsubscribe (mailto)" : event.via === "one-click" || event.via === "page" ? "посилання відписки" : `відповіддю: «${event.text || ""}»`);
  if (event.type === "sender.alert") return `${escapeHtml(event.code || "")} · ${escapeHtml(event.contact || "")}`;
  return event.text ? `«${escapeHtml(event.text)}»` : "";
}

export async function loadEspInbox() {
  const body = document.getElementById("espInboxBody");
  if (!body) return;
  const mine = turn.next();
  if (!shown) patchHtml(body, '<div class="empty-state">Читаємо журнал пошт...</div>');
  try {
    const answer = await api("/api/esp/inbox", { stale: true });
    if (!turn.is(mine)) return;
    const rows = answer.events.length
      ? `<ul class="esp-inbox-list">${answer.events.map((event) => {
          const [label, tone] = KIND[event.type] || [event.type, "tone-muted"];
          return `<li data-key="${escapeAttr([event.at, event.type, event.contact, event.sender].join("|"))}">
            <span class="pill ${tone}">${label}</span>
            <div><strong>${escapeHtml(event.type === "sender.alert" ? event.sender || "" : event.contact || "")}</strong>
              <small>${event.sender && event.type !== "sender.alert" ? `→ ${escapeHtml(event.sender)} · ` : ""}${escapeHtml(new Date(event.at).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" }))}</small>
              <p>${detail(event)}</p></div>
          </li>`;
        }).join("")}</ul>`
      : '<div class="empty-state">У пошти ще нічого не приходило.</div>';
    const note = answer.polling ? "Пошти читаються кожні 5 хвилин." : "Автоматичне читання вимкнено (ESP_SEQUENCE) — лише кнопкою.";
    shown = `<p class="esp-limits-rules">${escapeHtml(note)}</p>${rows}`;
    patchHtml(body, shown);
  } catch (error) {
    if (!turn.is(mine)) return;
    const text = escapeHtml(error.status === 403 ? "Вхідні холодної пошти бачить команда з правом replies.read." : error.message);
    const retry = '<button type="button" class="text-button" data-esp-inbox-retry><i data-lucide="refresh-cw"></i><span>Повторити</span></button>';
    patchHtml(body, `<div class="${shown ? "mail-banner" : "empty-state"}"><p>${text}</p>${retry}</div>${shown}`);
  }
  refreshIcons();
}

document.getElementById("espInboxPoll")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("/api/esp/inbox/poll", { method: "POST", body: "{}" });
  } catch {
    // Said by the list below, which reloads either way.
  }
  button.disabled = false;
  await loadEspInbox();
});

document.getElementById("espInboxBody")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-esp-inbox-retry]")) void loadEspInbox();
});
