// «Прогрів LinkedIn» → «Як іде розсилка»: конвеєр від черги до відповіді —
// у черзі, запрошено, прийняли, ми написали, відповіли. Переїхав сюди з
// «Головної» (12.10, власник: «це перенести в розділ прогрів лінкедін»).
// Ті самі числа, що й раніше, з того самого /api/warmup/home.

import { onCacheReset, recallScreen, rememberScreen } from "../cache.js";
import { answerTurn, escapeHtml, onScreen, patchHtml, refreshIcons } from "../core.js";
import { warmupApi, warmupCount } from "./warmup-accounts.js";

// Конвеєр автозапитів прогріву — на «Прогріві» (з кампаніями лідгенів не пов'язаний, Марко 16.10).
onScreen("warmup", { open: () => void loadWarmupFunnel() });

// The funnel itself — moved here from home.js when «LinkedIn · огляд» was removed (15.10).
function homePercent(part, whole) {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "";
}

const HOME_STEPS = [
  { key: "queued", label: "У черзі", hint: "з папок кампаній, ще не запрошені" },
  { key: "invited", label: "Запрошено", hint: "запит на контакт надіслано" },
  { key: "accepted", label: "Прийняли", hint: "у контактах акаунта" },
  { key: "written", label: "Ми написали", hint: "перше повідомлення пішло" },
  { key: "replied", label: "Відповіли", hint: "написали у відповідь" }
];

/** Без даних — ті самі п'ять плиток із «—»: блок одразу має свою висоту. */
export function homeFunnelHtml(data) {
  if (!data) data = {};
  const funnel = data.funnel || {};
  const today = data.today || {};
  const extra = {
    invited: today.invited ? `+${warmupCount(today.invited)} сьогодні` : "",
    accepted: homePercent(funnel.accepted, funnel.invited) ? `${homePercent(funnel.accepted, funnel.invited)} запрошених` : "",
    written: data.toWriteTotal ? `${warmupCount(data.toWriteTotal)} чекають на повідомлення` : "",
    replied: today.replied ? `+${warmupCount(today.replied)} сьогодні` : (homePercent(funnel.replied, funnel.accepted) ? `${homePercent(funnel.replied, funnel.accepted)} прийнятих` : "")
  };
  return `<ol class="home-funnel">${HOME_STEPS.map((step) => `
    <li class="home-step is-${step.key}">
      <span class="home-step-label">${escapeHtml(step.label)}</span>
      <strong class="home-step-value">${data.funnel ? warmupCount(Number(funnel[step.key]) || 0) : "—"}</strong>
      <span class="home-step-hint">${escapeHtml(extra[step.key] || step.hint)}</span>
    </li>`).join("")}</ol>`;
}

let funnel = { data: null, error: "" };
const turn = answerTurn();
onCacheReset(() => {
  turn.next();
  funnel = { data: null, error: "" };
  renderWarmupFunnel();
});

/** У пам'ять вкладки йдуть лише числа: людей, яким час писати, відповідь теж несе. */
const funnelNumbers = ({ funnel: steps, today, toWriteTotal }) => ({ funnel: steps, today, toWriteTotal });

export async function loadWarmupFunnel() {
  const root = document.getElementById("warmupFunnelPanel");
  if (!root) return;
  if (!funnel.data) {
    funnel = { data: recallScreen("warmup-funnel")?.value || null, error: "" };
    renderWarmupFunnel();
  }
  const mine = turn.next();
  try {
    const data = funnelNumbers(await warmupApi("/home"));
    if (!turn.is(mine)) return;
    funnel = { data, error: "" };
    rememberScreen("warmup-funnel", data);
  } catch (error) {
    if (!turn.is(mine)) return;
    funnel = { ...funnel, error: error?.message || "Не вдалося прочитати." };
  }
  renderWarmupFunnel();
}

export function renderWarmupFunnel() {
  const root = document.getElementById("warmupFunnelPanel");
  if (!root) return;
  const data = funnel.data;
  const subtitle = data?.today
    ? `Сьогодні: ${warmupCount(data.today.invited || 0)} запрошень, ${warmupCount(data.today.replied || 0)} відповідей`
    : funnel.error ? "" : "Рахуємо...";
  const failed = funnel.error
    ? `<span>Не оновилось: ${escapeHtml(funnel.error)}</span><button class="text-button" type="button" data-warmup-funnel-refresh>Повторити</button>`
    : "";
  // Без свого заголовка: це конвеєр автозапитів, і стоїть під їхнім заголовком (власник 25.11).
  patchHtml(root, `
    <div class="warmup-funnel-head">
      ${subtitle ? `<span>${escapeHtml(subtitle)}</span>` : ""}${failed}
      <button class="icon-button" type="button" data-warmup-funnel-refresh title="Оновити числа" aria-label="Оновити числа"><i data-lucide="refresh-cw"></i></button>
    </div>
    ${homeFunnelHtml(data)}`);
  refreshIcons(root);
}

// На документі: блок конвеєра з'являється з шаблоном автозапитів, уже після цього модуля.
document.addEventListener("click", (event) => {
  if (event.target.closest("[data-warmup-funnel-refresh]")) void loadWarmupFunnel();
});
