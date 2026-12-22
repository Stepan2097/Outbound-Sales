import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";

/**
 * app/patch.js міняє лише змінене (таск 8aa7ef3a). Перевіряється у справжньому браузері:
 * фокус, набране й намальовані іконки в підробленому DOM нічого б не довели. Де браузера
 * нема (сервер викатки), тест пропускається й каже це.
 */
function browser() {
  const root = [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")].find((path) => existsSync(path));
  if (!root) return null;
  for (const name of readdirSync(root).filter((entry) => entry.startsWith("chromium_headless_shell")).sort().reverse()) {
    for (const inner of readdirSync(join(root, name))) {
      const path = join(root, name, inner, "chrome-headless-shell");
      if (existsSync(path)) return path;
    }
  }
  return null;
}

function inPage() {
  const out = {};
  const box = document.getElementById("box");
  const row = (id, text, extra = "") => `<li data-key="${id}"><img src="/p.png?${id}"><b>${text}</b>${extra}</li>`;
  const check = (name, value) => { out[name] = value; };
  return import("/patch.js").then(async ({ patchHtml }) => {
    patchHtml(box, `<ul class="l">${row(1, "a")}${row(2, "b")}${row(3, "c")}</ul>`);
    const [one, two, three] = box.querySelectorAll("li");
    const photo = two.querySelector("img");
    patchHtml(box, `<p class="note">x</p><ul class="l">${row(3, "c")}${row(2, "B")}${row(4, "d")}</ul>`);
    const now = [...box.querySelectorAll("li")];
    check("order", now.map((node) => node.textContent).join() === "c,B,d");
    check("rowsKept", now[0] === three && now[1] === two && two.querySelector("img") === photo && !one.isConnected);

    patchHtml(box, '<form data-key="anna"><textarea id="t"></textarea><input id="i" value="1"><input type="checkbox" id="c" checked></form>');
    let area = box.querySelector("textarea");
    area.focus(); area.value = "typed"; area.setSelectionRange(2, 2);
    box.querySelector("#c").checked = false;
    patchHtml(box, '<b class="new">!</b><form data-key="anna"><textarea id="t"></textarea><input id="i" value="2"><input type="checkbox" id="c" checked></form>');
    check("typedKept", box.querySelector("textarea") === area && area.value === "typed" && document.activeElement === area && area.selectionStart === 2);
    check("fieldFollows", box.querySelector("#i").value === "2" && box.querySelector("#c").checked);
    patchHtml(box, '<form data-key="anna"><textarea id="t">from screen</textarea></form>');
    check("newValueWins", area.value === "from screen");
    area.value = "secret for anna";
    patchHtml(box, '<form data-key="boris"><textarea id="t"></textarea></form>');
    check("otherPersonClean", box.querySelector("textarea") !== area && box.querySelector("textarea").value === "");
    area = box.querySelector("textarea"); area.value = "sent"; area.blur();
    patchHtml(box, '<form data-key="boris"><textarea id="t"></textarea></form>');
    check("blurredResets", area.value === "");

    patchHtml(box, '<button class="b" disabled><i data-lucide="send" class="k"></i>Go</button>');
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("data-lucide", "send"); icon.setAttribute("class", "lucide k");
    box.querySelector("i").replaceWith(icon);
    patchHtml(box, '<button class="b"><i data-lucide="send" class="k"></i>Go!</button>');
    check("iconKept", box.querySelector("svg") === icon && !box.querySelector("i") && !box.querySelector("button").disabled && box.textContent === "Go!");
    patchHtml(box, '<button class="b"><i data-lucide="check"></i>Go!</button>');
    check("iconChanged", !icon.isConnected && box.querySelector("i").dataset.lucide === "check");

    const select = (value) => `<label class="f"><select id="s">${["a", "b", "c"].map((v) => `<option value="${v}"${v === value ? " selected" : ""}>${v}</option>`).join("")}</select></label><em class="tail">${value}</em>`;
    patchHtml(box, select("a"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const list = box.querySelector(".dd-enh");
    patchHtml(box, select("b"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    check("selectKept", Boolean(list) && box.querySelectorAll(".dd-enh").length === 1 && box.querySelector(".dd-enh") === list && list.querySelector(".dd-label").textContent === "b" && box.querySelector("select").value === "b" && box.querySelector("select").style.display === "none");
    patchHtml(box, "<em class=\"tail\">z</em>");
    check("selectGone", box.innerHTML === '<em class="tail">z</em>');

    // Блок вище з'явився чи зник: сусід без ключа — той самий вузол, набране й фокус на місці.
    const form = (top) => `\n  ${top}\n  <section class="f"><textarea class="t"></textarea></section>\n  <div class="z">z</div>\n`;
    patchHtml(box, form(""));
    area = box.querySelector("textarea"); area.focus(); area.value = "typed";
    patchHtml(box, form('<p class="note">!</p>'));
    const kept = box.querySelector("textarea") === area && document.activeElement === area && area.value === "typed";
    patchHtml(box, form(""));
    check("neighbourKept", kept && box.querySelector("textarea") === area && document.activeElement === area && area.value === "typed" && !box.querySelector(".note"));

    // Випадкові перестановки: кінцевий вигляд завжди той самий, що з innerHTML.
    let seed = 7;
    const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const plain = document.createElement("div");
    let same = true;
    for (let turn = 0; turn < 400; turn += 1) {
      const html = Array.from({ length: random(8) }, () => [`<p class="a">${random(3)}</p>`, `<div>${random(3)}<span>${random(2)}</span></div>`, "text", `<b title="${random(2)}"></b>`][random(4)]).join("")
        + [...new Set(Array.from({ length: random(6) }, () => random(9)))].map((id) => `<p data-key="${id}">${random(3)}</p>${random(2) ? "<hr>" : ""}`).join("");
      patchHtml(box, html); plain.innerHTML = html;
      if (box.innerHTML !== plain.innerHTML) { same = false; out.badTurn = [turn, box.innerHTML, plain.innerHTML]; break; }
    }
    check("sameAsInnerHtml", same);
    return out;
  });
}

test("patchHtml міняє лише змінене, а вигляд дає той самий, що innerHTML", { skip: browser() ? false : "браузера для перевірки на цій машині нема" }, async (t) => {
  const page = `<!doctype html><body><div id="box"></div><script type="module">(${inPage})().then((r)=>r,(e)=>({error:String(e.stack)})).then((r)=>fetch("/done",{method:"POST",body:JSON.stringify(r)}));</script>`;
  let done;
  const result = new Promise((resolve) => { done = resolve; });
  const server = createServer((request, response) => {
    if (request.url === "/done") { let body = ""; request.on("data", (part) => { body += part; }).on("end", () => { response.end(); done(JSON.parse(body)); }); return; }
    const script = /^\/(patch|dropdown)\.js$/.exec(request.url);
    response.setHeader("Content-Type", script ? "text/javascript" : "text/html; charset=utf-8");
    response.end(script ? readFileSync(new URL(`../app/${script[1]}.js`, import.meta.url)) : page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const child = execFile(browser(), ["--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `http://127.0.0.1:${server.address().port}/`], () => {});
  t.after(() => { child.kill(); server.closeAllConnections(); server.close(); });
  const answer = await Promise.race([result, new Promise((_, reject) => setTimeout(() => reject(new Error("браузер не відповів за 40 с")), 40_000).unref())]);
  assert.equal(answer.error, undefined);
  for (const [name, value] of Object.entries(answer)) assert.equal(value, true, `${name}: ${JSON.stringify(answer.badTurn || value)}`);
  assert.equal(Object.keys(answer).length, 13);
});
