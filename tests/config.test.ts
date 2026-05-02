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
    try {
      expect(() => loadConfig({ cwd: emptyCwd })).toThrow(ConfigError);
    } finally {
      if (oldHome !== undefined) process.env.HOME = oldHome;
      else delete process.env.HOME;
      cleanup(fakeHome);
      cleanup(emptyCwd);
    }
  });
});
