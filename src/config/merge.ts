import type { Config, Defaults, Expert, ExpertiseInput, ResolvedExpertise } from "./schema.js";
import { PRESETS } from "./presets.generated.js";
import { ConfigError } from "../utils/errors.js";

/**
 * Merge global + project config layers.
 * - defaults: deep merge (project wins)
 * - experts: list-merge by name; project entries override fields on same-name globals,
 *   and project-only entries are appended.
 */
export function mergeConfigs(
  globalCfg: Config | null,
  projectCfg: Config | null,
): Config {
  if (!globalCfg) return projectCfg ?? { experts: [] };
  if (!projectCfg) return globalCfg;

  const defaults: Defaults | undefined =
    globalCfg.defaults || projectCfg.defaults
      ? { ...(globalCfg.defaults ?? {}), ...(projectCfg.defaults ?? {}) }
      : undefined;

  const byName = new Map<string, Expert>();
  for (const e of globalCfg.experts) byName.set(e.name, e);
  for (const e of projectCfg.experts) {
    const existing = byName.get(e.name);
    if (existing) {
      byName.set(e.name, mergeExpertOverride(existing, e));
    } else {
      byName.set(e.name, e);
    }
  }
  return {
    experts: Array.from(byName.values()),
    defaults,
  };
}

function mergeExpertOverride(base: Expert, override: Expert): Expert {
  return {
    ...base,
    ...override,
    expertise:
      base.expertise || override.expertise
        ? { ...(base.expertise ?? {}), ...(override.expertise ?? {}) }
        : undefined,
  };
}

/**
 * Resolve an expert's expertise metadata against its provider preset.
 * Implements §5.4 field-level merge with `*_append` and `override: true` semantics.
 */
export function resolveExpertise(expert: Expert): ResolvedExpertise {
  const userExp: ExpertiseInput = expert.expertise ?? {};
  const preset = (PRESETS as unknown as Record<
    string,
    { expertise: Partial<ResolvedExpertise> } | undefined
  >)[expert.provider];

  let base: Partial<ResolvedExpertise>;
  if (userExp.override) {
    base = {};
  } else {
    base = preset?.expertise ?? {};
    if (expert.provider === "custom" && !preset) {
      base = {};
    }
  }

  const summary = pickAppend(userExp.summary, userExp.summary_append, base.summary);
  const triggerKeywords = pickAppendList(
    userExp.trigger_keywords,
    userExp.trigger_keywords_append,
    base.trigger_keywords ?? [],
  );
  const avoidKeywords = pickAppendList(
    userExp.avoid_keywords,
    userExp.avoid_keywords_append,
    base.avoid_keywords ?? [],
  );

  if (!summary) {
    throw new ConfigError(
      `expert "${expert.name}": expertise.summary is empty. ` +
        `Provider "${expert.provider}" has no preset summary; please set expertise.summary.`,
    );
  }
  if (triggerKeywords.length === 0) {
    throw new ConfigError(
      `expert "${expert.name}": expertise.trigger_keywords is empty. ` +
        `Without triggers, the calling LLM cannot decide when to invoke this tool. ` +
        `Either remove the override, or supply trigger_keywords.`,
    );
  }

  return {
    summary,
    trigger_keywords: triggerKeywords,
    avoid_keywords: avoidKeywords,
    system_prompt: userExp.system_prompt,
    system_prompt_append: userExp.system_prompt_append,
  };
}

function pickAppend(
  replace: string | undefined,
  append: string | undefined,
  base: string | undefined,
): string | undefined {
  if (replace !== undefined) return replace;
  if (append !== undefined) {
    return base ? `${base}\n${append}` : append;
  }
  return base;
}

function pickAppendList(
  replace: string[] | undefined,
  append: string[] | undefined,
  base: string[],
): string[] {
  if (replace !== undefined) return [...replace];
  if (append !== undefined) return [...base, ...append];
  return [...base];
}
