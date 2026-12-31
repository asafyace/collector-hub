import assert from "node:assert/strict";
import { test } from "node:test";
import { Monitor, readMetrics } from "../src/health.ts";

const page = (receiver: string, accepted: number, { refused = 0, scraped, errored = 0, suffix = "_total" }: { refused?: number; scraped?: number; errored?: number; suffix?: string } = {}) => [
  "# TYPE otelcol_receiver_accepted_metric_points counter",
  `otelcol_receiver_accepted_metric_points${suffix}{receiver="${receiver}",transport=""} ${accepted}`,
  `otelcol_receiver_refused_metric_points${suffix}{receiver="${receiver}",transport=""} ${refused}`,
  ...(scraped === undefined ? [] : [`otelcol_scraper_scraped_metric_points${suffix}{receiver="${receiver}",scraper="x"} ${scraped}`, `otelcol_scraper_errored_metric_points${suffix}{receiver="${receiver}",scraper="x"} ${errored}`]),
  'target_info{service_name="otelcol-contrib",service_version="0.151.0"} 1',
].join("\n");
const watch = (...pages: [number, string][]) => {
  const monitor = new Monitor(100);
  for (const [at, text] of pages) monitor.add(readMetrics(text, at));
  return monitor;
};

test("the version comes from the collector itself, and both spellings of the counters are read", () => {
  for (const suffix of ["_total", ""]) {
    const sample = readMetrics(page("redis", 1234.0, { suffix }), 0);
    assert.equal(sample.version, "0.151.0");
    assert.equal(sample.receivers.get("redis")!.accepted, 1234);
  }
});

test("data that arrives", () => assert.equal(watch([0, page("a", 5)]).health("a", 10).pulse, "flowing"));

test("a server that is down shows as empty, although the error counter says 0", () => {
  const health = watch([0, page("redis", 0, { scraped: 0 })], [50, page("redis", 0, { scraped: 0 })]).health("redis", 60);
  assert.equal(health.pulse, "empty");
  assert.match(health.text, /error counter still says 0/);
});

test("nobody has sent anything yet is not a failure", () => {
  assert.equal(watch([0, page("other", 1)]).health("otlp", 10).pulse, "waiting");
  assert.equal(watch([0, page("otlp", 0)]).health("otlp", 10).pulse, "waiting");
});

test("data that used to arrive", () => {
  const monitor = watch([0, page("a", 5)], [50, page("a", 9)], [100, page("a", 9)], [160, page("a", 9)]);
  assert.equal(monitor.health("a", 140).pulse, "flowing");
  assert.equal(monitor.health("a", 160).pulse, "stopped");
});

test("data that is refused, until it has been fine for a while", () => {
  const monitor = watch([0, page("a", 5)], [10, page("a", 9, { refused: 3 })]);
  assert.equal(monitor.health("a", 20).pulse, "refused");
  monitor.add(readMetrics(page("a", 30, { refused: 3 }), 120));
  assert.equal(monitor.health("a", 125).pulse, "flowing");
});

test("a restart sets the counters back and is not a stop", () => {
  const monitor = watch([0, page("a", 500)], [200, page("a", 4)]);
  assert.equal(monitor.health("a", 210).pulse, "flowing");
});

test("lines that are not ours are skipped", () => {
  const sample = readMetrics('nonsense\notelcol_receiver_accepted_spans_total{receiver="a\\"b"} 2\notelcol_receiver_accepted_spans_total{} 7\nup 1\n', 0);
  assert.deepEqual([sample.version, sample.receivers.size], [null, 1]);
});
