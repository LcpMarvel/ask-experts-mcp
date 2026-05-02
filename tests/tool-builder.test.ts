import { describe, it, expect } from "vitest";
import { buildTool } from "../src/mcp/tool-builder.js";
import type { Expert } from "../src/config/schema.js";
import "./_helpers.js";

const expert = (overrides: Partial<Expert> = {}): Expert => ({
  name: "h",
  provider: "hunyuan",
  apiKey: "sk-x",
  model: "m",
  ...overrides,
});

describe("buildTool", () => {
  it("names the tool ask_<name>", () => {
    const t = buildTool(expert({ name: "qwen" }));
    expect(t.name).toBe("ask_qwen");
  });

  it("renders all three sections in description", () => {
    const t = buildTool(expert());
    expect(t.description).toMatch(/✅ 何时调用/);
    expect(t.description).toMatch(/❌ 何时不调用/);
    expect(t.description).toMatch(/📝 提问技巧/);
  });

  it("uses preset displayName for header prefix", () => {
    const t = buildTool(expert({ provider: "hunyuan" }));
    expect(t.description).toMatch(/^向腾讯混元咨询/);
  });

  it("uses generic '专家' header for custom provider", () => {
    const t = buildTool(
      expert({
        provider: "custom",
        baseURL: "https://x.example.com/v1",
        expertise: {
          summary: "公司内部",
          trigger_keywords: ["a"],
        },
      }),
    );
    expect(t.description).toMatch(/^向专家咨询/);
  });

  it("includes user-appended trigger keywords", () => {
    const t = buildTool(
      expert({
        provider: "hunyuan",
        expertise: { trigger_keywords_append: ["独有关键词-XYZ"] },
      }),
    );
    expect(t.description).toMatch(/独有关键词-XYZ/);
  });

  it("respects 1000-char cap by dropping low-priority sections", () => {
    const massive = Array.from({ length: 200 }, (_, i) => `非常长的关键词描述项 number ${i}`);
    const t = buildTool(
      expert({
        expertise: {
          override: true,
          summary: "大量关键词测试",
          trigger_keywords: massive,
        },
      }),
    );
    expect(t.description.length).toBeLessThanOrEqual(1000);
    expect(t.description).toMatch(/✅ 何时调用/);
    // The "tips" section should be the first to drop.
    expect(t.description).not.toMatch(/📝 提问技巧/);
  });

  it("truncates trigger list with omitted-count footer when still over cap", () => {
    const massive = Array.from({ length: 500 }, (_, i) => `xxxxxxxxxxxxxxxxxxxx-${i}`);
    const t = buildTool(
      expert({
        expertise: {
          override: true,
          summary: "压力测试",
          trigger_keywords: massive,
        },
      }),
    );
    expect(t.description.length).toBeLessThanOrEqual(1100); // small slack for the omitted footer
    expect(t.description).toMatch(/省略\s+\d+\s+条/);
  });

  it("inputSchema requires question and exposes context + response_language", () => {
    const t = buildTool(expert());
    expect(t.inputSchema.required).toEqual(["question"]);
    expect(Object.keys(t.inputSchema.properties)).toEqual(
      expect.arrayContaining(["question", "context", "response_language"]),
    );
  });
});
