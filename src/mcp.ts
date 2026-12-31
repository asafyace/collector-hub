/** The same hub as tools for an AI assistant, over standard input and output. The assistant writes, the hub supplies the evidence. */
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { UnknownVersion } from "./catalog.ts";
import { BadConfig } from "./config.ts";
import { names } from "./history.ts";
import { Hub } from "./hub.ts";

export function createMcp(hub = new Hub()): McpServer {
  const server = new McpServer({ name: "collector-hub", version: "0.1.0" });
  const version = z.string().describe("The collector version that is running, for example 0.151.0. Ask for it instead of guessing, because the answer depends on it.");
  const reply = (make: () => unknown) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(make(), null, 1) }] };
    } catch (error) {
      if (!(error instanceof UnknownVersion || error instanceof BadConfig)) throw error;
      return { isError: true, content: [{ type: "text" as const, text: error.message }] };
    }
  };
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool("ask_docs", {
    description: "Finds what the OpenTelemetry Collector documentation of one release says. Returns the original words with a link. When answered is false, that release doesn't document it: say so.",
    inputSchema: { question: z.string().max(500), version, integration: z.string().optional().describe("For example redis. Narrows the search to one integration.") },
    annotations: readOnly,
  }, ({ question, version, integration }) => reply(() => hub.ask(question, version, integration)));

  server.registerTool("get_integration", {
    description: "One receiver as it is in one release: setup page, names of all settings, metrics, stability, and what changed in every release.",
    inputSchema: { name: z.string().describe("For example redis or sql_query"), version },
    annotations: readOnly,
  }, ({ name, version }) => reply(() => {
    const details = hub.details(name, version);
    if (!details) return { found: false };
    const { receiver, history } = details;
    return { found: true, inThisRelease: receiver !== null, ...(receiver ? { ...receiver, settings: names(receiver.settings) } : {}), history };
  }));

  server.registerTool("check_config", {
    description: "Checks the receivers in a collector configuration against one release. Finds names that don't exist there. It doesn't check values. Leave passwords out of the configuration.",
    inputSchema: { config: z.string(), version },
    annotations: readOnly,
  }, ({ config, version }) => reply(() => hub.check(config, version)));

  server.registerTool("plan_upgrade", {
    description: "What happens to this configuration between two releases: what stops the collector, what changes the data, and which changelog entries concern it. Leave passwords out of the configuration.",
    inputSchema: { config: z.string(), from: version, to: z.string().default("latest") },
    annotations: readOnly,
  }, ({ config, from, to }) => reply(() => hub.upgrade(config, from, to)));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await createMcp().connect(new StdioServerTransport());
