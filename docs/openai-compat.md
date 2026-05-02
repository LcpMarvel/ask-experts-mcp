# 预设 provider 的 OpenAI 兼容性偏差清单

`ask-experts-mcp` 走 OpenAI Chat Completions 非流式协议。本文记录三家预设 provider 与"参考 OpenAI 实现"的实测差异——只列**会让现成代码踩坑**的字段,而非全量协议比对。

> 本工具内部只用 `system + user` 消息、`max_tokens`、`temperature`、`stream: false` 这四项最小子集,因此下面任何一项偏差都**不影响 ask-experts-mcp 主流程**。但你接入 `provider: "custom"` 自定义 baseURL 时如果用了其他字段,得先看这张表。
>
> 数据时点:**2026-05-02**。最后一列是探测脚本(`scripts/probe-compat.ts`)的输出。各厂商更新频繁,本文也会过时——发现新坑欢迎 PR。

## 总表

| 字段 / 行为 | hunyuan (`hunyuan-turbos-latest`) | dashscope (`qwen-plus-latest`) | doubao |
|---|---|---|---|
| `system + user` | ✅ | ✅ | ⚠️ 未验证 |
| 多轮(含 assistant 历史) | ✅ | ✅ | ⚠️ 未验证 |
| `max_tokens` 截断 + `finish_reason: "length"` | ✅ | ✅ | ⚠️ 未验证 |
| `response_format: { type: "json_object" }` | ✅ | ✅ | ⚠️ 未验证 |
| `tools` / `tool_choice: "auto"` | ✅ | ✅ | ⚠️ 未验证 |
| `stop` 序列 | ❌ 静默忽略 | ✅ | ⚠️ 未验证 |
| `n > 1`(多候选) | ❌ 始终返回 1 个 | ✅ | ⚠️ 未验证 |
| `presence_penalty` / `frequency_penalty` | ❌ 范围限定 `[1.0, 2.0]`(非 OpenAI 标准) | ✅ | ⚠️ 未验证 |
| `seed` | ✅(接受参数,未验证确定性) | ✅ | ⚠️ 未验证 |
| `logprobs` / `top_logprobs` | ❌ 接受参数但不返回字段 | ✅ | ⚠️ 未验证 |
| `usage` 字段 | ✅ `{prompt,completion,total}_tokens` | ✅ 同上 | ⚠️ 未验证 |

图例:✅ 行为与 OpenAI 一致;❌ 不一致或缺失;⚠️ 本次没测出来。

---

## 各家具体说明

### hunyuan(腾讯混元)

**坑:**

- **`stop` 序列被静默忽略**——传 `stop: ["X"]` 不会报错,但输出里照样会出现 `X`。如果你的代码依赖 stop 截断,得改成在客户端用文本匹配后处理。
- **`n` 始终返回 1 个 choice**——不能用混元做 best-of-N 采样。
- **`presence_penalty` / `frequency_penalty` 取值范围非标准**:服务端要求 `[1.0, 2.0]`(OpenAI 是 `[-2.0, 2.0]`)。传 OpenAI 默认值 `0` 会直接 400。
- **`logprobs: true` 不返回 logprobs 字段**——服务端不报错也不给数据,要做置信度分析的话别靠这个。

**已验证 OK:**

- 多轮 messages、`max_tokens` 截断与 `finish_reason`、`response_format: { type: "json_object" }`、`tools` / function calling、`seed` 接受参数、`usage` 字段完整。
- 短问答测出延迟约 800ms-1.1s,首 token 慢一点。

**baseURL:** `https://api.hunyuan.cloud.tencent.com/v1`

### dashscope(阿里 Qwen)

实测下来本次探测的全部 11 项都与 OpenAI 行为一致。已知**协议级**差异(本次没踩到、网上有反馈):

- 一些更老的 qwen 版本不返回 `choices[0].finish_reason`;`qwen-plus-latest` 实测有返回 `length`/`stop`。
- DashScope 还有一套**原生(非 OpenAI 兼容)**接口在 `/api/v1` 路径下;OpenAI 兼容层在 `/compatible-mode/v1`,**确保 baseURL 后缀写对**(预设里已经写好)。
- 流式分块格式与 OpenAI 一致,但 `usage` 字段在流式最后一块才到——本工具非流式不踩这个。

**baseURL:** `https://dashscope.aliyuncs.com/compatible-mode/v1`

### doubao(字节豆包 / 火山方舟)

**本次未验证。** 测试账号未开通任何 doubao 模型(`doubao-seed-1-6-250615`、`doubao-1-5-lite-32k-250115` 都返回 404 "has not activated the model")。火山方舟是**按 endpoint 显式开通**的——拿到 API Key 不等于全部模型可用,**用之前要先在控制台 → 开通管理里把目标模型激活**。

已知协议级差异(社区反馈,未本工具实测):

- 模型名要写**完整 endpoint id 或带日期后缀**(如 `doubao-1-5-pro-32k-250115`),不能像 OpenAI 那样写 `doubao-1-5-pro` 简短别名。
- 部分 doubao 模型 `tool_choice` 只支持 `"auto"` / `"none"`,不支持 `{ type: "function", function: {...} }` 这种显式指定。
- `response_format: { type: "json_schema", ... }` 仅 doubao-1-5 系列以上支持。

把这些坑确认下来需要一个开通了模型的账号。建议在 PR 里附带 `tsx scripts/probe-compat.ts` 的输出来更新本表。

**baseURL:** `https://ark.cn-beijing.volces.com/api/v3`

---

## 复测

```bash
HUNYUAN_API_KEY=sk-xxx \
DASHSCOPE_API_KEY=sk-xxx \
DOUBAO_API_KEY=sk-xxx \
  npx tsx scripts/probe-compat.ts
```

每条用例都是单次调用,失败不阻断后续。改动 `TARGETS` 数组就能加 provider 或换 model。

如果你要测**未开通完整模型权限**的 doubao 账号,可以设置:

```bash
DOUBAO_PROBE_MODEL=<你账号已开通的具体模型> npx tsx scripts/probe-compat.ts
```
