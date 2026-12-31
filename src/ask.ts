import { bare, type Catalog, type Receiver } from "./catalog.ts";
import type { Setting } from "./types.ts";

export interface Passage {
  id: string;
  title: string;
  /** Where in the page it stands, for example "Configuration > TLS". */
  heading: string;
  /** The words of the documentation, unchanged. */
  text: string;
  kind: "page" | "setting" | "metric";
  link: string;
}

export interface Answer {
  version: string;
  /** False when nothing in the documentation of this version covers the question well enough. */
  answered: boolean;
  passages: (Passage & { newer?: string })[];
  /** Without an answer: the parts of the page that come nearest. They are a place to look and not an answer. */
  nearest: Passage[];
  /** What the question seems to be about, or the closest integrations when there is no answer. */
  about: { id: string; type: string; title: string }[];
}

const MAX_PASSAGE = 1100;
const STOP = new Set("a an and any are as at be been but by can could do does for from get has have how i if in into is it its me my need of on or our should so some that the their then there these this to use used using want was we collect monitor what when where which who why will with without would you your collector opentelemetry otel receiver receivers integration integrations tell show shows please exactly pick many much answer put way possible want happen know".split(" "));
/** Words people use for things the documentation calls something else. */
const SAME: Record<string, string> = {
  postgres: "postgresql", pg: "postgresql", k8s: "kubernetes", mssql: "sqlserver", authenticate: "auth", authentication: "auth", login: "auth",
  credentials: "password", cert: "certificate", certs: "certificate", often: "interval", frequency: "interval", frequently: "interval", permission: "grant", permissions: "grant",
  privileges: "grant", rights: "grant", rename: "name", turn: "enable", activate: "enable", tail: "file", ssl: "tls", encrypt: "tls", encrypted: "tls",
};

function stem(word: string): string {
  if (word.length < 5) return word;
  return word.replace(/(ies)$/, "y").replace(/(sses)$/, "ss").replace(/([^s])s$/, "$1").replace(/(ing|ed)$/, "").replace(/e$/, "");
}

export function words(text: string): string[] {
  const result: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9_.]+/g) ?? []) {
    const word = raw.replace(/^[._]+|[._]+$/g, "");
    // A setting such as collection_interval counts as itself and as its parts.
    const parts = /[_.]/.test(word) ? [word, ...word.split(/[_.]/)] : [word];
    for (const part of parts) if (part.length > 1 && !STOP.has(part)) result.push(part === word && /[_.]/.test(word) ? word : stem(SAME[part] ?? part));
  }
  return result;
}

/** Cuts a page at its headings, and long sections at empty lines, never inside a block of code. */
export function sections(doc: string): { heading: string; text: string }[] {
  const result: { heading: string; text: string }[] = [];
  const trail: string[] = [];
  let block: string[] = [];
  let size = 0;
  let fenced = false;
  const flush = () => {
    const text = block.join("\n").trim();
    if (text) result.push({ heading: trail.filter(Boolean).slice(1).join(" > "), text });
    block = [];
    size = 0;
  };
  for (const line of doc.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      trail.length = Math.max(level - 1, 0);
      trail[level - 1] = heading[2]!.replace(/[`*]/g, "");
      continue;
    }
    if (!fenced && !line.trim() && size > MAX_PASSAGE) flush();
    block.push(line);
    size += line.length + 1;
  }
  flush();
  return result;
}

/** Rows of a table and points of a list that start with a name in code. Pages describe most settings this way. */
export function entries(text: string): { name: string; text: string }[] {
  const result: { name: string; text: string }[] = [];
  let fenced = false;
  let open = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const row = /^\s*\|\s*`([^`|]+)`\s*\|(.*)\|\s*$/.exec(line);
    const point = /^\s*[-*]\s+`([^`]+)`(.*)$/.exec(line);
    if (row) {
      const cells = row[2]!.split(/(?<!\\)\|/).map((cell) => cell.trim()).filter(Boolean);
      result.push({ name: row[1]!, text: [`\`${row[1]}\``, ...cells].join(" · ") });
      open = false;
    } else if (point) {
      result.push({ name: point[1]!, text: line.trim().replace(/^[-*]\s+/, "") });
      open = true;
    } else if (open && /^\s{2,}\S/.test(line)) result.at(-1)!.text += ` ${line.trim()}`;
    else open = false;
  }
  return result;
}

