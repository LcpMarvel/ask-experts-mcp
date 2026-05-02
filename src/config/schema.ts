import { z } from "zod";

export const ExpertiseSchema = z
  .object({
    override: z.boolean().optional(),
    summary: z.string().optional(),
    summary_append: z.string().optional(),
    trigger_keywords: z.array(z.string()).optional(),
    trigger_keywords_append: z.array(z.string()).optional(),
    avoid_keywords: z.array(z.string()).optional(),
    avoid_keywords_append: z.array(z.string()).optional(),
    system_prompt: z.string().optional(),
    system_prompt_append: z.string().optional(),
  })
  .strict();

export type ExpertiseInput = z.infer<typeof ExpertiseSchema>;

export const ResolvedExpertiseSchema = z.object({
  summary: z.string().min(1),
  trigger_keywords: z.array(z.string()).min(1),
  avoid_keywords: z.array(z.string()),
  system_prompt: z.string().optional(),
  system_prompt_append: z.string().optional(),
});

export type ResolvedExpertise = z.infer<typeof ResolvedExpertiseSchema>;

const PROVIDERS = [
  "hunyuan",
  "dashscope",
  "doubao",
  "deepseek",
  "zhipu",
  "moonshot",
  "openai",
  "custom",
] as const;

export const ThinkingModeSchema = z.enum(["drop", "prepend", "separate"]);
export type ThinkingMode = z.infer<typeof ThinkingModeSchema>;

export const ExpertSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[a-z0-9_]+$/, "name must be lowercase letters, digits, or underscores"),
    provider: z.enum(PROVIDERS),
    apiKey: z.string().min(1),
    model: z.string().min(1),
    baseURL: z.string().url().optional(),
    enabled: z.boolean().optional(),
    expertise: ExpertiseSchema.optional(),
    timeout_ms: z.number().int().positive().optional(),
    max_tokens: z.number().int().positive().optional(),
    temperature: z.number().min(0).max(2).optional(),
    thinking: ThinkingModeSchema.optional(),
  })
  .strict();

export type Expert = z.infer<typeof ExpertSchema>;

export const DefaultsSchema = z
  .object({
    timeout_ms: z.number().int().positive().default(60_000),
    max_tokens: z.number().int().positive().default(2048),
    temperature: z.number().min(0).max(2).default(0.3),
    log_level: z.enum(["debug", "info", "warn", "error"]).default("info"),
  })
  .partial()
  .strict();

export type Defaults = z.infer<typeof DefaultsSchema>;

export const ConfigSchema = z
  .object({
    $schema: z.string().optional(),
    experts: z.array(ExpertSchema).default([]),
    defaults: DefaultsSchema.optional(),
  })
  .strict();

export type Config = z.infer<typeof ConfigSchema>;

export const RESOLVED_DEFAULTS: Required<Defaults> = {
  timeout_ms: 60_000,
  max_tokens: 2048,
  temperature: 0.3,
  log_level: "info",
};
