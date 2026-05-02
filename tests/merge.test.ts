import { describe, it, expect } from "vitest";
import { mergeConfigs, resolveExpertise } from "../src/config/merge.js";
import { ConfigError } from "../src/utils/errors.js";
import type { Config, Expert } from "../src/config/schema.js";
import "./_helpers.js"; // disable file logging side-effect

const baseExpert = (overrides: Partial<Expert> = {}): Expert => ({
  name: "h",
  provider: "hunyuan",
  apiKey: "${X}",
  model: "m",
  ...overrides,
});

describe("mergeConfigs", () => {
  it("returns project when global is null", () => {
    const project: Config = { experts: [baseExpert()] };
    expect(mergeConfigs(null, project)).toEqual(project);
  });

  it("returns global when project is null", () => {
    const global: Config = { experts: [baseExpert()] };
    expect(mergeConfigs(global, null)).toEqual(global);
  });

  it("merges defaults; project values win", () => {
    const merged = mergeConfigs(
      { experts: [], defaults: { timeout_ms: 1000, max_tokens: 100 } },
      { experts: [], defaults: { timeout_ms: 2000 } },
    );
    expect(merged.defaults).toEqual({ timeout_ms: 2000, max_tokens: 100 });
  });

  it("project entries override same-name globals at the field level", () => {
    const global: Config = {
      experts: [baseExpert({ model: "old", temperature: 0.1 })],
    };
    const project: Config = {
      experts: [baseExpert({ model: "new" })],
    };
    const merged = mergeConfigs(global, project);
    expect(merged.experts).toHaveLength(1);
    expect(merged.experts[0].model).toBe("new"); // overridden
    expect(merged.experts[0].temperature).toBe(0.1); // preserved
  });

  it("project-only entries are appended", () => {
    const global: Config = { experts: [baseExpert({ name: "a" })] };
    const project: Config = { experts: [baseExpert({ name: "b" })] };
    const merged = mergeConfigs(global, project);
    expect(merged.experts.map((e) => e.name).sort()).toEqual(["a", "b"]);
  });

  it("project entry with enabled:false shadows global expert", () => {
    const global: Config = { experts: [baseExpert({ name: "h", enabled: true })] };
    const project: Config = { experts: [baseExpert({ name: "h", enabled: false })] };
    const merged = mergeConfigs(global, project);
    expect(merged.experts[0].enabled).toBe(false);
  });
});

describe("resolveExpertise", () => {
  it("uses preset when expertise is unset", () => {
    const exp = resolveExpertise(baseExpert({ provider: "hunyuan", expertise: undefined }));
    expect(exp.summary).toMatch(/腾讯混元/);
    expect(exp.trigger_keywords.length).toBeGreaterThan(0);
  });

  it("replaces summary when summary is given", () => {
    const exp = resolveExpertise(
      baseExpert({ provider: "hunyuan", expertise: { summary: "新简介" } }),
    );
    expect(exp.summary).toBe("新简介");
    // trigger_keywords should still come from preset
    expect(exp.trigger_keywords.length).toBeGreaterThan(0);
  });

  it("appends summary via summary_append", () => {
    const exp = resolveExpertise(
      baseExpert({ provider: "hunyuan", expertise: { summary_append: "(扩展)" } }),
    );
    expect(exp.summary).toMatch(/腾讯混元/);
    expect(exp.summary).toMatch(/\(扩展\)$/);
  });

  it("trigger_keywords replaces preset list", () => {
    const exp = resolveExpertise(
      baseExpert({
        provider: "hunyuan",
        expertise: { trigger_keywords: ["only-this"] },
      }),
    );
    expect(exp.trigger_keywords).toEqual(["only-this"]);
  });

  it("trigger_keywords_append extends preset list", () => {
    const presetExp = resolveExpertise(baseExpert({ provider: "hunyuan" }));
    const presetLen = presetExp.trigger_keywords.length;
    const exp = resolveExpertise(
      baseExpert({
        provider: "hunyuan",
        expertise: { trigger_keywords_append: ["新关键词"] },
      }),
    );
    expect(exp.trigger_keywords).toHaveLength(presetLen + 1);
    expect(exp.trigger_keywords[exp.trigger_keywords.length - 1]).toBe("新关键词");
  });

  it("override:true wipes the preset baseline", () => {
    const exp = resolveExpertise(
      baseExpert({
        provider: "hunyuan",
        expertise: {
          override: true,
          summary: "全新",
          trigger_keywords: ["custom-only"],
          avoid_keywords: [],
        },
      }),
    );
    expect(exp.summary).toBe("全新");
    expect(exp.trigger_keywords).toEqual(["custom-only"]);
    expect(exp.avoid_keywords).toEqual([]);
  });

  it("throws when override removes summary", () => {
    expect(() =>
      resolveExpertise(
        baseExpert({
          provider: "hunyuan",
          expertise: { override: true, trigger_keywords: ["x"] },
        }),
      ),
    ).toThrow(ConfigError);
  });

  it("throws when trigger_keywords ends up empty", () => {
    expect(() =>
      resolveExpertise(
        baseExpert({
          provider: "hunyuan",
          expertise: { override: true, summary: "s", trigger_keywords: [] },
        }),
      ),
    ).toThrow(/trigger_keywords/);
  });

  it("custom provider requires explicit summary + triggers", () => {
    expect(() =>
      resolveExpertise(
        baseExpert({ provider: "custom", baseURL: "https://x.example.com/v1" }),
      ),
    ).toThrow(ConfigError);
  });

  it("custom provider works when both fields are explicit", () => {
    const exp = resolveExpertise(
      baseExpert({
        provider: "custom",
        baseURL: "https://x.example.com/v1",
        expertise: {
          summary: "内部 RAG",
          trigger_keywords: ["公司 SOP"],
        },
      }),
    );
    expect(exp.summary).toBe("内部 RAG");
    expect(exp.trigger_keywords).toEqual(["公司 SOP"]);
  });

  it("preserves system_prompt and system_prompt_append", () => {
    const exp = resolveExpertise(
      baseExpert({
        provider: "hunyuan",
        expertise: { system_prompt_append: "额外约束" },
      }),
    );
    expect(exp.system_prompt_append).toBe("额外约束");
    expect(exp.system_prompt).toBeUndefined();
  });
});
