import OpenAI, { APIError, APIConnectionError, APIConnectionTimeoutError } from "openai";
import type { Expert, ResolvedExpertise, ThinkingMode } from "../config/schema.js";
import { RESOLVED_DEFAULTS, type Defaults } from "../config/schema.js";
import { PRESETS } from "../config/presets.generated.js";
import { ExpertCallError } from "../utils/errors.js";
import { buildSystemPrompt, buildUserMessage, type ResponseLanguage } from "./prompt.js";
import { log } from "../utils/logger.js";

export interface AskArgs {
  question: string;
  context?: string;
  response_language?: ResponseLanguage;
}

export interface AskResult {
  text: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  latency_ms: number;
}

function resolveBaseURL(expert: Expert): string {
  if (expert.baseURL) return expert.baseURL;
  const preset = (PRESETS as unknown as Record<string, { baseURL?: string } | undefined>)[
    expert.provider
  ];
  if (preset?.baseURL) return preset.baseURL;
  throw new ExpertCallError(
    "config",
    `expert "${expert.name}": baseURL is required for provider="${expert.provider}".`,
  );
}

function pickEffective<K extends keyof Defaults>(
  expert: Expert,
  defaults: Defaults | undefined,
  key: K,
): Required<Defaults>[K] {
  const expertVal = (expert as unknown as Record<string, unknown>)[key as string];
  if (expertVal !== undefined) return expertVal as Required<Defaults>[K];
  const defVal = defaults?.[key];
  if (defVal !== undefined) return defVal as Required<Defaults>[K];
  return RESOLVED_DEFAULTS[key];
}

function applyThinking(content: string, reasoning: string | undefined, mode: ThinkingMode): string {
  if (!reasoning) return content;
  switch (mode) {
    case "drop":
      return content;
    case "prepend":
      return `<thinking>\n${reasoning}\n</thinking>\n\n${content}`;
    case "separate":
      // For MCP we still return one text block; "separate" prepends with a delimiter.
      return `===THINKING===\n${reasoning}\n===ANSWER===\n${content}`;
  }
}

function classifyError(err: unknown): ExpertCallError {
  if (err instanceof APIConnectionTimeoutError) {
    return new ExpertCallError("timeout", `请求超时:${err.message}`, { retryable: false });
  }
  if (err instanceof APIConnectionError) {
    return new ExpertCallError("connection", `连接失败:${err.message}`, { retryable: true });
  }
  if (err instanceof APIError) {
    const status = err.status ?? 0;
    if (status === 401 || status === 403) {
      return new ExpertCallError(
        "auth",
        `API Key 无效或无权限(${status})。请检查配置文件中的 apiKey 字段。`,
        { retryable: false },
      );
    }
    if (status === 429) {
      return new ExpertCallError(
        "rate_limit",
        `配额耗尽或限流(429)。建议切换到其他 expert。详细:${err.message}`,
        { retryable: false },
      );
    }
    if (status >= 500) {
      return new ExpertCallError("server", `服务端错误(${status}):${err.message}`, {
        retryable: true,
      });
    }
    return new ExpertCallError("api", `API 错误(${status}):${err.message}`, { retryable: false });
  }
  if (err instanceof Error) {
    return new ExpertCallError("unknown", err.message, { retryable: false });
  }
  return new ExpertCallError("unknown", String(err), { retryable: false });
}

export async function callExpert(
  expert: Expert,
  expertise: ResolvedExpertise,
  args: AskArgs,
  defaults?: Defaults,
): Promise<AskResult> {
  const baseURL = resolveBaseURL(expert);
  const timeoutMs = pickEffective(expert, defaults, "timeout_ms");
  const maxTokens = pickEffective(expert, defaults, "max_tokens");
  const temperature = pickEffective(expert, defaults, "temperature");
  const thinkingMode: ThinkingMode = expert.thinking ?? "drop";

  const client = new OpenAI({
    apiKey: expert.apiKey,
    baseURL,
    timeout: timeoutMs,
    maxRetries: 0, // we handle retries ourselves
  });

  const systemPrompt = buildSystemPrompt(expertise, args.response_language);
  const userMessage = buildUserMessage(args.question, args.context);

  const start = Date.now();
  const attemptCall = async () =>
    client.chat.completions.create({
      model: expert.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      temperature,
      max_tokens: maxTokens,
      stream: false,
    });

  let lastErr: ExpertCallError | null = null;
  let response: Awaited<ReturnType<typeof attemptCall>> | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await attemptCall();
      lastErr = null;
      break;
    } catch (e) {
      lastErr = classifyError(e);
      if (!lastErr.retryable || attempt === 1) break;
      log.warn(
        `expert "${expert.name}": attempt ${attempt + 1} failed (${lastErr.code}); retrying in 1s.`,
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  const latency = Date.now() - start;

  if (lastErr || !response) {
    log.info(
      `ask_${expert.name} latency=${latency}ms status=err:${lastErr?.code ?? "unknown"}`,
    );
    throw lastErr ?? new ExpertCallError("unknown", "no response and no error captured");
  }

  const choice = response.choices[0];
  const content = choice?.message?.content ?? "";
  // Some providers expose reasoning_content (e.g. deepseek-reasoner); pick it up if present.
  const reasoning = (choice?.message as unknown as { reasoning_content?: string })
    ?.reasoning_content;
  const finalText = applyThinking(content, reasoning, thinkingMode);

  if (!finalText.trim()) {
    throw new ExpertCallError(
      "empty",
      `expert "${expert.name}" 返回了空响应。这通常意味着上游服务异常。`,
    );
  }

  log.info(
    `ask_${expert.name} latency=${latency}ms tokens_in=${response.usage?.prompt_tokens ?? "?"} ` +
      `tokens_out=${response.usage?.completion_tokens ?? "?"} status=ok`,
  );

  return {
    text: finalText,
    usage: {
      prompt_tokens: response.usage?.prompt_tokens,
      completion_tokens: response.usage?.completion_tokens,
    },
    latency_ms: latency,
  };
}
