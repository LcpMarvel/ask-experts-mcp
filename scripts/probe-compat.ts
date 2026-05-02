/**
 * One-off probe of OpenAI-compat behavior across the 3 preset providers.
 * Run: tsx scripts/probe-compat.ts
 *
 * Output is intended to be hand-curated into docs/openai-compat.md, not
 * committed as canonical truth — provider behavior shifts.
 */
import OpenAI from "openai";

interface Target {
  provider: string;
  baseURL: string;
  model: string;
  apiKey: string | undefined;
}

const TARGETS: Target[] = [
  {
    provider: "hunyuan",
    baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
    model: "hunyuan-turbos-latest",
    apiKey: process.env.HUNYUAN_API_KEY,
  },
  {
    provider: "dashscope",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus-latest",
    apiKey: process.env.DASHSCOPE_API_KEY,
  },
  {
    provider: "doubao",
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    model: process.env.DOUBAO_PROBE_MODEL ?? "doubao-1-5-lite-32k-250115",
    apiKey: process.env.DOUBAO_API_KEY,
  },
];

interface ProbeResult {
  name: string;
  ok: boolean;
  detail: string;
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout(${ms}ms): ${label}`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function shortErr(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.message.replace(/\s+/g, " ").trim().slice(0, 220);
}

async function probe(target: Target): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  if (!target.apiKey) {
    out.push({ name: "apikey", ok: false, detail: "env var unset, skipping all probes" });
    return out;
  }
  const client = new OpenAI({
    apiKey: target.apiKey,
    baseURL: target.baseURL,
    timeout: 30_000,
    maxRetries: 0,
  });

  // 1. basic system + user
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [
          { role: "system", content: "你是一个简洁助手,只回答关键词。" },
          { role: "user", content: "回答 ping" },
        ],
        max_tokens: 8,
        temperature: 0,
      }),
      30_000,
      "basic",
    );
    const txt = r.choices[0]?.message?.content ?? "";
    const usage = r.usage;
    out.push({
      name: "basic_system+user",
      ok: !!txt.trim(),
      detail: `text="${txt.trim().slice(0, 30)}" usage=${JSON.stringify(usage)}`,
    });
  } catch (e) {
    out.push({ name: "basic_system+user", ok: false, detail: shortErr(e) });
  }

  // 2. multi-turn
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [
          { role: "system", content: "用一个数字回答。" },
          { role: "user", content: "1+1=" },
          { role: "assistant", content: "2" },
          { role: "user", content: "再加 3 等于多少" },
        ],
        max_tokens: 8,
        temperature: 0,
      }),
      30_000,
      "multi-turn",
    );
    const txt = r.choices[0]?.message?.content ?? "";
    out.push({
      name: "multi_turn",
      ok: /5/.test(txt),
      detail: `text="${txt.trim().slice(0, 30)}"`,
    });
  } catch (e) {
    out.push({ name: "multi_turn", ok: false, detail: shortErr(e) });
  }

  // 3. max_tokens enforcement (ask for 1 token)
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "数到 100,逐个数字写出来,中间空格分隔" }],
        max_tokens: 4,
        temperature: 0,
      }),
      30_000,
      "max_tokens",
    );
    const txt = r.choices[0]?.message?.content ?? "";
    const finish = r.choices[0]?.finish_reason;
    out.push({
      name: "max_tokens",
      ok: typeof finish === "string",
      detail: `len=${txt.length} finish_reason=${finish} usage_out=${r.usage?.completion_tokens}`,
    });
  } catch (e) {
    out.push({ name: "max_tokens", ok: false, detail: shortErr(e) });
  }

  // 4. response_format: json_object
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [
          { role: "system", content: "只输出 JSON 对象。" },
          { role: "user", content: '返回 {"ok": true} 这一个 JSON' },
        ],
        max_tokens: 64,
        temperature: 0,
        response_format: { type: "json_object" } as never,
      }),
      30_000,
      "json_object",
    );
    const txt = (r.choices[0]?.message?.content ?? "").trim();
    let parsed = false;
    try {
      JSON.parse(txt);
      parsed = true;
    } catch {
      /* */
    }
    out.push({
      name: "response_format_json_object",
      ok: parsed,
      detail: `text="${txt.slice(0, 60)}" parsed=${parsed}`,
    });
  } catch (e) {
    out.push({ name: "response_format_json_object", ok: false, detail: shortErr(e) });
  }

  // 5. tool calling / function calling
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "What's the weather in Beijing? Call the tool." }],
        max_tokens: 128,
        temperature: 0,
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Get weather for a city",
              parameters: {
                type: "object",
                properties: { city: { type: "string" } },
                required: ["city"],
              },
            },
          },
        ],
        tool_choice: "auto",
      }),
      30_000,
      "tools",
    );
    const tc = r.choices[0]?.message?.tool_calls;
    out.push({
      name: "tool_calls",
      ok: Array.isArray(tc) && tc.length > 0,
      detail: `tool_calls=${JSON.stringify(tc)?.slice(0, 120) ?? "none"}`,
    });
  } catch (e) {
    out.push({ name: "tool_calls", ok: false, detail: shortErr(e) });
  }

  // 6. stop sequences
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "依次写出: 苹果 香蕉 橙子 葡萄" }],
        max_tokens: 64,
        temperature: 0,
        stop: ["橙子"],
      }),
      30_000,
      "stop",
    );
    const txt = r.choices[0]?.message?.content ?? "";
    const finish = r.choices[0]?.finish_reason;
    out.push({
      name: "stop_sequences",
      ok: !txt.includes("橙子"),
      detail: `text="${txt.replace(/\s+/g, " ").trim().slice(0, 60)}" finish=${finish}`,
    });
  } catch (e) {
    out.push({ name: "stop_sequences", ok: false, detail: shortErr(e) });
  }

  // 7. n > 1
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "随便写一个数字" }],
        max_tokens: 8,
        temperature: 1,
        n: 2,
      }),
      30_000,
      "n=2",
    );
    out.push({
      name: "n_greater_than_1",
      ok: (r.choices?.length ?? 0) >= 2,
      detail: `choices=${r.choices?.length ?? 0}`,
    });
  } catch (e) {
    out.push({ name: "n_greater_than_1", ok: false, detail: shortErr(e) });
  }

  // 8. presence_penalty / frequency_penalty acceptance (no error = accepted)
  try {
    await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 4,
        temperature: 0,
        presence_penalty: 0.5,
        frequency_penalty: 0.5,
      }),
      30_000,
      "penalties",
    );
    out.push({ name: "presence/frequency_penalty", ok: true, detail: "accepted" });
  } catch (e) {
    out.push({ name: "presence/frequency_penalty", ok: false, detail: shortErr(e) });
  }

  // 9. seed (determinism is *not* tested, just acceptance)
  try {
    await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 4,
        temperature: 0,
        seed: 42,
      }),
      30_000,
      "seed",
    );
    out.push({ name: "seed", ok: true, detail: "accepted" });
  } catch (e) {
    out.push({ name: "seed", ok: false, detail: shortErr(e) });
  }

  // 10. logprobs
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 4,
        temperature: 0,
        logprobs: true,
        top_logprobs: 2,
      }),
      30_000,
      "logprobs",
    );
    const lp = r.choices[0]?.logprobs;
    out.push({
      name: "logprobs",
      ok: !!lp,
      detail: lp ? `present` : `accepted, but logprobs field absent`,
    });
  } catch (e) {
    out.push({ name: "logprobs", ok: false, detail: shortErr(e) });
  }

  // 11. usage fields shape
  try {
    const r = await withTimeout(
      client.chat.completions.create({
        model: target.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 4,
        temperature: 0,
      }),
      30_000,
      "usage",
    );
    const u = r.usage as Record<string, unknown> | undefined;
    out.push({
      name: "usage_fields",
      ok: !!u,
      detail: `keys=${u ? Object.keys(u).join(",") : "none"}`,
    });
  } catch (e) {
    out.push({ name: "usage_fields", ok: false, detail: shortErr(e) });
  }

  return out;
}

async function main() {
  for (const t of TARGETS) {
    process.stdout.write(`\n## ${t.provider} (${t.model})\n`);
    process.stdout.write(`baseURL: ${t.baseURL}\n\n`);
    const results = await probe(t);
    for (const r of results) {
      const tag = r.ok ? "OK  " : "FAIL";
      process.stdout.write(`- [${tag}] ${r.name}: ${r.detail}\n`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
