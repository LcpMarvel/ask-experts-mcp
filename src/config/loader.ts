import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ConfigSchema, type Config, type Expert } from "./schema.js";
import { ConfigError } from "../utils/errors.js";
import { log, maskKey } from "../utils/logger.js";
import { mergeConfigs } from "./merge.js";
import { getPreset } from "./presets.js";

const ENV_PLACEHOLDER = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;

/**
 * Zero-config fallback: each preset can be auto-enabled if its API key is
 * exposed via env. First env name in the list is the canonical one shown in
 * docs; later names are accepted aliases.
 */
const ENV_ONLY_PRESETS: ReadonlyArray<{
  expertName: string;
  provider: "hunyuan" | "dashscope" | "doubao";
  envVars: readonly string[];
}> = [
  { expertName: "hunyuan", provider: "hunyuan", envVars: ["HUNYUAN_API_KEY"] },
  { expertName: "qwen", provider: "dashscope", envVars: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"] },
  { expertName: "doubao", provider: "doubao", envVars: ["DOUBAO_API_KEY", "ARK_API_KEY"] },
];

/** Canonical env var names for each preset, joined for error messages. */
function envOnlyHint(): string {
  return ENV_ONLY_PRESETS.map((p) => p.envVars[0]).join(", ");
}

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

/**
 * Build a Config from environment variables alone, using internal presets.
 * For each preset, picks the first env var that is set and non-empty.
 * Returns null when no env var is set (caller decides what error to throw).
 */
function buildEnvOnlyConfig(): { config: Config; envSources: string[] } | null {
  const experts: Expert[] = [];
  const envSources: string[] = [];
  for (const entry of ENV_ONLY_PRESETS) {
    const matched = entry.envVars.find((v) => process.env[v]);
    if (!matched) continue;
    const preset = getPreset(entry.provider);
    if (!preset) continue;
    experts.push({
      name: entry.expertName,
      provider: entry.provider,
      apiKey: process.env[matched]!,
      model: preset.defaultModel,
    });
    envSources.push(`${entry.expertName} <- ${matched}`);
  }
  if (experts.length === 0) return null;
  return { config: { experts }, envSources };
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
      const envOnly = buildEnvOnlyConfig();
      if (envOnly) {
        log.info(
          `no config file found; running in env-only mode: ${envOnly.envSources.join(", ")}`,
        );
        checkUniqueNames(envOnly.config);
        return { config: envOnly.config, disabledByMissingEnv: [] };
      }
      throw new ConfigError(
        `No config found. Looked in:\n` +
          `  - ${globalConfigPath()}\n` +
          `  - ${projectConfigPath(cwd)}\n` +
          `Create one of these files, pass --config <path>, ` +
          `or set one of these env vars to use a built-in preset: ${envOnlyHint()}.`,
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
