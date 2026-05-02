import { PRESETS } from "./presets.generated.js";

export interface PresetExpertise {
  summary: string;
  trigger_keywords: string[];
  avoid_keywords: string[];
  system_prompt?: string;
  system_prompt_append?: string;
}

export interface Preset {
  provider: string;
  displayName: string;
  baseURL: string;
  defaultModel: string;
  expertise: PresetExpertise;
}

// PRESETS comes from the generated file as a deeply-readonly `as const` literal.
// Cast once here so consumers don't each repeat the unsafe coercion.
const TABLE = PRESETS as unknown as Record<string, Preset | undefined>;

export function getPreset(provider: string): Preset | undefined {
  return TABLE[provider];
}
