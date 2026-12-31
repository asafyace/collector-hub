/** Opens the running hub in a real browser, uses it like a person would, and saves pictures of what it saw. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
// @ts-ignore Installed only where this runs, see .github/workflows/test.yml.
import { chromium } from "playwright";
import { Hub } from "../src/hub.ts";
import { createApp } from "../src/server.ts";

const shots = new URL("./shots/", import.meta.url).pathname;
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch();
const problems: string[] = [];

async function visit(base: string, name: string, options: Record<string, unknown>, run: (page: any, shot: (step: string) => Promise<void>) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 1120, height: 900 }, ...options });
  const page = await context.newPage();
  page.on("console", (message: any) => message.type() === "error" && problems.push(`${name}: ${message.text()}`));
  page.on("pageerror", (error: Error) => problems.push(`${name}: ${error.message}`));
  await page.goto(base);
  await run(page, async (step) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${name} ${step}: the page is ${wide}px wider than the screen`);
    await page.screenshot({ path: `${shots}${name}_${step}.png`, fullPage: true });
  });
  await context.close();
  console.log(`ok ${name}`);
}

const live = "http://localhost:8080";
for (const colorScheme of ["light", "dark"]) {
  await visit(live, `live_${colorScheme}`, { colorScheme }, async (page, shot) => {
    await page.getByText("Gets nothing").first().waitFor();
    await page.getByText("The setting idle_conn_timeout is gone.").waitFor();
    assert.match(await page.locator("h1").innerText(), /Your collector runs 0\.\d+/);
    await shot("collector");
  });
}

const server = createApp({ hub: new Hub() }).listen(0);
await new Promise((done) => server.once("listening", done));
const alone = `http://localhost:${(server.address() as { port: number }).port}`;
for (const [size, viewport] of [["desk", { width: 1120, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  await visit(alone, size, { viewport }, async (page, shot) => {
    await page.getByLabel("Answers for version").selectOption("0.151.0");
    await page.getByRole("button", { name: "Use an example" }).click();
    await page.getByText("Stops the collector: ").waitFor();
    await page.getByText("signalfx was removed in").waitFor();
    await shot("check");
    assert.equal(await page.getByLabel("Collector configuration").inputValue(), readFileSync(new URL("../web/example.yaml", import.meta.url), "utf8"));

    await page.getByRole("link", { name: "All integrations" }).click();
    await page.getByLabel("Filter by name").fill("sql query");
    await page.getByRole("link", { name: /SQL Query/i }).click();
    await page.getByText("Renamed from sqlquery to sql_query").waitFor();
    await shot("integration");

    await page.getByRole("link", { name: "Ask", exact: true }).click();
    await page.getByLabel("Your question").fill("How do I connect to redis with a username?");
    await page.getByRole("button", { name: "Ask" }).click();
    await page.locator(".passage").first().waitFor();
    await shot("answer");
    await page.getByLabel("Your question").fill("Does the redis receiver have a dark mode?");
    await page.getByRole("button", { name: "Ask" }).click();
    await page.getByText("documentation doesn't answer this").waitFor();
    await shot("silence");
  });
}
server.close();
await browser.close();
assert.deepEqual(problems, []);
