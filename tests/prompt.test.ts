import { describe, it, expect } from "vitest";
import { buildSystemPrompt, buildUserMessage } from "../src/llm/prompt.js";
import type { ResolvedExpertise } from "../src/config/schema.js";
import "./_helpers.js";

const exp = (overrides: Partial<ResolvedExpertise> = {}): ResolvedExpertise => ({
  summary: "测试领域",
  trigger_keywords: ["k1"],
  avoid_keywords: [],
  ...overrides,
});

describe("buildSystemPrompt", () => {
  it("defaults to Chinese language directive", () => {
    const p = buildSystemPrompt(exp());
    expect(p).toMatch(/用中文回答/);
  });

  it("injects English directive when language=en", () => {
    const p = buildSystemPrompt(exp(), "en");
    expect(p).toMatch(/Answer in English/);
    expect(p).not.toMatch(/用中文回答/);
  });

  it("injects 'auto' directive when language=auto", () => {
    const p = buildSystemPrompt(exp(), "auto");
    expect(p).toMatch(/与用户提问相同的语言/);
  });

  it("appends system_prompt_append after the template body", () => {
    const p = buildSystemPrompt(exp({ system_prompt_append: "严格基于内部文档回答" }));
    expect(p).toMatch(/用中文回答/);
    expect(p).toMatch(/严格基于内部文档回答/);
    // append should come after the directives, not before them
    expect(p.indexOf("严格基于内部文档回答")).toBeGreaterThan(p.indexOf("用中文回答"));
  });

  it("returns custom system_prompt verbatim, ignoring language", () => {
    const custom = "完全自定义的 prompt,不带语言指令";
    const p = buildSystemPrompt(exp({ system_prompt: custom }), "en");
    expect(p).toBe(custom);
  });

  it("includes the summary in the role line", () => {
    const p = buildSystemPrompt(exp({ summary: "微信小程序" }));
    expect(p).toMatch(/你是\s*微信小程序\s*领域的专家/);
  });
});

describe("buildUserMessage", () => {
  it("returns plain question when context is missing", () => {
    expect(buildUserMessage("Q")).toBe("Q");
  });

  it("returns plain question when context is empty/whitespace", () => {
    expect(buildUserMessage("Q", "  \n ")).toBe("Q");
  });

  it("attaches context with a labeled block", () => {
    const m = buildUserMessage("Q", "code here");
    expect(m).toBe("Q\n\n上下文:\ncode here");
  });
});
