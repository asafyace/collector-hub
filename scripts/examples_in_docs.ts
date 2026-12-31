import { parse, stringify } from "yaml";
import type { Catalog } from "../src/catalog.ts";

/** Every configuration of a receiver that the pages of one release show, each as a complete file. */
export function examples(catalog: Catalog, version: number): { name: string; text: string }[] {
  const found = new Map<string, string>();
  for (const receiver of catalog.all(version)) {
    if (!receiver.meta.distributions.includes("contrib")) continue;
    for (const [, block] of receiver.doc.matchAll(/```ya?ml\s*\n([\s\S]*?)```/g)) {
      let receivers: Record<string, unknown> | undefined;
      try {
        receivers = parse(block!, { logLevel: "silent" })?.receivers;
      } catch {
        continue; // Some examples hold "..." or two documents, and nobody could paste those.
      }
      const signal = Object.keys(receiver.meta.stability)[0]!;
      for (const [name, body] of Object.entries(receivers ?? {})) {
        found.set(stringify({ receivers: { [name]: body }, exporters: { debug: null }, service: { pipelines: { [signal]: { receivers: [name], exporters: ["debug"] } } } }), name);
      }
    }
  }
  return [...found].map(([text, name]) => ({ name, text }));
}
