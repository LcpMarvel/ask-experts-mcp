import { loadConfig } from "./config/loader.js";
import { startServer, buildToolsFromConfig } from "./mcp/server.js";
import { ConfigError, ExpertCallError } from "./utils/errors.js";
import { log, setLogLevel } from "./utils/logger.js";
import { providerDisplayName } from "./mcp/tool-builder.js";
import { maskKey } from "./utils/logger.js";
import { callExpert } from "./llm/client.js";
import type { Config } from "./config/schema.js";

const VERSION = "0.1.0";

interface ParsedArgs {
  command: "serve" | "list" | "check" | "help" | "version";
  configPath?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  let command: ParsedArgs["command"] = "serve";
  let configPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "list") command = "list";
    else if (a === "check") command = "check";
    else if (a === "--help" || a === "-h" || a === "help") command = "help";
    else if (a === "--version" || a === "-v" || a === "version") command = "version";
    else if (a === "--config") {
      configPath = args[++i];
    } else if (a.startsWith("--config=")) {
      configPath = a.slice("--config=".length);
    } else {
      log.warn(`unknown argument: ${a}`);
    }
  }
  return { command, configPath };
}

function printHelp(): void {
  process.stdout.write(`ask-experts-mcp v${VERSION}

Usage:
  ask-experts-mcp                     Start MCP stdio server (default)
  ask-experts-mcp list                Print final tool descriptions for tuning
  ask-experts-mcp check               Probe each enabled expert with a tiny request
  ask-experts-mcp --config <path>     Use a specific config file (overrides default sources)
  ask-experts-mcp --help              Show this help
  ask-experts-mcp --version           Show version

Config file lookup (when --config is not used):
  1. ~/.config/ask-experts/config.json
  2. ./.ask-experts.json (project-level)

See README.md for full documentation.
`);
}

async function runList(config: Awaited<ReturnType<typeof loadConfig>>["config"]): Promise<void> {
  const tools = buildToolsFromConfig(config);
  process.stdout.write(`# ask-experts-mcp — resolved tool list\n\n`);
  process.stdout.write(`Total experts: ${config.experts.length}, enabled: ${tools.length}\n\n`);
  for (const e of config.experts) {
    if (e.enabled === false) {
      process.stdout.write(
        `## ask_${e.name} [DISABLED] (provider=${e.provider}, model=${e.model})\n\n`,
      );
    }
  }
  for (const t of tools) {
    const e = t.expert;
    process.stdout.write(`## ask_${e.name}\n`);
    process.stdout.write(
      `- provider: ${e.provider} (${providerDisplayName(e.provider)})\n` +
        `- model: ${e.model}\n` +
        `- key: ${maskKey(e.apiKey)}\n` +
        `- description (${t.description.length} chars):\n\n`,
    );
    process.stdout.write("```\n" + t.description + "\n```\n\n");
  }
}

async function runCheck(config: Config): Promise<number> {
  const tools = buildToolsFromConfig(config);
  process.stdout.write(`# ask-experts-mcp — health check\n\n`);
  process.stdout.write(
    `Total experts: ${config.experts.length}, enabled: ${tools.length}\n\n`,
  );

  for (const e of config.experts) {
    if (e.enabled === false) {
      process.stdout.write(
        `- ask_${e.name} [SKIP] disabled (provider=${e.provider}, model=${e.model})\n`,
      );
    }
  }

  let failed = 0;
  for (const t of tools) {
    const e = t.expert;
    const label = `ask_${e.name} (provider=${e.provider}, model=${e.model})`;
    const start = Date.now();
    try {
      const result = await callExpert(
        e,
        t.resolved,
        { question: "ping. 回复 pong 即可。", response_language: "zh" },
        { ...config.defaults, max_tokens: 16, timeout_ms: 15_000 },
      );
      const preview = result.text.replace(/\s+/g, " ").trim().slice(0, 40);
      process.stdout.write(
        `- ${label} [OK] ${result.latency_ms}ms` +
          (result.usage?.completion_tokens
            ? ` tokens_out=${result.usage.completion_tokens}`
            : "") +
          (preview ? ` reply="${preview}"` : "") +
          `\n`,
      );
    } catch (err) {
      failed++;
      const elapsed = Date.now() - start;
      const code = err instanceof ExpertCallError ? err.code : "unknown";
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`- ${label} [FAIL:${code}] ${elapsed}ms ${truncate(msg, 200)}\n`);
    }
  }

  process.stdout.write(`\n`);
  if (failed === 0) {
    process.stdout.write(`All ${tools.length} expert(s) healthy.\n`);
  } else {
    process.stdout.write(`${failed} of ${tools.length} expert(s) failed.\n`);
  }
  return failed;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 3) + "..." : s;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv);

  if (parsed.command === "help") {
    printHelp();
    return;
  }
  if (parsed.command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  try {
    const { config } = loadConfig({ configPath: parsed.configPath });
    if (config.defaults?.log_level) setLogLevel(config.defaults.log_level);

    if (parsed.command === "list") {
      await runList(config);
      return;
    }
    if (parsed.command === "check") {
      const failed = await runCheck(config);
      process.exit(failed === 0 ? 0 : 1);
    }

    await startServer({ config, version: VERSION });
  } catch (e) {
    if (e instanceof ConfigError) {
      log.error(e.message);
      process.exit(1);
    }
    log.error(`fatal: ${(e as Error).message ?? String(e)}`);
    process.exit(1);
  }
}

main().catch((e) => {
  log.error(`unhandled: ${(e as Error).message ?? String(e)}`);
  process.exit(1);
});
