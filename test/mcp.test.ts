import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("an assistant can use the four tools over standard input and output", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../src/mcp.ts", import.meta.url))] }));
  const call = async (name: string, input: Record<string, unknown>) => {
    const result: any = await client.callTool({ name, arguments: input });
    return { error: result.isError === true, text: result.content[0].text as string };
  };
  try {
    assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), ["ask_docs", "check_config", "get_integration", "plan_upgrade"]);
    assert.equal(JSON.parse((await call("ask_docs", { question: "Which journald units can I pick?", version: "0.160.0" })).text).answered, true);
    assert.equal(JSON.parse((await call("get_integration", { name: "sqlquery", version: "0.151.0" })).text).meta.type, "sqlquery");
    assert.match((await call("check_config", { config: "receivers: {redis: {pasword: x}}", version: "0.160" })).text, /"maybe": "password"/);
    assert.match((await call("plan_upgrade", { config: "receivers: {signalfx: }", from: "0.151" })).text, /no longer has signalfx/);
    const wrong = await call("ask_docs", { question: "x", version: "9.9.9" });
    assert.deepEqual([wrong.error, /covers 0.150.1 to/.test(wrong.text)], [true, true]);
  } finally {
    await client.close();
  }
});
