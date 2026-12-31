/** Checks the running demo: that the hub found the version by itself and sees each integration for what it is. */
const base = process.env.HUB_URL ?? "http://localhost:8080";
const expected: Record<string, string> = { otlp: "waiting", hostmetrics: "flowing", postgresql: "flowing", "redis/cache": "empty", nginx: "empty" };
let live: any;
for (let i = 0; i < 40; i++) {
  live = await fetch(`${base}/api/collector`).then((response) => response.json(), () => null);
  if (live?.receivers?.every((item: any) => item.health?.pulse === expected[item.name])) break;
  await new Promise((done) => setTimeout(done, 1500));
}
let failed = 0;
const say = (ok: boolean, text: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok    " : "FAILED"} ${text}`);
};
say(Boolean(live?.covered), `the hub read the version from the collector: ${live?.version}`);
for (const [name, pulse] of Object.entries(expected)) {
  const item = live?.receivers?.find((other: any) => other.name === name);
  say(item?.health?.pulse === pulse, `${name} is ${pulse}${item?.health?.pulse === pulse ? "" : `, but the hub says ${item?.health?.pulse}`}`);
}
const plan = await fetch(`${base}/api/upgrade`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: live?.covered ?? "latest" }) }).then((response) => response.json());
say(JSON.stringify(plan).includes("idle_conn_timeout is gone"), "the upgrade report finds the setting that the newest collector refuses");
process.exitCode = failed ? 1 : 0;
