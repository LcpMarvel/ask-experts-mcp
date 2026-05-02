import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ConfigSchema, type Config, type Expert } from "./schema.js";
import { ConfigError } from "../utils/errors.js";
import { log, maskKey } from "../utils/logger.js";
import { mergeConfigs } from "./merge.js";

const ENV_PLACEHOLDER = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;

export interface LoadOptions {
  /** Explicit --config path. When set, default global+project sources are ignored. */
  configPath?: string;
  /** Working directory for resolving project-level .ask-experts.json. */
  cwd?: string;
}

export interface LoadedConfig {
  config: Config;
  /** Names of experts disabled because their apiKey env var was unset. */
  disabledByMissingEnv: string[];
}

function readJsonFile(path: string): Config {
  const raw = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`Failed to parse JSON at ${path}: ${(e as Error).message}`);
  }
  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new ConfigError(`Invalid config at ${path}:\n${issues}`);
  }
  return result.data;
}

function loadLayer(path: string): Config | null {
  try {
    return readJsonFile(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function globalConfigPath(): string {
  return join(homedir(), ".config", "ask-experts", "config.json");
}

function projectConfigPath(cwd: string): string {
  return join(cwd, ".ask-experts.json");
}

/**
 * Substitute env vars in apiKey fields. Returns the names of experts that had to be
 * disabled because their referenced env var was unset/empty.
 */
function resolveEnvVars(config: Config): { config: Config; disabled: string[] } {
  const disabled: string[] = [];
  const experts: Expert[] = [];
  for (const expert of config.experts) {
    const match = expert.apiKey.match(ENV_PLACEHOLDER);
    if (match) {
      const varName = match[1];
      const value = process.env[varName];
      if (!value) {
        log.warn(
          `expert "${expert.name}": env var ${varName} is not set; expert auto-disabled. ` +
            `Set ${varName} in the environment to enable it.`,
        );
        disabled.push(expert.name);
        experts.push({ ...expert, enabled: false });
        continue;
      }
      experts.push({ ...expert, apiKey: value });
    } else {
      // plaintext key — warn the user
      log.warn(
        `expert "${expert.name}": apiKey appears to be a plaintext value (${maskKey(
          expert.apiKey,
        )}). Strongly recommend using \${ENV_VAR} placeholders instead.`,
      );
      experts.push(expert);
    }
  }
  return { config: { ...config, experts }, disabled };
}

function checkUniqueNames(config: Config): void {
  const seen = new Set<string>();
  for (const e of config.experts) {
    if (seen.has(e.name)) {
      throw new ConfigError(
        `Duplicate expert name "${e.name}" after merge. Each expert name must be globally unique.`,
      );
    }
    seen.add(e.name);
  }
}

export function loadConfig(opts: LoadOptions = {}): LoadedConfig {
  const cwd = opts.cwd ?? process.cwd();
  let merged: Config;

  if (opts.configPath) {
    const path = resolve(opts.configPath);
    try {
      merged = readJsonFile(path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ConfigError(`--config path does not exist: ${path}`);
      }
      throw e;
    }
    log.info(`loaded config from ${path} (--config; default sources ignored)`);
  } else {
    const globalCfg = loadLayer(globalConfigPath());
    const projectCfg = loadLayer(projectConfigPath(cwd));
    if (!globalCfg && !projectCfg) {
      throw new ConfigError(
        `No config found. Looked in:\n` +
          `  - ${globalConfigPath()}\n` +
          `  - ${projectConfigPath(cwd)}\n` +
          `Create one of these files, or pass --config <path>.`,
      );
    }
    merged = mergeConfigs(globalCfg, projectCfg);
    if (globalCfg) log.info(`loaded global config from ${globalConfigPath()}`);
    if (projectCfg) log.info(`loaded project config from ${projectConfigPath(cwd)}`);
  }

  checkUniqueNames(merged);
  const { config, disabled } = resolveEnvVars(merged);
  return { config, disabledByMissingEnv: disabled };
}
