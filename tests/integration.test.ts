import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import nock from "nock";
import { callExpert } from "../src/llm/client.js";
import { ExpertCallError } from "../src/utils/errors.js";
import type { Expert, ResolvedExpertise } from "../src/config/schema.js";
import "./_helpers.js";

const ORIGIN = "https://api.example.com";

beforeAll(() => {
  nock.disableNetConnect();
});

afterAll(() => {
  nock.enableNetConnect();
});

beforeEach(() => {
  nock.cleanAll();
});

afterEach(() => {
  // Verify all registered interceptors were consumed; pending = unexpected non-call.
  if (!nock.isDone()) {
    const pending = nock.pendingMocks();
    nock.cleanAll();
    throw new Error(`Pending nock interceptors: ${pending.join(", ")}`);
  }
});

const expert = (overrides: Partial<Expert> = {}): Expert => ({
  name: "h",
  provider: "custom",
  apiKey: "sk-test",
  model: "test-model",
  baseURL: `${ORIGIN}/v1`,
  ...overrides,
});

const expertise: ResolvedExpertise = {
  summary: "测试",
  trigger_keywords: ["k1"],
  avoid_keywords: [],
};

const okResponse = (
  content: string,
  extras: { reasoning_content?: string } = {},
) => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1700000000,
  model: "test-model",
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content,
        ...(extras.reasoning_content !== undefined
          ? { reasoning_content: extras.reasoning_content }
          : {}),
      },
      finish_reason: "stop",
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
});

