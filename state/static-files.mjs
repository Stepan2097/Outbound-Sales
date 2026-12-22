import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

// The page revalidates on every load; everything it loads comes from a URL
// that carries the release — `/r/<release>/main.js` — and is kept by the
// browser for a year (власник 17.11: «весь інтерфейс має літати»). Before,
// every one of ~90 stylesheets and modules was asked again on each load, one
// import after another. Relative imports inside the modules resolve under the
// same prefix by themselves, so one release always loads one set of files.
// A URL of an older release still answers (with the current file, revalidated),
// so a tab opened before a deployment keeps working.
const validators = new Map();
const MAX_VALIDATORS = 256;
const RELEASE_PREFIX = /^\/r\/([0-9a-f]{12})(\/.+)$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const releases = new Map();
// The deployed image's files never change while it runs, so there the release is worked out once:
// before, every one of ~90 files of a page load listed and stat'ed the whole app folder again.
const FILES_ARE_FIXED = process.env.NODE_ENV === "production";
// Every stylesheet of the page in one file, in the page's own order (Павло 22.12: «всі сторінки довго
// прогружаються»): 33 blocking requests before the first text became one.
export const STYLES_BUNDLE = "/styles/all.css";
const COMPRESSIBLE = /^(?:text\/|application\/(?:javascript|json)|image\/svg)/;
const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);
// `${release}|${path}|${encoding}` → bytes: a file is compressed once per release, not once per person.
const packed = new Map();
// `slot` → the bytes as sent and their validator: the page is put together out of 45 modules, once per release.
const built = new Map();

async function appFiles(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await appFiles(full));
    else if (entry.isFile()) found.push(full);
  }
  return found.sort();
}

/**
 * The release of the app folder: a hash of every file in it. Re-hashed only
 * when a file's size or time changed, so a local server under edit gets a new
 * release with each saved file and never serves an old module for a year.
 */
export async function appRelease(appRoot) {
  if (FILES_ARE_FIXED && releases.has(appRoot)) return releases.get(appRoot).release;
  const files = await appFiles(resolve(appRoot));
  const infos = await Promise.all(files.map((file) => stat(file)));
  const shape = files.map((file, index) => `${file}:${infos[index].size}:${infos[index].mtimeMs}`).join("\n");
  const known = releases.get(appRoot);
  if (known?.shape === shape) return known.release;
  const hash = createHash("sha256");
  for (const file of files) hash.update(file.slice(resolve(appRoot).length)).update("\0").update(await readFile(file)).update("\0");
  const release = hash.digest("hex").slice(0, 12);
  releases.set(appRoot, { shape, release });
  return release;
}