function settingsOf(node: Setting, path: string[] = []): { path: string; about: string }[] {
  return Object.entries(node.keys ?? {}).flatMap(([name, child]) => {
    if (name === "metrics" || name === "resource_attributes") return [];
    const here = child.about ? [{ path: [...path, name].join("."), about: child.about }] : [];
    return [...here, ...(path.length < 3 ? settingsOf(child, [...path, name]) : [])];
  });
}

export const anchor = (heading: string) => heading.split(" > ").at(-1)!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

export function passagesOf(receiver: Receiver): Passage[] {
  const { id, meta, source } = receiver;
  const base = { id, title: meta.title };
  const pages = sections(receiver.doc).map(({ heading, text }): Passage => ({ ...base, heading, text, kind: "page", link: heading ? `${source}#${anchor(heading)}` : source }));
  const rows = pages.flatMap((page) => entries(page.text).map(({ name, text }): Passage => ({ ...page, heading: page.heading ? `${page.heading} > ${name}` : name, text, kind: "setting" })));
  const told = new Set(rows.map((row) => row.heading.split(" > ").at(-1)!));
  // The page explains a setting better than the schema, so the schema only fills the gaps.
  const settings = receiver.settings ? settingsOf(receiver.settings).filter(({ path }) => !told.has(path) && !told.has(path.split(".").at(-1)!)) : [];
  return [
    ...pages,
    ...rows,
    ...settings.map(({ path, about }): Passage => ({ ...base, heading: path, text: about, kind: "setting", link: source.replace("README.md", "config.schema.yaml") })),
    ...Object.entries(receiver.metrics).map(([name, metric]): Passage => ({
      ...base, heading: name, kind: "metric", link: source.replace("README.md", "metadata.yaml"),
      text: `${metric.about}${metric.unit ? ` Unit: ${metric.unit}.` : ""} ${metric.on ? "On by default." : "Off by default."}`,
    })),
  ];
}

/**
 * How much of the question one passage has to cover before it counts as an answer, weighed by how rare the
 * words are. Chosen on the "tune" half of eval/questions.json. Less is enough once the integration is known.
 */
export const limits = { named: 0.35, open: 0.5, title: 1, setup: 1.3 };

interface Indexed {
  passage: Passage;
  counts: Map<string, number>;
  length: number;
  named: Set<string>;
}

/** Ranks the passages of one release with BM25, a word count formula from 1994 that needs no model and no key. */
export class Library {
  private readonly items: Indexed[] = [];
  private readonly seenIn = new Map<string, number>();
  private readonly average: number;
  private readonly receivers: Receiver[];
  private readonly catalog: Catalog;
  private readonly version: number;

  constructor(catalog: Catalog, version: number) {
    this.catalog = catalog;
    this.version = version;
    this.receivers = catalog.all(version);
    for (const receiver of this.receivers) {
      const title = words(`${receiver.meta.title} ${receiver.meta.type}`);
      for (const passage of passagesOf(receiver)) {
        const counts = new Map<string, number>();
        const add = (list: string[], weight: number) => list.forEach((word) => counts.set(word, (counts.get(word) ?? 0) + weight));
        const body = words(passage.text);
        const heading = words(passage.heading);
        add(body, 1);
        add(heading, 2);
        add(title, 1);
        if (passage.kind === "metric") add(["metric"], 1);
        for (const word of counts.keys()) this.seenIn.set(word, (this.seenIn.get(word) ?? 0) + 1);
        this.items.push({ passage, counts, length: body.length + heading.length, named: new Set(title) });
      }
    }
    this.average = this.items.reduce((sum, item) => sum + item.length, 0) / Math.max(1, this.items.length);
  }

  private weight(word: string): number {
    const seen = this.seenIn.get(word) ?? 0;
    return Math.log(1 + (this.items.length - seen + 0.5) / (seen + 0.5));
  }

