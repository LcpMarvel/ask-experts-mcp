/**
 * Routing eval runner.
 *
 * Reads tests/routing/cases.jsonl, asks a "judge" LLM to pick which `ask_*`
 * tool (if any) it would call given the live tool descriptions from the user's
 * config, and reports per-expert precision / recall + macro averages.
 *
 * This is **opt-in** and not part of `npm test` — it makes real LLM calls.
 * Run:
 *
 *   tsx tests/routing/run.ts                       # uses HUNYUAN_API_KEY by default
 *   JUDGE=qwen tsx tests/routing/run.ts            # use dashscope qwen-plus-latest
 *   JUDGE=custom JUDGE_BASE_URL=... JUDGE_MODEL=... JUDGE_API_KEY=... tsx tests/routing/run.ts
 *
 * Requires the same config layers as the server (~/.config/ask-experts/config.json
 * or ./.ask-experts.json). The judge is a separate LLM call, independent of the
 * configured experts — so the eval is a stand-in for "how would Claude / GPT pick".
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import OpenAI from "openai";
import { loadConfig } from "../../src/config/loader.js";
import { buildToolsFromConfig } from "../../src/mcp/server.js";
import { disableFileLogging, setLogLevel } from "../../src/utils/logger.js";

interface Case {
  id: string;
  query: string;
  expect: string | null;
  tags?: string[];
}

interface JudgeConfig {
  baseURL: string;
  model: string;
  apiKey: string;
  label: string;
}

function pickJudge(): JudgeConfig {
  const which = (process.env.JUDGE ?? "hunyuan").toLowerCase();
  switch (which) {
    case "hunyuan":
      return {
        baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
        model: process.env.JUDGE_MODEL ?? "hunyuan-turbos-latest",
        apiKey: requireEnv("HUNYUAN_API_KEY"),
        label: "hunyuan",
      };
    case "qwen":
    case "dashscope":
      return {
        baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: process.env.JUDGE_MODEL ?? "qwen-plus-latest",
        apiKey: requireEnv("DASHSCOPE_API_KEY"),
        label: "qwen",
      };
    case "doubao":
      return {
        baseURL: "https://ark.cn-beijing.volces.com/api/v3",
        model: process.env.JUDGE_MODEL ?? "doubao-1-5-pro-32k-250115",
        apiKey: requireEnv("DOUBAO_API_KEY"),
        label: "doubao",
      };
    case "custom":
      return {
        baseURL: requireEnv("JUDGE_BASE_URL"),
        model: requireEnv("JUDGE_MODEL"),
        apiKey: requireEnv("JUDGE_API_KEY"),
        label: "custom",
      };
    default:
      throw new Error(`unknown JUDGE=${which}; expected hunyuan|qwen|doubao|custom`);
  }
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`env var ${name} is not set`);
  return v;
}

function loadCases(): Case[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = join(here, "cases.jsonl");
  const lines = readFileSync(path, "utf8").split("\n");
  const out: Case[] = [];
  for (const raw of lines) {
    const s = raw.trim();
    if (!s) continue;
    out.push(JSON.parse(s));
  }
  return out;
}

interface ToolPick {
  name: string;
  description: string;
}

function buildJudgePrompt(tools: ToolPick[], query: string): { system: string; user: string } {
  const toolBlock = tools
    .map((t) => `### ${t.name}\n${t.description}`)
    .join("\n\n");
  const system = `你是一个工具路由器。下面给你几个 \`ask_*\` 工具及其描述,以及一个用户查询。\n你的任务:判断这个查询应该调用哪一个工具,或者什么都不调用。\n规则:\n1. 必须输出严格 JSON,格式:{"tool": "ask_xxx"} 或 {"tool": null}\n2. 不要解释,不要多余字段\n3. 如果查询是通用编程问题(算法、数据结构、通用框架),或者不属于任何工具的擅长领域,返回 {"tool": null}\n4. 如果查询正好命中某个工具的擅长领域(看 ✅ 何时调用 部分),返回该工具名\n5. 跨多个工具的查询,选最契合的那一个\n\n可用工具:\n\n${toolBlock}`;
  const user = `用户查询:${query}\n\n你的判断(严格 JSON):`;
  return { system, user };
}

const JSON_TOOL_RE = /\{[^{}]*"tool"\s*:\s*(?:"([^"]+)"|null)[^{}]*\}/;

function parsePick(text: string): string | null | "parse_error" {
  const m = text.match(JSON_TOOL_RE);
  if (!m) return "parse_error";
  const inner = m[0];
  try {
    const obj = JSON.parse(inner) as { tool?: string | null };
    if (obj.tool === null || obj.tool === undefined) return null;
    if (typeof obj.tool === "string") return obj.tool;
    return "parse_error";
  } catch {
    return "parse_error";
  }
}

interface Stats {
  tp: number;
  fp: number;
  fn: number;
}

function newStats(): Stats {
  return { tp: 0, fp: 0, fn: 0 };
}

function precision(s: Stats): number {
  return s.tp + s.fp === 0 ? 0 : s.tp / (s.tp + s.fp);
}
function recall(s: Stats): number {
  return s.tp + s.fn === 0 ? 0 : s.tp / (s.tp + s.fn);
}
function f1(s: Stats): number {
  const p = precision(s);
  const r = recall(s);
  return p + r === 0 ? 0 : (2 * p * r) / (p + r);
}

async function main() {
  // Server logger writes to ~/.cache/...; suppress for clarity in eval CLI.
  disableFileLogging();
  setLogLevel("error");

  const judge = pickJudge();
  const { config } = loadConfig();
  const tools = buildToolsFromConfig(config);
  if (tools.length === 0) {
    throw new Error("no enabled experts; check your config and API key env vars");
  }

  const toolList: ToolPick[] = tools.map((t) => ({ name: t.name, description: t.description }));
  const allLabels = new Set<string | null>([null, ...toolList.map((t) => t.name)]);
  const cases = loadCases().filter((c) => c.expect === null || allLabels.has(c.expect));

  process.stdout.write(`# routing eval\n`);
  process.stdout.write(`judge: ${judge.label} (${judge.model})\n`);
  process.stdout.write(`tools: ${toolList.map((t) => t.name).join(", ")}\n`);
  process.stdout.write(`cases: ${cases.length}\n\n`);

  const client = new OpenAI({
    apiKey: judge.apiKey,
    baseURL: judge.baseURL,
    timeout: 30_000,
    maxRetries: 0,
  });

  const perExpert = new Map<string, Stats>();
  for (const t of toolList) perExpert.set(t.name, newStats());
  const negStats = newStats(); // treats "no tool" as a class
  let parseErrors = 0;
  let correct = 0;

  for (const c of cases) {
    const { system, user } = buildJudgePrompt(toolList, c.query);
    let pick: string | null | "parse_error" = "parse_error";
    let raw = "";
    try {
      const r = await client.chat.completions.create({
        model: judge.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: 50,
        temperature: 0,
      });
      raw = r.choices[0]?.message?.content ?? "";
      pick = parsePick(raw);
    } catch (e) {
      raw = `ERR: ${(e as Error).message}`;
    }

    if (pick === "parse_error") parseErrors++;

    const predicted: string | null = pick === "parse_error" ? null : pick;
    const expected = c.expect;
    const isCorrect = predicted === expected;
    if (isCorrect) correct++;

    // per-class stats (one-vs-rest)
    for (const [name, s] of perExpert) {
      if (predicted === name && expected === name) s.tp++;
      else if (predicted === name && expected !== name) s.fp++;
      else if (predicted !== name && expected === name) s.fn++;
    }
    if (predicted === null && expected === null) negStats.tp++;
    else if (predicted === null && expected !== null) negStats.fn++;
    else if (predicted !== null && expected === null) negStats.fp++;

    const tag = isCorrect ? "✓" : "✗";
    process.stdout.write(
      `${tag} ${c.id.padEnd(9)} expect=${String(expected).padEnd(14)} got=${String(predicted).padEnd(14)} | ${c.query.slice(0, 60)}\n`,
    );
  }

  process.stdout.write(`\n## per-class\n`);
  const rows: Array<[string, Stats]> = [];
  for (const [name, s] of perExpert) rows.push([name, s]);
  rows.push(["(no tool)", negStats]);
  for (const [name, s] of rows) {
    process.stdout.write(
      `- ${name.padEnd(14)}  P=${precision(s).toFixed(2)}  R=${recall(s).toFixed(2)}  F1=${f1(s).toFixed(2)}  (tp=${s.tp} fp=${s.fp} fn=${s.fn})\n`,
    );
  }

  const macroP = avg(rows.map(([, s]) => precision(s)));
  const macroR = avg(rows.map(([, s]) => recall(s)));
  const macroF1 = avg(rows.map(([, s]) => f1(s)));
  process.stdout.write(`\n## macro avg\n`);
  process.stdout.write(`P=${macroP.toFixed(3)}  R=${macroR.toFixed(3)}  F1=${macroF1.toFixed(3)}\n`);
  process.stdout.write(`accuracy=${(correct / cases.length).toFixed(3)} (${correct}/${cases.length})\n`);
  if (parseErrors > 0) {
    process.stdout.write(`\nWARNING: ${parseErrors} judge response(s) failed to parse — counted as null pick.\n`);
  }
}

function avg(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
