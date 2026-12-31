/** What a running collector says about its receivers on its own metrics page. */
export interface Counters {
  accepted: number;
  refused: number;
  failed: number;
  scraped: number;
  errored: number;
  /** It asks for data by itself, on a timer, instead of waiting for somebody to send it. */
  scrapes: boolean;
}

export interface Sample {
  at: number;
  /** From target_info. Null when the page doesn't say it. */
  version: string | null;
  receivers: Map<string, Counters>;
}

/**
 * flowing   data arrives
 * stopped   data arrived before, and nothing new for a while
 * empty     it keeps asking and has never got anything
 * refused   data arrives and the collector doesn't take all of it
 * waiting   nobody has sent anything yet
 */
export type Pulse = "flowing" | "stopped" | "empty" | "refused" | "waiting";

export interface Health {
  pulse: Pulse;
  text: string;
  accepted: number;
}

/** Reads the Prometheus text format, only the lines we use. */
export function readMetrics(text: string, at: number): Sample {
  const receivers = new Map<string, Counters>();
  let version: string | null = null;
  for (const line of text.split("\n")) {
    const match = /^([a-zA-Z_:][\w:]*)\{(.*)\}\s+(\S+)/.exec(line);
    if (!match) continue;
    const labels = Object.fromEntries([...match[2]!.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map((label) => [label[1]!, label[2]!]));
    if (match[1] === "target_info") version = labels.service_version || null;
    // Older releases end these names with _total and newer ones don't.
    const name = /^otelcol_(receiver_accepted|receiver_refused|receiver_failed|scraper_scraped|scraper_errored)_(spans|metric_points|log_records|profile_samples)(_total)?$/.exec(match[1]!);
    if (!name || !labels.receiver) continue;
    const counters = receivers.get(labels.receiver) ?? { accepted: 0, refused: 0, failed: 0, scraped: 0, errored: 0, scrapes: false };
    receivers.set(labels.receiver, counters);
    const key = name[1]!.split("_")[1] as "accepted" | "refused" | "failed" | "scraped" | "errored";
    counters[key] += Number(match[3]) || 0;
    if (name[1]!.startsWith("scraper")) counters.scrapes = true;
  }
  return { at, version, receivers };
}

interface Track {
  accepted: number;
  lost: number;
  /** When the accepted count last went up. */
  grew: number;
  /** When data was last refused or failed. */
  hurt: number;
}

export class Monitor {
  private readonly tracks = new Map<string, Track>();
  private last: Sample | null = null;
  private readonly quietAfter: number;
  constructor(quietAfterMs = 120_000) {
    this.quietAfter = quietAfterMs;
  }

  get version(): string | null {
    return this.last?.version ?? null;
  }

  get names(): string[] {
    return [...(this.last?.receivers.keys() ?? [])];
  }

  add(sample: Sample): void {
    for (const [name, counters] of sample.receivers) {
      const before = this.tracks.get(name);
      const lost = counters.refused + counters.failed;
      const seen = before ?? { accepted: 0, lost: 0, grew: -Infinity, hurt: -Infinity };
      // A lower count means the collector restarted, so what it shows now is new.
      const restarted = counters.accepted < seen.accepted || lost < seen.lost;
      const growing = restarted ? counters.accepted > 0 : counters.accepted > seen.accepted;
      const hurting = restarted ? lost > 0 : lost > seen.lost;
      this.tracks.set(name, { accepted: counters.accepted, lost, grew: growing ? sample.at : seen.grew, hurt: hurting ? sample.at : seen.hurt });
    }
    this.last = sample;
  }

  health(name: string, now: number): Health {
    const track = this.tracks.get(name);
    const counters = this.last?.receivers.get(name);
    if (!track || !counters) return { pulse: "waiting", accepted: 0, text: "Nobody has sent it anything yet." };
    const { accepted } = counters;
    if (now - track.hurt < this.quietAfter) return { pulse: "refused", accepted, text: `Data arrives, and the collector failed to pass on ${track.lost.toLocaleString("en")} items so far. Look at what comes after it in the pipeline.` };
    if (accepted === 0) {
      return counters.scrapes
        ? { pulse: "empty", accepted, text: `It keeps asking and gets nothing back.${counters.errored === 0 ? " The collector's own error counter still says 0, so an alert on errors stays silent. The reason is in its log." : ""}` }
        : { pulse: "waiting", accepted, text: "Nobody has sent it anything yet." };
    }
    const idle = now - track.grew;
    if (idle >= this.quietAfter) return { pulse: "stopped", accepted, text: `Nothing new for ${Math.floor(idle / 60_000)} minutes, after ${accepted.toLocaleString("en")} items.` };
    return { pulse: "flowing", accepted, text: `${accepted.toLocaleString("en")} items so far.` };
  }
}
