/**
 * Замок на мережу для стенда: підвантажується в процес сервера раніше за server.mjs.
 *
 * З процесу досяжні лише два порти цього ж комп'ютера: база стенда і сам сервер (він кличе
 * себе для інструментів MCP). Усе решта зупиняється до з'єднання, з рядком у журналі
 * STAND_NETWORK_LOG: інтернет, SMTP, DNS, інші порти localhost (там може стояти справжній
 * Anty з живими акаунтами LinkedIn) і запуск сторонніх програм.
 */
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

// Запуск стенда обірвали (закрите вікно термінала, SIGKILL): сервер сам себе не переживає.
const launcher = process.ppid;
setInterval(() => { if (process.ppid !== launcher) process.exit(0); }, 1000).unref();

const LOG = process.env.STAND_NETWORK_LOG || "";
const PORTS = new Set(String(process.env.STAND_OPEN_PORTS || "").split(",").filter(Boolean));
const LOCAL = new Set(["127.0.0.1", "localhost", "::1"]);

function stop(what) {
  if (LOG) fs.appendFileSync(LOG, `${new Date().toISOString()} ${what}\n`);
  return Object.assign(new Error(`Стенд без мережі: зупинено ${what}`), { code: "ESTANDOFFLINE" });
}

const allowed = (host, port) => LOCAL.has(String(host || "localhost")) && PORTS.has(String(port));

// Адреса запиту цілком видна лише тут (нижче вже самі вузол і порт); рядок запиту не пишемо, там бувають ключі.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (/^https?:$/.test(url.protocol) && !allowed(url.hostname.replace(/^\[|\]$/g, ""), url.port || (url.protocol === "https:" ? 443 : 80))) {
    throw stop(`${init?.method || input?.method || "GET"} ${url.origin}${url.pathname}`);
  }
  return realFetch(input, init);
};

// Нижній рівень: fetch, http, https, tls і голі TCP-з'єднання всі приходять сюди.
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === "object" ? first : { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
  if (options.path || !allowed(options.host, options.port)) {
    process.nextTick(() => this.destroy(stop(`з'єднання ${options.path || `${options.host || "localhost"}:${options.port}`}`)));
    return this;
  }
  return realConnect.apply(this, args);
};

const isLocalName = (name) => LOCAL.has(String(name));
for (const name of Object.keys(dns).filter((key) => /^(lookup|resolve|reverse)/.test(key))) {
  const real = dns[name];
  if (typeof real !== "function") continue;
  dns[name] = (host, ...rest) => (isLocalName(host) ? real(host, ...rest) : process.nextTick(rest.at(-1), stop(`DNS ${host}`)));
}
for (const name of Object.keys(dnsPromises).filter((key) => /^(lookup|resolve|reverse)/.test(key))) {
  const real = dnsPromises[name];
  if (typeof real !== "function") continue;
  dnsPromises[name] = async (host, ...rest) => { if (isLocalName(host)) return real(host, ...rest); throw stop(`DNS ${host}`); };
}
for (const Resolver of [dns.Resolver, dnsPromises.Resolver]) {
  for (const name of Object.getOwnPropertyNames(Resolver.prototype).filter((key) => /^(resolve|reverse)/.test(key))) {
    Resolver.prototype[name] = (host) => { throw stop(`DNS ${host}`); };
  }
}
dgram.Socket.prototype.send = () => { throw stop("UDP"); };
dgram.Socket.prototype.connect = () => { throw stop("UDP"); };
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  childProcess[name] = (command) => { throw stop(`запуск програми ${String(command).split(/\s/)[0]}`); };
}
syncBuiltinESMExports();
