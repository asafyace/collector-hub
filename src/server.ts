import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { UnknownVersion } from "./catalog.ts";
import { BadConfig } from "./config.ts";
import { Monitor, readMetrics } from "./health.ts";
import { Hub } from "./hub.ts";
import { render } from "./render.ts";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".yaml": "text/plain; charset=utf-8" };
/** A fixed list, so a request can never reach another file. */
const FILES = new Set(["index.html", "app.js", "style.css", "example.yaml"]);
const MAX_BODY = 512 * 1024;

export interface ServerOptions {
  hub?: Hub;
  /** The metrics page of a running collector, for example http://localhost:8888/metrics */
  metricsUrl?: string | undefined;
  /** The configuration file of that collector. */
  configFile?: string | undefined;
  pollMs?: number;
  quietAfterMs?: number;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  // Asking for JSON makes a browser check with this server first, so another site can't use it.
  if (!request.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Send JSON");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "The request is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "The request is not valid JSON");
  }
}

function send(response: ServerResponse, status: number, body: string | Buffer, type = "application/json; charset=utf-8"): void {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  response.end(body);
}

/** Without a configuration in the request, the one of the connected collector is used. */
const CheckBody = z.object({ config: z.string().optional(), version: z.string().default("latest") });
const UpgradeBody = z.object({ config: z.string().optional(), from: z.string(), to: z.string().default("latest") });

export function createApp(options: ServerOptions = {}) {
  const { hub = new Hub(), metricsUrl, configFile, pollMs = 10_000 } = options;
  const monitor = new Monitor(options.quietAfterMs);
  let trouble: string | null = metricsUrl ? "Not asked yet" : null;
  let timer: NodeJS.Timeout | undefined;

  async function poll(): Promise<void> {
    try {
      const answer = await fetch(metricsUrl!, { signal: AbortSignal.timeout(5_000) });
      if (!answer.ok) throw new Error(`it answered ${answer.status}`);
      monitor.add(readMetrics(await answer.text(), Date.now()));
      trouble = null;
    } catch (error) {
      trouble = `The collector's metrics page doesn't answer: ${error instanceof Error ? error.message : "unknown reason"}`;
    }
  }

  async function connectedConfig(): Promise<string> {
    if (!configFile) throw new HttpError(400, "Send a configuration, or start the hub with COLLECTOR_CONFIG");
    return readFile(configFile, "utf8").catch(() => {
      throw new HttpError(500, "The configuration file of the collector can't be read");
    });
  }

  async function collector() {
    if (!metricsUrl && !configFile) return { connected: false };
    // Read the file first, so that everything below describes one moment.
    const config = configFile ? await connectedConfig() : null;
    const release = monitor.version;
    let covered: string | null = null;
    try {
      covered = release ? hub.catalog.versions[hub.catalog.version(release)]!.name : null;
    } catch {
      // An older or newer collector than the catalog covers. Its health can still be shown.
    }
    const checked = config === null ? [] : hub.check(config, covered ?? "latest").receivers;
    const names = [...new Set([...checked.map((item) => item.name), ...monitor.names])];
    const now = Date.now();
    return {
      connected: true, trouble, version: release, covered, hasConfig: Boolean(configFile),
      receivers: names.map((name) => ({ name, health: metricsUrl && !trouble ? monitor.health(name, now) : null, check: checked.find((item) => item.name === name) ?? null })),
    };
  }

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://hub");
    const json = (body: unknown) => send(response, 200, JSON.stringify(body));
    const version = url.searchParams.get("version") ?? "latest";
    const key = `${request.method} ${url.pathname}`;
    if (key === "GET /api/versions") return json(hub.catalog.versions.map(({ name, date }) => ({ name, date })));
    if (key === "GET /api/receivers") return json(hub.list(version));
    if (key === "GET /api/collector") return json(await collector());
    if (key === "GET /api/ask") {
      const answer = hub.ask(url.searchParams.get("q") ?? "", version, url.searchParams.get("id") ?? undefined);
      const html = <T extends { text: string; link: string }>(passages: T[]) => passages.map((passage) => ({ ...passage, html: render(passage.text, passage.link.split("#")[0]!) }));
      return json({ ...answer, passages: html(answer.passages), nearest: html(answer.nearest) });
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/receivers/")) {
      const details = hub.details(decodeURIComponent(url.pathname.slice("/api/receivers/".length)), version);
      if (!details) throw new HttpError(404, "There is no such integration");
      const { receiver } = details;
      return json({ ...details, receiver: receiver && { ...receiver, doc: undefined, html: render(receiver.doc.replace(/^# .*$/m, ""), receiver.source) } });
    }
    if (key === "POST /api/check") {
      const body = CheckBody.parse(await readJson(request));
      return json(hub.check(body.config ?? (await connectedConfig()), body.version));
    }
    if (key === "POST /api/upgrade") {
      const body = UpgradeBody.parse(await readJson(request));
      return json(hub.upgrade(body.config ?? (await connectedConfig()), body.from, body.to));
    }
    if (key === "GET /healthz") return json({ ok: true });
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (request.method === "GET" && FILES.has(file)) return send(response, 200, await readFile(join(WEB, file)), TYPES[extname(file)]!);
    throw new HttpError(404, "Not found");
  }

  const server = createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      if (response.headersSent) return response.destroy();
      const known = error instanceof HttpError ? error.status : error instanceof UnknownVersion || error instanceof BadConfig || error instanceof URIError ? 400 : error instanceof z.ZodError ? 400 : 500;
      // Never log the request itself: a configuration can hold passwords.
      if (known === 500) console.error(error instanceof Error ? error.stack : error);
      const message = error instanceof z.ZodError ? "The request is missing something" : known === 500 && !(error instanceof HttpError) ? "Something went wrong in the hub" : (error as Error).message;
      send(response, known, JSON.stringify({ error: message }));
    });
  });
  if (metricsUrl) {
    void poll();
    timer = setInterval(poll, pollMs);
    timer.unref();
  }
  server.on("close", () => clearInterval(timer));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  // Only this machine can reach it unless HOST says otherwise.
  const host = process.env.HOST ?? "127.0.0.1";
  createApp({ metricsUrl: process.env.COLLECTOR_METRICS_URL, configFile: process.env.COLLECTOR_CONFIG }).listen(port, host, () => console.log(`Open http://localhost:${port}`));
}