  /** Integrations that the question calls by name. */
  named(question: string): Receiver[] {
    const asked = question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const runs = new Set(asked.flatMap((_, start) => [1, 2, 3, 4].map((size) => asked.slice(start, start + size).map((word) => (word === "mssql" ? "sqlserver" : word === "postgres" || word === "pg" ? "postgresql" : word === "kubernetes" ? "k8s" : word)).join(""))));
    const plain = new Set(["file", "sql", "journal", "process"]);
    const matches = this.receivers.flatMap((receiver) => {
      const names = [receiver.meta.type, receiver.meta.oldType ?? "", receiver.meta.title, receiver.id].map(bare).filter((name) => name.length > 2 && !plain.has(name));
      const best = names.filter((name) => runs.has(name)).sort((a, b) => b.length - a.length)[0];
      return best ? [{ receiver, best }] : [];
    });
    // "kafka metrics" means kafka_metrics and not also kafka.
    return matches.filter(({ best }) => !matches.some((other) => other.best !== best && other.best.includes(best))).map(({ receiver }) => receiver);
  }

  ask(question: string, only?: string): Answer {
    const version = this.catalog.versions[this.version]!.name;
    const asked = [...new Set(words(question))];
    const named = only ? this.receivers.filter((receiver) => receiver.id === only) : this.named(question);
    const scope = new Set(named.map((receiver) => receiver.id));
    // The name of the integration chooses the page. The other words have to be answered by the text.
    const names = new Set(named.flatMap((receiver) => words(`${receiver.meta.title} ${receiver.meta.type} ${receiver.meta.oldType ?? ""}`)));
    const matter = asked.filter((word) => !names.has(word));
    // "How do I" is a question about setting something up, so those parts of the page go first.
    const setup = /\bhow (do|can|to|should)\b/i.test(question);
    const total = matter.reduce((sum, word) => sum + this.weight(word), 0);
    const ranked = this.items
      .filter((item) => !scope.size || scope.has(item.passage.id))
      .map((item) => {
        let score = 0;
        let covered = 0;
        for (const word of scope.size ? matter : asked) {
          const count = item.counts.get(word);
          if (!count) continue;
          const weight = this.weight(word);
          covered += weight;
          score += (weight * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * item.length) / this.average));
        }
        // A passage that covers the whole question beats a short one that repeats a single word of it.
        const share = total ? covered / total : 0;
        const likely = setup && /config|getting started|example|setup|prerequisite/i.test(item.passage.heading) ? limits.setup : 1;
        return { passage: item.passage, score: score * share * likely * (scope.size ? 1 : 1 + limits.title * [...item.named].filter((word) => asked.includes(word)).length / item.named.size), share };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    const about = (list: Receiver[]) => list.slice(0, 5).map(({ id, meta }) => ({ id, type: meta.type, title: meta.title }));
    const best = ranked[0];
    const least = scope.size ? limits.named : limits.open;
    // A question that is only a name gets the start of its page.
    if (named.length && !matter.length) {
      const first = this.items.find((item) => item.passage.id === named[0]!.id)?.passage;
      return { version, answered: Boolean(first), passages: first ? [first] : [], nearest: [], about: about(named) };
    }
    if (!best || best.share < least) {
      const close = [...new Set(ranked.slice(0, 20).map((item) => item.passage.id))].map((id) => this.receivers.find((receiver) => receiver.id === id)!);
      return { version, answered: false, passages: [], nearest: named.length ? ranked.slice(0, 3).map((item) => item.passage) : [], about: about(named.length ? named : close) };
    }
    const passages = ranked.filter((item) => item.score > best.score * 0.6 && item.share >= least * 0.8).slice(0, 3).map((item) => this.withNews(item.passage));
    const ids = [...new Set(passages.map((passage) => passage.id))];
    return { version, answered: true, passages, nearest: [], about: about(named.length ? named : ids.map((id) => this.receivers.find((receiver) => receiver.id === id)!)) };
  }

  /** Says so when the newest release no longer has the same words. */
  private withNews(passage: Passage): Passage & { newer?: string } {
    const latest = this.catalog.latest;
    if (this.version === latest) return passage;
    const now = this.catalog.get(passage.id, latest);
    const same = now && passagesOf(now).some((other) => other.kind === passage.kind && other.text === passage.text);
    return same ? passage : { ...passage, newer: this.catalog.versions[latest]!.name };
  }
}
