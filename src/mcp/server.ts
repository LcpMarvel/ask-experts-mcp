import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type { Config, Expert } from "../config/schema.js";
import { buildTool, type BuiltTool } from "./tool-builder.js";
import { callExpert } from "../llm/client.js";
import { RESPONSE_LANGUAGES, type ResponseLanguage } from "../llm/prompt.js";
import { ExpertCallError } from "../utils/errors.js";
import { log, maskKey } from "../utils/logger.js";

export interface BuildServerOptions {
  config: Config;
  version: string;
}

export function buildToolsFromConfig(config: Config): BuiltTool[] {
  const enabled = config.experts.filter((e) => e.enabled !== false);
  return enabled.map(buildTool);
}

export function logStartupSummary(config: Config, tools: BuiltTool[]): void {
  log.info(`loaded ${config.experts.length} expert(s); ${tools.length} enabled.`);
  for (const e of config.experts) {
    const status = e.enabled === false ? "disabled" : "enabled";
    log.info(
      `  - ${e.name} [${status}] provider=${e.provider} model=${e.model} key=${maskKey(e.apiKey)}`,
    );
  }
}

export async function startServer(opts: BuildServerOptions): Promise<void> {
  const { config, version } = opts;
  const tools = buildToolsFromConfig(config);
  logStartupSummary(config, tools);

  if (tools.length === 0) {
    log.warn(
      "No enabled experts found. The MCP server will start but expose 0 tools. " +
        "Check your config and environment variables.",
    );
  }

  const toolByName = new Map<string, BuiltTool>();
  for (const t of tools) toolByName.set(t.name, t);

  const server = new Server(
    { name: "ask-experts", version },
    { capabilities: { tools: {} } },
  );

  // Hoisted: tool list is immutable for the server's lifetime; build once.
  const listToolsResponse = {
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => listToolsResponse);

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: rawArgs } = req.params;
    const tool = toolByName.get(name);
    if (!tool) {
      return errorResult(`Unknown tool: ${name}`);
    }
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const question = typeof args.question === "string" ? args.question : "";
    if (!question) {
      return errorResult(`Missing required argument "question"`);
    }
    const context = typeof args.context === "string" ? args.context : undefined;
    const responseLanguage = parseLanguage(args.response_language);

    try {
      const result = await callExpert(
        tool.expert,
        tool.resolved,
        { question, context, response_language: responseLanguage },
        config.defaults,
      );
      return {
        content: [{ type: "text" as const, text: result.text }],
      };
    } catch (e) {
      const msg = formatError(tool.expert, e);
      log.error(`tool ${name} failed: ${msg}`);
      return errorResult(msg);
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info("MCP server connected over stdio.");
}

function parseLanguage(v: unknown): ResponseLanguage {
  return RESPONSE_LANGUAGES.includes(v as ResponseLanguage) ? (v as ResponseLanguage) : "zh";
}

function errorResult(text: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text }],
  };
}

function formatError(expert: Expert, e: unknown): string {
  if (e instanceof ExpertCallError) {
    return `调用 ${expert.name} 失败 [${e.code}]: ${e.message}`;
  }
  if (e instanceof Error) return `调用 ${expert.name} 失败: ${e.message}`;
  return `调用 ${expert.name} 失败: ${String(e)}`;
}
