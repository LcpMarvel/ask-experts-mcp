import type { ResolvedExpertise } from "../config/schema.js";

export const RESPONSE_LANGUAGES = ["zh", "en", "auto"] as const;
export type ResponseLanguage = (typeof RESPONSE_LANGUAGES)[number];

const LANG_DIRECTIVES: Record<ResponseLanguage, string> = {
  zh: "5. 用中文回答,代码注释也用中文",
  en: "5. Answer in English, including code comments",
  auto: "5. 用与用户提问相同的语言回答",
};

const TEMPLATE = (
  summary: string,
  langDirective: string,
  appendBlock: string,
) => `你是 ${summary} 领域的专家。请基于官方文档和最佳实践,直接、准确地回答用户的技术问题。

回答要求:
1. 直接给出答案,不要客套
2. 涉及 API 时给出准确的接口名、参数、返回值
3. 涉及版本差异(如基础库版本、SDK 版本)时明确说明
4. 如果问题超出你的领域,直接说明,不要勉强回答
${langDirective}${appendBlock ? "\n\n" + appendBlock : ""}`;

export function buildSystemPrompt(
  expertise: ResolvedExpertise,
  language: ResponseLanguage = "zh",
): string {
  // If user provided a complete custom system_prompt, return it verbatim
  // (the user takes full responsibility for language control).
  if (expertise.system_prompt) return expertise.system_prompt;

  const langDirective = LANG_DIRECTIVES[language];
  const appendBlock = expertise.system_prompt_append?.trim() ?? "";
  return TEMPLATE(expertise.summary, langDirective, appendBlock);
}

export function buildUserMessage(question: string, context?: string): string {
  if (!context || context.trim().length === 0) return question;
  return `${question}\n\n上下文:\n${context}`;
}
