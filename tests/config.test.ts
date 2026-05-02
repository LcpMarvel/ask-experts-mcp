import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { loadConfig } from "../src/config/loader.js";
import { ConfigSchema } from "../src/config/schema.js";
import { ConfigError } from "../src/utils/errors.js";
import { cleanup, makeTempDir, writeJson } from "./_helpers.js";

describe("ConfigSchema", () => {
  it("rejects expert name with uppercase letters", () => {
    const result = ConfigSchema.safeParse({
      experts: [
        {
          name: "Hunyuan",
          provider: "hunyuan",
          apiKey: "${X}",
          model: "m",
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown provider", () => {
    const result = ConfigSchema.safeParse({
      experts: [
        { name: "x", provider: "anthropic", apiKey: "${X}", model: "m" },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown top-level fields", () => {
    const result = ConfigSchema.safeParse({
      experts: [],
      bogus: 1,
    });
    expect(result.success).toBe(false);
  });

  it("accepts a minimal valid config", () => {
    const result = ConfigSchema.safeParse({
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "${HUNYUAN_API_KEY}", model: "m" },
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe("loadConfig (env var substitution)", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir();
  });
  afterEach(() => cleanup(dir));

  it("substitutes ${VAR} with environment value", () => {
    process.env.TEST_KEY_OK = "sk-real-value";
    const path = join(dir, "c.json");
    writeJson(path, {
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "${TEST_KEY_OK}", model: "m" },
      ],
    });
    const { config, disabledByMissingEnv } = loadConfig({ configPath: path });
    expect(disabledByMissingEnv).toEqual([]);
    expect(config.experts[0].apiKey).toBe("sk-real-value");
    expect(config.experts[0].enabled).not.toBe(false);
    delete process.env.TEST_KEY_OK;
  });

  it("auto-disables expert and reports it when env var is missing", () => {
    delete process.env.TEST_KEY_MISSING;
    const path = join(dir, "c.json");
    writeJson(path, {
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "${TEST_KEY_MISSING}", model: "m" },
      ],
    });
    const { config, disabledByMissingEnv } = loadConfig({ configPath: path });
    expect(disabledByMissingEnv).toEqual(["h"]);
    expect(config.experts[0].enabled).toBe(false);
  });

  it("auto-disables expert when env var is set to empty string", () => {
    process.env.TEST_KEY_EMPTY = "";
    const path = join(dir, "c.json");
    writeJson(path, {
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "${TEST_KEY_EMPTY}", model: "m" },
      ],
    });
    const { disabledByMissingEnv } = loadConfig({ configPath: path });
    expect(disabledByMissingEnv).toEqual(["h"]);
    delete process.env.TEST_KEY_EMPTY;
  });

  it("treats non-placeholder strings as plaintext keys", () => {
    const path = join(dir, "c.json");
    writeJson(path, {
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "sk-plaintext-1234", model: "m" },
      ],
    });
    const { config, disabledByMissingEnv } = loadConfig({ configPath: path });
    expect(disabledByMissingEnv).toEqual([]);
    expect(config.experts[0].apiKey).toBe("sk-plaintext-1234");
  });
});

describe("loadConfig (errors)", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTempDir();
  });
  afterEach(() => cleanup(dir));

  it("throws when --config path does not exist", () => {
    expect(() => loadConfig({ configPath: join(dir, "nope.json") })).toThrow(ConfigError);
  });

  it("throws on invalid JSON", () => {
    const path = join(dir, "bad.json");
    writeFileSync(path, "{not-json", "utf8");
    expect(() => loadConfig({ configPath: path })).toThrow(ConfigError);
  });

  it("throws on duplicate expert names after merge", () => {
    const path = join(dir, "dup.json");
    writeJson(path, {
      experts: [
        { name: "h", provider: "hunyuan", apiKey: "${X}", model: "a" },
        { name: "h", provider: "dashscope", apiKey: "${Y}", model: "b" },
      ],
    });
    expect(() => loadConfig({ configPath: path })).toThrow(/Duplicate/);
  });

  it("throws when no config sources exist", () => {
    const emptyCwd = makeTempDir();
    // Point HOME at a temp dir so global lookup also misses.
    const oldHome = process.env.HOME;
    const fakeHome = makeTempDir();
    process.env.HOME = fakeHome;
    const presetVars = ["HUNYUAN_API_KEY", "DASHSCOPE_API_KEY", "QWEN_API_KEY", "DOUBAO_API_KEY", "ARK_API_KEY"];
    const saved = presetVars.map((k) => [k, process.env[k]] as const);
    for (const [k] of saved) delete process.env[k];
    try {
      expect(() => loadConfig({ cwd: emptyCwd })).toThrow(ConfigError);
    } finally {
      if (oldHome !== undefined) process.env.HOME = oldHome;
      else delete process.env.HOME;
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v;
      }
      cleanup(fakeHome);
      cleanup(emptyCwd);
    }
  });
});

describe("loadConfig (env-only fallback)", () => {
  const presetVars = ["HUNYUAN_API_KEY", "DASHSCOPE_API_KEY", "QWEN_API_KEY", "DOUBAO_API_KEY", "ARK_API_KEY"];
  let savedEnv: Array<readonly [string, string | undefined]>;
  let savedHome: string | undefined;
  let emptyCwd: string;
  let fakeHome: string;

  beforeEach(() => {
    emptyCwd = makeTempDir();
    fakeHome = makeTempDir();
    savedHome = process.env.HOME;
    process.env.HOME = fakeHome;
    savedEnv = presetVars.map((k) => [k, process.env[k]] as const);
    for (const [k] of savedEnv) delete process.env[k];
  });

  afterEach(() => {
    if (savedHome !== undefined) process.env.HOME = savedHome;
    else delete process.env.HOME;
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    cleanup(fakeHome);
    cleanup(emptyCwd);
  });

  it("auto-builds an expert from HUNYUAN_API_KEY when no config files exist", () => {
    process.env.HUNYUAN_API_KEY = "sk-hy-test";
    const { config } = loadConfig({ cwd: emptyCwd });
    expect(config.experts).toHaveLength(1);
    expect(config.experts[0].name).toBe("hunyuan");
    expect(config.experts[0].provider).toBe("hunyuan");
    expect(config.experts[0].apiKey).toBe("sk-hy-test");
    expect(config.experts[0].model).toMatch(/^hunyuan/);
  });

  it("accepts QWEN_API_KEY as alias for DASHSCOPE_API_KEY", () => {
    process.env.QWEN_API_KEY = "sk-qwen-test";
    const { config } = loadConfig({ cwd: emptyCwd });
    expect(config.experts).toHaveLength(1);
    expect(config.experts[0].name).toBe("qwen");
    expect(config.experts[0].provider).toBe("dashscope");
    expect(config.experts[0].apiKey).toBe("sk-qwen-test");
  });

  it("builds multiple experts when multiple env vars are set", () => {
    process.env.HUNYUAN_API_KEY = "sk-hy";
    process.env.DOUBAO_API_KEY = "sk-db";
    const { config } = loadConfig({ cwd: emptyCwd });
    expect(config.experts.map((e) => e.name).sort()).toEqual(["doubao", "hunyuan"]);
  });

  it("error message lists env var hints when no config and no env vars", () => {
    expect(() => loadConfig({ cwd: emptyCwd })).toThrow(/HUNYUAN_API_KEY/);
  });
});
