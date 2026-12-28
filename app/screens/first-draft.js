// Яка чернетка LinkedIn стоїть у картці «Нових» і чиє джерело показувати поруч (таск 603b2de9).
// Текст і джерело завжди беруться з одного запису: інакше продавець перевіряє не ту статтю.

/**
 * Другові, що прийняв запит, показуємо його збережене перше повідомлення, разом з його ж фреймом;
 * `item.rewritten`: у цій картці попросили переписати, тож діє нова чернетка картки. Інакше чернетка картки.
 */
export function cardDraft(item) {
  const friend = item?.rewritten ? null : item?.linkedin?.friends?.find((row) => row.draft);
  if (friend) return { text: friend.draft, frame: friend.draftFrame || null, first: true };
  return { text: item?.drafts?.linkedin?.body || "", frame: item?.drafts?.frame || null, first: false };
}

/** Чому джерела поруч немає, коли воно не про текст у полі; порожньо: джерело показуємо. `basis`: з якої чернетки цей текст. */
export function sourceGap(item, text, basis) {
  if (!String(text || "").trim()) return "";
  const draft = cardDraft(item);
  if (draft.text !== text && draft.text !== basis) return "Текст у полі не з останньої чернетки AI, тому її джерело сховано: звірте факти самі або перепишіть.";
  if (draft.first && !draft.frame) return "Це перше повідомлення написано без перевіреного джерела: звірте факти самі або перепишіть.";
  return "";
}
