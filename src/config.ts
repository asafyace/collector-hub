import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument } from "yaml";

export class BadConfig extends Error {}

/** The shape of a configuration: names and line numbers. Values are never copied, because some of them are passwords. */
export type Shape = { kind: "map"; entries: Entry[] } | { kind: "list"; items: Shape[] } | { kind: "switch"; on: boolean } | { kind: "value" } | { kind: "empty" };
export interface Entry {
  name: string;
  line: number;
  value: Shape;
}

/** A receiver as somebody configured it. */
export interface Used {
  /** The full name, for example redis/cache. */
  name: string;
  type: string;
  line: number;
  body: Shape;
  /** The kinds of data it is used for: metrics, logs, traces or profiles. */
  signals: string[];
}

const MAX_TEXT = 200_000;
/** An alias can repeat a large block many times, so the size after following them is limited too. */
const MAX_NODES = 20_000;

const child = (shape: Shape | undefined, name: string): Shape | undefined => (shape?.kind === "map" ? shape.entries.find((entry) => entry.name === name)?.value : undefined);

export function readShape(text: string): Shape {
  if (text.length > MAX_TEXT) throw new BadConfig("The configuration is too long");
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines, logLevel: "silent", merge: false });
  // The parser's own message quotes the text around the mistake, which can be a password.
  if (document.errors.length) throw new BadConfig(`This is not valid YAML. The problem is near line ${document.errors[0]!.linePos?.[0].line ?? 1}`);
  let count = 0;
  const convert = (node: unknown, inside: unknown[]): Shape => {
    if (++count > MAX_NODES) throw new BadConfig("The configuration is too large");
    if (inside.includes(node)) throw new BadConfig("The configuration refers to itself");
    if (isAlias(node)) return convert(node.resolve(document), [...inside, node]);
    if (isMap(node)) {
      const entries = node.items.flatMap((pair): Entry[] => {
        const name = String(isScalar(pair.key) ? pair.key.value : pair.key);
        const value = convert(pair.value, [...inside, node]);
        if (name === "<<") return (value.kind === "list" ? value.items : [value]).flatMap((part) => (part.kind === "map" ? part.entries : []));
        const start = (pair.key as { range?: [number, number, number] | null } | null)?.range?.[0] ?? 0;
        return [{ name, line: lines.linePos(start).line, value }];
      });
      return { kind: "map", entries };
    }
    if (isSeq(node)) return { kind: "list", items: node.items.map((item) => convert(item, [...inside, node])) };
    if (isScalar(node) && typeof node.value === "boolean") return { kind: "switch", on: node.value };
    return node === null || (isScalar(node) && node.value === null) ? { kind: "empty" } : { kind: "value" };
  };
  return convert(document.contents, []);
}

export function readConfig(text: string): Used[] {
  // Names of pipelines and of the receivers in them are the only values that are read.
  const shape = readShape(text);
  const receivers = child(shape, "receivers");
  if (receivers?.kind !== "map" || !receivers.entries.length) throw new BadConfig("There is no receivers section in this configuration");
  const signals = readPipelines(text);
  return receivers.entries.map(({ name, line, value }) => ({ name, line, body: value, type: name.split("/")[0]!.trim(), signals: [...(signals.get(name) ?? [])] }));
}

function readPipelines(text: string): Map<string, Set<string>> {
  const signals = new Map<string, Set<string>>();
  const pipelines = parseDocument(text, { logLevel: "silent" }).getIn(["service", "pipelines"]);
  if (!isMap(pipelines)) return signals;
  for (const { key, value } of pipelines.items) {
    const signal = String(isScalar(key) ? key.value : key).split("/")[0]!;
    const list = isMap(value) ? value.get("receivers") : undefined;
    if (isSeq(list)) for (const item of list.items) {
      const name = String(isScalar(item) ? item.value : "");
      signals.set(name, (signals.get(name) ?? new Set()).add(signal));
    }
  }
  return signals;
}

export const find = child;
