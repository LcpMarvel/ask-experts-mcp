import { loadConfig } from "./config/loader.js";
import { startServer, buildToolsFromConfig } from "./mcp/server.js";
import { ConfigError } from "./utils/errors.js";
import { log, setLogLevel } from "./utils/logger.js";
import { providerDisplayName } from "./mcp/tool-builder.js";
import { maskKey } from "./utils/logger.js";

const VERSION = "0.1.0";

interface ParsedArgs {
  command: "serve" | "list" | "help" | "version";
  configPath?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  let command: ParsedArgs["command"] = "serve";
  let configPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "list") command = "list";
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