describe("callExpert — happy path", () => {
  it("returns assistant content from a 200 response", async () => {
    nock(ORIGIN).post("/v1/chat/completions").reply(200, okResponse("你好"));
    const r = await callExpert(expert(), expertise, { question: "Q" });
    expect(r.text).toBe("你好");
    expect(r.usage?.prompt_tokens).toBe(10);
    expect(r.usage?.completion_tokens).toBe(5);
    expect(r.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("constructs correct request body (model, messages, params, non-streaming)", async () => {
    let captured: Record<string, unknown> | undefined;
    nock(ORIGIN)
      .post("/v1/chat/completions", (body: Record<string, unknown>) => {
        captured = body;
        return true;
      })
      .reply(200, okResponse("ok"));

    await callExpert(
      expert({ max_tokens: 1234, temperature: 0.7 }),
      { ...expertise, summary: "微信小程序" },
      { question: "Q", context: "ctx", response_language: "en" },
    );

    expect(captured).toBeDefined();
    expect(captured!.model).toBe("test-model");
    expect(captured!.stream).toBe(false);
    expect(captured!.max_tokens).toBe(1234);
    expect(captured!.temperature).toBe(0.7);
    const messages = captured!.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toMatch(/微信小程序/);
    expect(messages[0].content).toMatch(/Answer in English/);
    expect(messages[1].role).toBe("user");
    expect(messages[1].content).toBe("Q\n\n上下文:\nctx");
  });

  it("sends Authorization header with the configured API key", async () => {
    let authHeader: string | undefined;
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(function (_uri, _body) {
        authHeader = this.req.headers.authorization as string | undefined;
        return [200, okResponse("ok")];
      });
    await callExpert(expert({ apiKey: "sk-real-1234" }), expertise, { question: "Q" });
    expect(authHeader).toBe("Bearer sk-real-1234");
  });
});

describe("callExpert — error mapping & retry policy", () => {
  it("does NOT retry on 401 (auth)", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(401, { error: { message: "bad key" } });

    await expect(
      callExpert(expert(), expertise, { question: "Q" }),
    ).rejects.toMatchObject({ code: "auth", retryable: false });
  });

  it("does NOT retry on 429 (rate_limit)", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(429, { error: { message: "limit" } });

    await expect(callExpert(expert(), expertise, { question: "Q" })).rejects.toMatchObject({
      code: "rate_limit",
    });
  });

  it("retries once on 500 and succeeds the second time", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(500, { error: { message: "server" } });
    nock(ORIGIN).post("/v1/chat/completions").reply(200, okResponse("recovered"));

    const r = await callExpert(expert(), expertise, { question: "Q" });
    expect(r.text).toBe("recovered");
  });

  it("retries once on 500 then fails on second 500", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(500, { error: { message: "fail1" } });
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(500, { error: { message: "fail2" } });

    await expect(callExpert(expert(), expertise, { question: "Q" })).rejects.toMatchObject({
      code: "server",
    });
  });

  it("does NOT retry on timeout", async () => {
    nock(ORIGIN).post("/v1/chat/completions").delay(500).reply(200, okResponse("late"));
    await expect(
      callExpert(expert({ timeout_ms: 100 }), expertise, { question: "Q" }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  // Note: connection-error retry path shares its retry logic with 5xx retry above
  // (both go through `ExpertCallError.retryable=true`). nock can't reliably emit a
  // socket-level error that the openai SDK's node-fetch will surface as
  // APIConnectionError, so we don't have a clean way to integration-test it.
  // The classifier mapping is covered by code review.

  it("returns 'empty' error when content is empty string", async () => {
    nock(ORIGIN).post("/v1/chat/completions").reply(200, okResponse(""));
    await expect(callExpert(expert(), expertise, { question: "Q" })).rejects.toMatchObject({
      code: "empty",
    });
  });

  it("returns 'empty' error when content is whitespace-only", async () => {
    nock(ORIGIN).post("/v1/chat/completions").reply(200, okResponse("   \n  "));
    await expect(callExpert(expert(), expertise, { question: "Q" })).rejects.toMatchObject({
      code: "empty",
    });
  });
});

describe("callExpert — thinking modes", () => {
  it("drops reasoning_content by default (thinking=drop)", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(200, okResponse("answer", { reasoning_content: "thought process" }));
    const r = await callExpert(expert(), expertise, { question: "Q" });
    expect(r.text).toBe("answer");
    expect(r.text).not.toMatch(/thought process/);
  });

  it("prepends reasoning_content with <thinking> block when thinking=prepend", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(200, okResponse("answer", { reasoning_content: "thought process" }));
    const r = await callExpert(expert({ thinking: "prepend" }), expertise, {
      question: "Q",
    });
    expect(r.text).toBe("<thinking>\nthought process\n</thinking>\n\nanswer");
  });

  it("uses delimiter format when thinking=separate", async () => {
    nock(ORIGIN)
      .post("/v1/chat/completions")
      .reply(200, okResponse("answer", { reasoning_content: "thought process" }));
    const r = await callExpert(expert({ thinking: "separate" }), expertise, {
      question: "Q",
    });
    expect(r.text).toMatch(/===THINKING===/);
    expect(r.text).toMatch(/===ANSWER===/);
    expect(r.text).toMatch(/thought process/);
    expect(r.text).toMatch(/answer$/);
  });

  it("does not inject thinking markers when reasoning_content is absent", async () => {
    nock(ORIGIN).post("/v1/chat/completions").reply(200, okResponse("plain answer"));
    const r = await callExpert(expert({ thinking: "prepend" }), expertise, {
      question: "Q",
    });
    expect(r.text).toBe("plain answer");
  });
});

describe("callExpert — preset baseURL fallback", () => {
  it("uses preset baseURL when expert has no explicit baseURL", async () => {
    nock("https://ark.cn-beijing.volces.com")
      .post("/api/v3/chat/completions")
      .reply(200, okResponse("doubao-answer"));

    const r = await callExpert(
      {
        name: "doubao",
        provider: "doubao",
        apiKey: "sk-test",
        model: "doubao-seed-1-6-250615",
      },
      expertise,
      { question: "Q" },
    );
    expect(r.text).toBe("doubao-answer");
  });
});
