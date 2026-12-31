import type { Catalog } from "./catalog.ts";
import type { Setting } from "./types.ts";

export interface Moment {
  version: string;
  events: string[];
}

/** Names of settings, without the long list of metrics. */
export function names(node: Setting | null, path: string[] = []): string[] {
  return Object.entries(node?.keys ?? {}).flatMap(([name, child]) => [[...path, name].join("."), ...(name === "metrics" || name === "resource_attributes" ? [] : names(child, [...path, name]))]);
}

const list = (items: string[]) => (items.length > 5 ? `${items.slice(0, 5).join(", ")} and ${items.length - 5} more` : items.join(", "));
const top = (items: string[]) => items.filter((item) => !items.some((other) => item.startsWith(`${other}.`)));

/** What changed in one integration, release by release, newest first. */
export function history(catalog: Catalog, id: string): Moment[] {
  const moments: Moment[] = [];
  for (let version = 1; version <= catalog.latest; version++) {
    const [before, after] = [catalog.get(id, version - 1), catalog.get(id, version)];
    const events: string[] = [];
    if (!before && after) events.push("Arrived.");
    if (before && !after) events.push("Removed.");
    if (before && after) {
      if (before.meta.type !== after.meta.type) events.push(`Renamed from ${before.meta.type} to ${after.meta.type}.${after.meta.oldType === before.meta.type ? " The old name still works." : ""}`);
      if (before.settings && after.settings) {
        const [had, has] = [names(before.settings), names(after.settings)];
        const gone = top(had.filter((name) => !has.includes(name)));
        const fresh = top(has.filter((name) => !had.includes(name)));
        if (gone.length) events.push(`Settings gone: ${list(gone)}.`);
        if (fresh.length) events.push(`New settings: ${list(fresh)}.`);
      }
      const on = (receiver: typeof before) => Object.entries(receiver.metrics).filter(([, metric]) => metric.on).map(([name]) => name);
      const [had, has] = [on(before), on(after)];
      const lost = had.filter((name) => !has.includes(name));
      const extra = has.filter((name) => !had.includes(name));
      if (lost.length) events.push(`Metrics no longer on by default: ${list(lost)}.`);
      if (extra.length) events.push(`Metrics now on by default: ${list(extra)}.`);
    }
    if (events.length) moments.push({ version: catalog.versions[version]!.name, events });
  }
  return moments.reverse();
}
