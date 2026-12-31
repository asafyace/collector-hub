import { Catalog } from "../src/catalog.ts";
import type { Change, Confirmed, Meta, Metric, ReceiverFile, Setting } from "../src/types.ts";

/** The real catalog, loaded once for all tests in a file. */
export const real = Catalog.load();

const meta = (over: Partial<Meta> = {}): Meta => ({ type: "lamp", title: "Lamp", about: "Reads lamps.", stability: { metrics: "beta" }, distributions: ["contrib"], owners: 1, seekingOwners: false, ...over });
const settings: Setting = { keys: { endpoint: { type: "string" }, old_way: { type: "string" }, tls: { keys: { insecure: { type: "boolean" } } }, rules: { items: { keys: { name: { type: "string" } } } }, labels: { any: { type: "string" } }, extra: { open: true }, metrics: { open: true } } };
const metrics: Record<string, Metric> = { "lamp.light": { on: true, about: "Light." }, "lamp.heat": { on: false, about: "Heat." } };

/** Three releases of a made up integration: a rename in 0.2, a setting and a metric gone in 0.3. */
export function small(change: Partial<ReceiverFile> = {}, confirmed: Confirmed = {}, changes: Change[] = []): Catalog {
  const { old_way: _gone, ...left } = settings.keys!;
  const file: ReceiverFile = {
    id: "lampreceiver", repo: "contrib", uses: ["core:config/configtls"],
    meta: [{ from: 0, value: meta() }, { from: 1, value: meta({ type: "table_lamp", oldType: "lamp" }) }],
    doc: [{ from: 0, value: "# Lamp\n\n## Setup\n\nSet `endpoint` first. Use `ghost` for ghosts." }],
    settings: [{ from: 0, value: settings }, { from: 2, value: { keys: left } }],
    metrics: [{ from: 0, value: metrics }, { from: 2, value: { "lamp.glow": { on: true, about: "Glow." }, "lamp.heat": metrics["lamp.heat"]! } }],
    ...change,
  };
  const version = (name: string) => ({ name, contrib: `v${name}`, core: `v${name}`, date: "2026-01-01" });
  const counts = [0, 1, 2].map((index) => changes.filter((change) => change.version === index).length);
  return new Catalog({ versions: [version("0.1.0"), version("0.2.1"), version("0.3.0")], changes, counts }, [file], confirmed);
}

export const config = (body: string, pipelines = "metrics: {receivers: [lamp]}") => `receivers:\n  lamp:\n${body.replace(/^/gm, "    ")}\nservice:\n  pipelines: {${pipelines}}\n`;
