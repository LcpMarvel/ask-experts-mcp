import type { Expert, ResolvedExpertise } from "../config/schema.js";
import { resolveExpertise } from "../config/merge.js";
import { PRESETS } from "../config/presets.generated.js";
import { log } from "../utils/logger.js";

const MAX_DESCRIPTION_CHARS = 1000;

export interface BuiltTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
  expert: Expert;
  resolved: ResolvedExpertise;
}

export function providerDisplayName(provider: string): string {
  const preset = (PRESETS as unknown as Record<string, { displayName?: string } | undefined>)[
    provider
  ];
  return preset?.displayName ?? provider;
}

function headerPrefix(expert: Expert): string {
  const preset = (PRESETS as unknown as Record<string, { displayName?: string } | undefined>)[
    expert.provider
  ];
  if (preset?.displayName) return preset.displayName;
  // For custom providers, skip the provider name (it would render as "custom").
  return "专家";
}

const INPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    question: {
      type: "string",
      description: "向专家提的具体技术问题。要清晰具体,包含足够的判断信息。",
    },
    context: {
      type: "string",
      description:
        "可选的额外上下文:相关代码片段、报错信息、配置文件、当前版本等。提供越多上下文,回答质量越高。",
    },
    response_language: {
      type: "string",
      enum: ["zh", "en", "auto"],
      default: "zh",
      description:
        "期望的回答语言。默认中文。注入到 system prompt;若该 expert 配置了完整自定义 system_prompt 则此项无效。",
    },
  },
  required: ["question"],
};

export function buildTool(expert: Expert): BuiltTool {
  const resolved = resolveExpertise(expert);
  const description = renderDescription(expert, resolved);
  return {
    name: `ask_${expert.name}`,
    description,
    inputSchema: INPUT_SCHEMA,
    expert,
    resolved,
  };
}

interface Section {
  /** Render this section to a string. May return empty string to skip. */
  render(): string;
  /** Lower number = higher priority (kept first when truncating). */
  priority: number;
  /** Identifier for log messages. */
  name: string;
}

function renderDescription(expert: Expert, exp: ResolvedExpertise): string {
  const header = `向${headerPrefix(expert)}咨询。${exp.summary}`;

  const sections: Section[] = [
    {
      name: "trigger",
      priority: 1,
      render: () =>
        `✅ 何时调用:\n` + exp.trigger_keywords.map((k) => `- ${k}`).join("\n"),
    },
    {
      name: "avoid",
      priority: 2,
      render: () => {
        const items =
          exp.avoid_keywords.length > 0
            ? exp.avoid_keywords.map((k) => `- ${k}`).join("\n") + "\n"
            : "";
        return `❌ 何时不调用:\n${items}- 通用编程问题不要调用此工具`;
      },
    },
    {
      name: "tips",
      priority: 3,
      render: () =>
        `📝 提问技巧:\n` +
        `- question 写清楚具体问题\n` +
        `- context 附上代码 / 报错 / 版本号,显著提升回答质量\n` +
        `- 涉及多领域时,可以并行调用多个 ask_* 工具`,
    },
  ];

  // Try full render first.
  let rendered = assemble(header, sections.map((s) => s.render()).filter((s) => s.length > 0));
  if (rendered.length <= MAX_DESCRIPTION_CHARS) return rendered;

  // Truncate: drop low-priority sections one at a time (tips first, then avoid).
  // The "trigger" section is mandatory and never dropped; if dropping the others still
  // overflows, fall through to truncating the trigger list itself.
  const droppable = sections
    .filter((s) => s.name !== "trigger")
    .sort((a, b) => b.priority - a.priority);
  const keep = new Set(sections.map((s) => s.name));
  for (const s of droppable) {
    keep.delete(s.name);
    const parts = sections.filter((x) => keep.has(x.name)).map((x) => x.render());
    rendered = assemble(header, parts);
    if (rendered.length <= MAX_DESCRIPTION_CHARS) {
      const dropped = sections.filter((x) => !keep.has(x.name)).map((x) => x.name);
      log.warn(
        `expert "${expert.name}": description exceeded ${MAX_DESCRIPTION_CHARS} chars; ` +
          `dropped section(s) [${dropped.join(", ")}] to fit.`,
      );
      return rendered;
    }
  }

  // Still too long even with only header + trigger; truncate trigger keywords.
  rendered = truncateTriggerSection(header, exp.trigger_keywords);
  log.warn(
    `expert "${expert.name}": description still exceeds ${MAX_DESCRIPTION_CHARS} chars after ` +
      `dropping all secondary sections; trigger_keywords list was truncated.`,
  );
  return rendered;
}

function assemble(header: string, sections: string[]): string {
  return [header, ...sections].join("\n\n");
}

function truncateTriggerSection(header: string, triggers: string[]): string {
  let kept = triggers.length;
  while (kept > 1) {
    const omitted = triggers.length - kept;
    const list = triggers.slice(0, kept).map((k) => `- ${k}`).join("\n");
    const tail = omitted > 0 ? `\n- (...省略 ${omitted} 条)` : "";
    const section = `✅ 何时调用:\n${list}${tail}`;
    const rendered = assemble(header, [section]);
    if (rendered.length <= MAX_DESCRIPTION_CHARS) return rendered;
    kept--;
  }
  // Worst case: header + 1 trigger, even if still over budget.
  const section = `✅ 何时调用:\n- ${triggers[0]}\n- (...省略 ${triggers.length - 1} 条)`;
  return assemble(header, [section]);
}