/** The page with its own files addressed by release; links elsewhere stay as they are. */
export function withRelease(html, release) {
  return String(html).replace(/(\s(?:href|src)=")\/(?!\/|r\/|api\/)([^"?#]+\.(?:js|css|svg|png|ico|webp|woff2?))"/g, `$1/r/${release}/$2"`);
}

const OWN_STYLE = /[ \t]*<link rel="stylesheet" href="\/(?!\/)([^"?#]+\.css)"\s*\/?>\n?/g;

export function pageStyles(html) {
  return [...String(html).matchAll(OWN_STYLE)].map((match) => `/${match[1]}`);
}

/** Every module the page's entry reaches by static imports — what the browser would find one import at a time. */
export async function pageModules(appRoot, entry = "/main.js") {
  const root = resolve(appRoot);
  const seen = new Set();
  const walk = async (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    const source = await readFile(join(root, path), "utf8").catch(() => "");
    const found = [...source.matchAll(/^\s*(?:import|export)\b[^"';]*?["'](\.{1,2}\/[^"']+)["']/gm)]
      .map((match) => resolve(dirname(join(root, path)), match[1]).slice(root.length).split(sep).join("/"));
    await Promise.all(found.map(walk));
  };
  await walk(entry);
  return [...seen];
}

/**
 * The page as people get it: its styles inside it — on a busy line the stylesheet stood in one queue with
 * the 44 modules and held the first text 1–3 s (Тестер 22.12), while a repeat visit gets the page as a 304
 * either way — and every module asked for at once instead of one after another.
 */
export async function packPage(html, appRoot) {
  const styles = pageStyles(html);
  if (!styles.length || !/<script[^>]+src="\/main\.js"/.test(html)) return html;
  const css = (await stylesBundle(appRoot)).toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\n\s*/g, "\n");
  let placed = false;
  const page = String(html).replace(OWN_STYLE, () => {
    if (placed) return "";
    placed = true;
    return `    <style>${css}</style>\n`;
  });
  const preload = (await pageModules(appRoot)).map((path) => `    <link rel="modulepreload" href="${path}" />\n`).join("");
  return page.replace("  </head>", `${preload}  </head>`);
}

async function stylesBundle(appRoot) {
  const styles = pageStyles(await readFile(join(resolve(appRoot), "index.html"), "utf8"));
  if (!styles.length) return null;
  const parts = await Promise.all(styles.map(async (path) => `/* ${path} */\n${await readFile(join(resolve(appRoot), path), "utf8")}`));
  return Buffer.from(parts.join("\n"));
}

function acceptedEncoding(request) {
  const accepted = String(request.headers["accept-encoding"] || "").toLowerCase().split(",").map((entry) => entry.trim());
  const takes = (name) => accepted.some((entry) => entry === name || (entry.startsWith(`${name};`) && !/q=0(?:\.0*)?$/.test(entry)));
  return takes("br") ? "br" : takes("gzip") ? "gzip" : "";
}

async function pack(bytes, encoding, key) {
  if (key && packed.has(key)) return packed.get(key);
  const body = encoding === "br"
    ? await brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
    : await gzipped(bytes, { level: 9 });
  if (key) {
    packed.set(key, body);
    if (packed.size > MAX_VALIDATORS * 2) packed.delete(packed.keys().next().value);
  }
  return body;
}

/** Compress the page's files before the first person asks: a new release starts warm. */
export async function warmStatic(appRoot, contentType) {
  const quiet = { writeHead() {}, end() {} };
  const release = await appRelease(appRoot);
  const paths = ["/", ...[STYLES_BUNDLE, ...await pageModules(appRoot)].map((path) => `/r/${release}${path}`)];
  for (const path of paths) await serveStaticFile({ method: "GET", headers: { "accept-encoding": "br" } }, quiet, appRoot, path, contentType);
}

export async function serveStaticFile(request, response, appRoot, pathname, contentType) {
  const versioned = RELEASE_PREFIX.exec(pathname);
  if (versioned) pathname = versioned[2];
  const page = pathname === "/" || pathname === "/index.html";
  const release = versioned || page ? await appRelease(appRoot).catch(() => null) : null;
  const immutable = Boolean(versioned && release && versioned[1] === release);
  const bundle = pathname === STYLES_BUNDLE;
  const filePath = resolve(appRoot, `.${page || bundle ? "/index.html" : pathname}`);
  if (!filePath.startsWith(resolve(appRoot) + sep)) return false;
  let info;
  try { info = await stat(filePath); } catch { return false; }
  if (!info.isFile()) return false;
  const type = bundle ? "text/css; charset=utf-8" : contentType(filePath);
  const encoding = COMPRESSIBLE.test(type) ? acceptedEncoding(request) : "";
  const slot = `${filePath}|${bundle ? "styles" : ""}`;
  const revision = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${page || bundle ? release : ""}`;
  const incoming = String(request.headers["if-none-match"] || "");
  const matches = (etag) => ["GET", "HEAD"].includes(request.method) && incoming.split(",").some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag);
  const headers = (etag) => ({
    "Content-Type": type, "Cache-Control": immutable ? IMMUTABLE : "public, no-cache",
    ETag: etag, "Last-Modified": info.mtime.toUTCString(), ...(COMPRESSIBLE.test(type) ? { Vary: "Accept-Encoding" } : {})
  });
  const cached = validators.get(slot);
  if (cached?.revision === revision && (!bundle || release) && matches(cached.etag)) {
    response.writeHead(304, headers(cached.etag));
    response.end();
    return true;
  }
  // Hash and send the same buffer. A release replaced between stat/read/send
  // must not get another release's strong validator or Content-Length.
  const kept = FILES_ARE_FIXED && release ? built.get(slot) : null;
  let bytes = kept?.bytes;
  if (!kept) try { bytes = bundle ? await stylesBundle(appRoot) : await readFile(filePath); } catch { return false; }
  if (!bytes) return false;
  if (page && release && !kept) bytes = Buffer.from(withRelease(await packPage(bytes.toString("utf8"), appRoot), release));
  const etag = kept?.etag || `"${createHash("sha256").update(bytes).digest("hex")}"`;
  if (FILES_ARE_FIXED && release && !kept && COMPRESSIBLE.test(type)) built.set(slot, { bytes, etag });
  validators.set(slot, { revision, etag });
  if (validators.size > MAX_VALIDATORS) validators.delete(validators.keys().next().value);
  if (matches(etag)) {
    response.writeHead(304, headers(etag));
    response.end();
    return true;
  }
  // The validator names the content, so the same bytes compressed for another browser carry it weakly.
  let sent = bytes;
  let extra = {};
  if (encoding && bytes.length > 1024) {
    sent = await pack(bytes, encoding, `${etag}|${encoding}`);
    extra = { "Content-Encoding": encoding, ETag: `W/${etag}` };
  }
  response.writeHead(200, { ...headers(etag), ...extra, "Content-Length": sent.length });
  response.end(request.method === "HEAD" ? undefined : sent);
  return true;
}
