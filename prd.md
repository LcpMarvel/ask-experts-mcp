# PRD: ask-experts-mcp

> 让 Claude Code(以及任意 MCP 客户端)在遇到自己不擅长的领域知识时,主动咨询训练数据更对口的专家模型。

---

## 1. 背景与动机

### 1.1 问题

Claude 在很多**中文互联网生态特有的领域**上,训练数据覆盖明显不如国产模型:

- 微信生态(小程序、公众号、企业微信、视频号)→ 混元最熟
- 阿里云 / 钉钉 / 通义系产品 / 1688 / 淘宝开放平台 → Qwen 最熟
- 抖音 / 飞书 / 火山引擎 / 字节系开放平台 → 豆包最熟
- 国内合规 / 备案 / 信通院规范 → 国产模型普遍优于 Claude
- 中文金融研报 / A 股 / 新三板 → 国产模型对术语和披露格式更熟

用户当前的 workaround 是手动开多个 chat 窗口去问不同模型,粘贴上下文,再粘贴回来。低效且打断心流。

### 1.2 已有方案的不足

- **`second-opinion` / `llm-council` 类 MCP**:面向"多模型对比"场景,工具描述是"咨询一群专家",不是"针对特定领域咨询特定专家"。Claude 无法判断什么时候该用、用哪一个。
- **OpenRouter 中转**:解决了访问问题,没解决**路由问题**(Claude 不知道该选哪个模型)。
- **腾讯混元 3D MCP**:只做 3D 生成,不是文本问答。

**核心缺失**:没有一个 MCP 显式承担"领域路由"职责——把"哪类问题该问哪个模型"这件事告诉 Claude。

### 1.3 设计原则

1. **路由决策权交给主调用 LLM(Claude)**。MCP 不做二次 LLM 路由,避免延迟和成本叠加。
2. **元数据驱动**。每个专家模型的"擅长领域"通过工具描述清楚地暴露给 Claude,Claude 看描述就能选对人。
3. **任意 OpenAI 兼容端点**。底层只对接 OpenAI Chat Completions API,baseURL + model 配置化。
4. **零运行时依赖判定**。配置加载后,工具列表静态生成,不在运行时调小模型路由。

---

## 2. 目标与非目标

### 2.1 目标

- 用户在配置文件里声明 N 个专家模型(每个有 apiKey、baseURL、model、擅长领域描述)
- 启动后,MCP 暴露 N 个独立工具:`ask_hunyuan`、`ask_qwen`、`ask_doubao` ...
- 每个工具的 description 清楚说明"什么样的问题该用我"
- Claude Code 自然语言对话中,遇到对应领域问题主动调用
- 支持预设(`provider: "hunyuan"` 自动填 baseURL 和默认擅长领域),也支持完全自定义

### 2.2 非目标

- ❌ 不做模型对比 / 多模型并发 / 投票仲裁(那是 `llm-council` 的事)
- ❌ 不做对话历史管理(每次 `ask_*` 是无状态单轮调用)
- ❌ 不做内置 LLM 二次路由(增加成本和延迟)
- ❌ 不做模型托管 / 代理层 / 鉴权层(用户自己持有 API Key)
- ❌ 不做流式输出(MCP 协议返回完整结果即可,Claude 不需要看到流)
- ❌ 不做工具自动发现(用户必须显式配置,避免不可控的工具膨胀)

---

## 3. 用户画像与典型场景

### 3.1 用户画像

- 主力 IDE 是 Claude Code(或 Cursor / Cline 等支持 MCP 的客户端)
- 在中文互联网生态做开发(微信小程序、阿里云项目、抖音小程序等)
- 已经持有至少一家国产大模型的 API Key
- 能编辑 JSON 配置文件,能跑 `npx` 或 `claude mcp add` 命令

### 3.2 典型场景

**场景 A — 微信小程序登录流程**

```
用户:帮我实现微信小程序登录,要拿到 unionid
Claude:[识别为微信小程序场景] 调用 ask_hunyuan(question="...")
混元:[返回准确的 wx.login → code2session → unionid 流程]
Claude:[基于混元返回写代码]
```

**场景 B — 多领域混合问题**

```
用户:我的小程序前端调用阿里云 OSS 直传,签名怎么算?
Claude:[识别两个领域]
  并行调用 ask_hunyuan(question="小程序前端发起请求的限制和签名注入方式")
  并行调用 ask_qwen(question="OSS 直传签名算法和 STS 临时凭证")
  综合两边的回答给出方案
```

**场景 C — Claude 自己就会的问题**

```
用户:写一个二分查找
Claude:[判断为通用算法,不调用任何 ask_* 工具,直接回答]
```

**场景 D — 用户显式指定**

```
用户:用混元帮我看下这段代码哪里有问题
Claude:[识别用户显式意图] 调用 ask_hunyuan(question="...", context=代码)
```

---

## 4. 核心架构

### 4.1 整体流程

```
┌─────────────┐
│ Claude Code │
└──────┬──────┘
       │ MCP (stdio)
       ▼
┌─────────────────────────────────────────┐
│  ask-experts-mcp                        │
│                                         │
│  启动时:读取 config.json                │
│   ↓                                     │
│  动态注册工具:                          │
│   - ask_hunyuan (description: 微信...)  │
│   - ask_qwen    (description: 阿里...)  │
│   - ask_doubao  (description: 字节...)  │
│                                         │
│  运行时:每次工具调用                    │
│   ↓                                     │
│  POST {baseURL}/chat/completions        │
└──────┬──────────────────────────────────┘
       │ HTTPS
       ▼
┌────────────────────────────────────────┐
│ OpenAI 兼容端点(混元/Qwen/豆包/...)   │
└────────────────────────────────────────┘
```

### 4.2 关键设计:工具描述决定一切

整个产品的成败取决于一件事:**Claude 看到工具描述能不能正确判断该不该调用、该调用哪个**。

每个工具的 description 必须包含三部分:

1. **WHEN(什么时候用)**:精确列出领域关键词
2. **WHEN NOT(什么时候不用)**:防止过度调用
3. **HOW(怎么提问)**:提示 Claude 把上下文也传过去

#### 反面例子(不要这样写)

```
ask_hunyuan: 调用腾讯混元大模型回答问题。
```
→ Claude 看不出什么时候该用,基本不会触发,或者乱触发。

#### 正面例子

```
ask_hunyuan: 向腾讯混元大模型咨询。当问题涉及以下任一领域时调用此工具:

✅ 何时调用:
  - 微信生态:小程序(wx API、组件、生命周期、登录、支付、订阅消息、云开发)
  - 微信公众号、企业微信、视频号开发
  - 腾讯云产品具体接入(COS、SCF、CLS、即时通信 IM、TRTC)
  - 腾讯系开放平台 SDK 和最佳实践
  - QQ 互联、QQ 小程序

❌ 何时不调用:
  - 通用编程问题(算法、数据结构、设计模式)
  - 非腾讯系国内厂商的产品(那是 ask_qwen / ask_doubao 的领域)
  - 海外服务和 SDK

📝 提问技巧:
  - 在 question 里写清楚具体问题,在 context 里附上相关代码、报错、版本信息
  - 提供基础库版本(小程序场景)或 SDK 版本(腾讯云场景)能拿到更准确的答案
```

### 4.3 路由策略:配置驱动 + Claude 自选

**没有内置 LLM 路由器**。整个路由逻辑由 Claude 基于工具描述自己完成。

理由:
- 调用方 Claude 已经在做 reasoning,让它顺便选模型零额外成本
- 内置路由会增加一次 LLM 调用(延迟 + 费用)
- 内置路由会和 Claude 的判断互相打架(谁说了算?)
- 工具描述写好,Claude 选得不会比一个小模型差

---

## 5. 配置规范

> ⚠️ **安全提示**:`apiKey` **强烈建议只写 `${ENV_VAR}` 占位符**,不要把明文 Key 写进配置文件。配置文件常被 git 追踪、被备份工具同步,明文 Key 是常见泄露源。MCP 启动时会对所有明文 Key 字段打 warning。

### 5.1 配置文件位置与合并策略

**查找顺序**(三个来源都存在时全部加载,按下面规则合并,而不是简单后者覆盖前者):

1. `~/.config/ask-experts/config.json`(全局默认)
2. `${PROJECT}/.ask-experts.json`(项目级)
3. 启动时通过 `--config <path>` 显式指定(优先级最高,见下)

**合并规则**:

- `defaults` 字段:**深合并**,后层覆盖前层的同名字段
- `experts` 列表:按 `name` 做 **list-merge**
  - 项目级出现的 expert,如果全局有同名,字段级深合并(项目级字段覆盖全局字段)
  - 项目级出现的新 expert(全局没有),追加进列表
  - 项目级里如果想**屏蔽**全局某个 expert,显式写 `{ "name": "hunyuan", "enabled": false }`
- `--config <path>` 指定时:**完全替换**前两层(用于 CI / 临时测试场景,不参与合并)

合并结果 = 启动后实际生效的 expert 列表。`ask-experts-mcp list`(见 §7.4)可打印合并后的最终配置,便于排错。

### 5.2 配置文件 Schema

```json
{
  "$schema": "https://raw.githubusercontent.com/<repo>/main/schema.json",
  "experts": [
    {
      "name": "hunyuan",
      "provider": "hunyuan",
      "apiKey": "${HUNYUAN_API_KEY}",
      "model": "hunyuan-turbos-latest",
      "enabled": true
    },
    {
      "name": "qwen",
      "provider": "dashscope",
      "apiKey": "${DASHSCOPE_API_KEY}",
      "model": "qwen-plus-latest",
      "max_tokens": 4096
    },
    {
      "name": "deepseek-r",
      "provider": "deepseek",
      "apiKey": "${DEEPSEEK_API_KEY}",
      "model": "deepseek-reasoner",
      "max_tokens": 8192,
      "thinking": "drop"
    },
    {
      "name": "my-finetuned-bot",
      "provider": "custom",
      "baseURL": "https://my-internal-llm.company.com/v1",
      "apiKey": "${INTERNAL_LLM_KEY}",
      "model": "company-rag-v2",
      "expertise": {
        "override": true,
        "summary": "公司内部知识库 RAG,擅长内部业务流程和制度",
        "trigger_keywords": ["内部 SOP", "审批流程", "公司制度"],
        "avoid_keywords": [],
        "system_prompt": "你是公司内部知识专家,严格基于检索到的内部文档回答。"
      }
    }
  ],
  "defaults": {
    "timeout_ms": 60000,
    "max_tokens": 2048,
    "temperature": 0.3,
    "log_level": "info"
  }
}
```

### 5.3 字段说明

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | 工具名后缀,生成的工具是 `ask_{name}`。要求小写、字母数字下划线;**全局唯一**,合并后重名报错退出 |
| `provider` | ✅ | 预设值之一:`hunyuan` / `dashscope` / `doubao` / `deepseek` / `zhipu` / `moonshot` / `openai` / `custom` |
| `apiKey` | ✅ | API Key。**强烈建议**用 `${ENV_VAR}` 占位符,启动时从环境变量读取(见下方"环境变量替换语义") |
| `model` | ✅ | 模型名,不同 provider 取值不同 |
| `baseURL` | ⚠️ | provider=`custom` 时必填;预设 provider 自动填充,显式写则覆盖预设(用于切代理/网关) |
| `enabled` | ❌ | 默认 true;设 false 可临时禁用某专家而不删配置(项目级 `enabled: false` 可屏蔽全局 expert) |
| `expertise` | ❌ | 自定义擅长领域元数据;预设 provider 有内置默认值。合并语义见 §5.4 |
| `timeout_ms` / `max_tokens` / `temperature` | ❌ | **per-expert 覆盖** `defaults` 同名字段。reasoning 模型常需更大 `max_tokens` |
| `thinking` | ❌ | 思考类模型(deepseek-reasoner / qwen-thinking / doubao-seed 思考模式)的 `reasoning_content` 处理:`"drop"`(默认,丢弃)/ `"prepend"`(以 `<thinking>...</thinking>` 块附在答案前)/ `"separate"`(返回多段 content) |

**环境变量替换语义**:

- `apiKey` 字段值匹配 `^\$\{([A-Z_][A-Z0-9_]*)\}$` 时,从环境变量读取
- 环境变量未设置或为空字符串时:**该 expert 自动 disable + 启动时 stderr 打印 warning**(不要让整个 server 起不来,因为用户可能只是没配某一家的 Key)
- 字面值非占位符格式时:按明文 Key 处理,但启动时打 warning 提醒用户改用环境变量

### 5.4 预设 provider 内置元数据与 `expertise` 合并语义

每个预设 provider 在代码里有一份默认的 `expertise` 元数据(就是 §4.2 的"正面例子")。`provider: "custom"` 没有预设,必须自填。

**合并规则(字段级,默认深合并;`override: true` 时整体替换)**:

| 用户写法 | 效果 |
|---|---|
| 不写 `expertise` | 完全使用预设 |
| `expertise: { summary: "…" }` | summary **替换**预设 summary;其他字段保留预设 |
| `expertise: { summary_append: "…" }` | summary 是"预设 summary + 换行 + 用户值";其他字段保留预设 |
| `expertise: { trigger_keywords: [...] }` | trigger_keywords **替换**(显式列表覆盖默认列表) |
| `expertise: { trigger_keywords_append: [...] }` | 追加到预设列表末尾 |
| `expertise: { avoid_keywords: [...] }` / `..._append` | 同上 |
| `expertise: { system_prompt: "…" }` | **完全替换** §5.5 的默认 system prompt 模板 |
| `expertise: { system_prompt_append: "…" }` | 在默认模板末尾追加一段(常见诉求:加一句业务约束) |
| `expertise: { override: true, ... }` | **整体替换**,未列出字段视为空。用于 `custom` provider 或想从零定义时 |

**字段级合并的优势**:用户只想加一个 trigger keyword,不需要把整段预设抄一遍。

预设 provider 列表(v1.0):

| provider | baseURL | 推荐 model | 默认领域 |
|---|---|---|---|
| `hunyuan` | https://api.hunyuan.cloud.tencent.com/v1 | hunyuan-turbos-latest | 微信生态、腾讯云、QQ |
| `dashscope` | https://dashscope.aliyuncs.com/compatible-mode/v1 | qwen-plus-latest | 阿里云、钉钉、淘宝/天猫 |
| `doubao` | https://ark.cn-beijing.volces.com/api/v3 | doubao-seed-1-6-250615 | 字节系、抖音、飞书、火山引擎 |
| `deepseek` | https://api.deepseek.com/v1 | deepseek-chat | 通用代码、数学推理 |
| `zhipu` | https://open.bigmodel.cn/api/paas/v4 | glm-4.6 | 通用中文、政企领域 |
| `moonshot` | https://api.moonshot.cn/v1 | kimi-latest | 长文本、文档分析 |
| `openai` | https://api.openai.com/v1 | gpt-5 | 通用海外、英文场景 |

> 注:具体 model 名和价格需在用户配置时核实(各厂商命名可能调整)。

### 5.5 系统提示词模板

每个专家模型在调用时,MCP 会自动包装一个 system prompt。模板里的 `{response_language_directive}` 由调用时的 `response_language` 参数注入(见 §6.1):

```
你是 {expertise.summary} 领域的专家。请基于官方文档和最佳实践,直接、准确地回答用户的技术问题。

回答要求:
1. 直接给出答案,不要客套
2. 涉及 API 时给出准确的接口名、参数、返回值
3. 涉及版本差异(如基础库版本、SDK 版本)时明确说明
4. 如果问题超出你的领域,直接说明,不要勉强回答
{response_language_directive}
{system_prompt_append}
```

**`{response_language_directive}` 的取值**:

| `response_language` | 注入内容 |
|---|---|
| `"zh"`(默认) | `5. 用中文回答,代码注释也用中文` |
| `"en"` | `5. Answer in English, including code comments` |
| `"auto"` | `5. 用与用户提问相同的语言回答` |

**覆盖语义**(与 §5.4 一致):

- `expertise.system_prompt`:**完全替换**整个模板(此时 `response_language` 不再注入,由用户自己负责)
- `expertise.system_prompt_append`:追加到模板末尾,渲染到 `{system_prompt_append}` 占位符位置
- 都不写时,`{system_prompt_append}` 渲染为空

---

## 6. MCP 工具定义

### 6.1 工具 Schema

每个 `ask_{name}` 工具的入参 Schema 都相同:

```typescript
{
  name: "ask_{name}",
  description: "<动态生成的擅长领域描述>",
  inputSchema: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "向专家提的具体技术问题。要清晰具体,包含足够的判断信息。"
      },
      context: {
        type: "string",
        description: "可选的额外上下文:相关代码片段、报错信息、配置文件、当前版本等。提供越多上下文,回答质量越高。"
      },
      response_language: {
        type: "string",
        enum: ["zh", "en", "auto"],
        default: "zh",
        description: "期望的回答语言。默认中文。该值会注入到 system prompt(见 §5.5),除非 expert 配置了完整的自定义 system_prompt(此时由用户自负责语言控制)。"
      }
    },
    required: ["question"]
  }
}
```

### 6.2 工具描述动态生成规则

启动时,对每个 enabled 的 expert,按如下模板拼装 description:

```
向 {provider 显示名} 咨询。{expertise.summary}

✅ 何时调用:
{expertise.trigger_keywords 渲染为每行一个,带 -}

❌ 何时不调用:
{expertise.avoid_keywords 渲染;若为空则只保留下面通用兜底}
- 通用编程问题不要调用此工具

📝 提问技巧:
- question 写清楚具体问题
- context 附上代码 / 报错 / 版本号,显著提升回答质量
- 涉及多领域时,可以并行调用多个 ask_* 工具
```

**长度约束与截断策略**:

每个 description 上限 **1000 字符**(约 250 tokens)。超长时按以下**优先级保留 → 截断**:

1. 首行 `向 X 咨询。{summary}` —— **始终保留完整**
2. `✅ 何时调用` 列表 —— 高优先级,超量时保留前 N 条,末尾追加 `(...省略 K 条)`
3. `❌ 何时不调用` 列表 —— 中优先级,空则跳过整个区块(只渲染兜底那一行)
4. `📝 提问技巧` —— 低优先级,优先被截掉

启动时如果某个 expert 的 description 在压缩后仍超 1000 字符,**stderr 打 warning**,但不阻断启动(因为关键的 trigger_keywords 已经被保留)。

**空列表 fallback**:若 `trigger_keywords` 为空,启动时**报错退出**(没有 trigger,Claude 无从判断,这种 expert 配了等于没配)。

### 6.3 调用流程

```
Claude Code
  │ ask_hunyuan(question="...", context="...")
  ▼
ask-experts-mcp
  │ 构造 Chat Completions 请求:
  │   POST {baseURL}/chat/completions
  │   {
  │     "model": "{model}",
  │     "messages": [
  │       {"role": "system", "content": "{system_prompt}"},
  │       {"role": "user", "content": "{question}\n\n上下文:\n{context}"}
  │     ],
  │     "temperature": 0.3,
  │     "max_tokens": 2048
  │   }
  ▼
Provider API
  │ 返回 completion
  ▼
ask-experts-mcp
  │ 提取 choices[0].message.content
  │ 返回 MCP tool result:
  │   { content: [{ type: "text", text: "..." }] }
  ▼
Claude Code
```

### 6.4 错误处理

| 错误类型 | MCP 行为 |
|---|---|
| API Key 无效(401 / 403) | **不重试**,返回明确错误,提示用户检查配置 |
| 配额耗尽(429) | **不重试**,返回错误,建议用户切换其他 expert |
| 超时(>timeout_ms) | **不重试**(避免 turn 阻塞翻倍),返回错误,Claude 可决定是否重试 |
| 5xx 服务端错误 | **重试 1 次**(指数退避 1s),失败则返回错误 |
| 连接错误 / DNS 失败 | **重试 1 次**(指数退避 1s),失败则返回错误 |
| 模型返回空响应 | 返回错误,不返回空字符串(空响应通常意味着上游异常) |

**可观测性**:

- 所有日志写入 stderr(MCP stdio 的标准做法)+ `~/.cache/ask-experts/log/server.log`(滚动,最多 5MB × 3 文件)
- 启动时打印一次配置加载摘要(脱敏:apiKey 只显示前后各 4 字符):每个 expert 的 name / provider / model / enabled 状态
- 每次工具调用打印一行:`[timestamp] ask_<name> latency=<ms> tokens_in=<n> tokens_out=<n> status=<ok|err:<code>>`
- `log_level: "debug"` 时额外打印请求/响应体(脱敏 apiKey)

错误返回格式:

```json
{
  "isError": true,
  "content": [{
    "type": "text",
    "text": "调用 hunyuan 失败:API Key 无效(401)。请检查 ~/.config/ask-experts/config.json 中的 apiKey 字段。"
  }]
}
```

---

## 7. 工程实现

### 7.1 技术选型

| 项目 | 选择 | 理由 |
|---|---|---|
| 语言 | TypeScript | MCP SDK 主推 TS;包发布到 npm 自然 |
| 运行时 | Node.js ≥18 | MCP SDK 要求 |
| MCP SDK | `@modelcontextprotocol/sdk` | 官方 SDK |
| HTTP 客户端 | `openai` (官方 npm 包) | OpenAI 兼容端点统一用这个,省得自己处理重试/类型 |
| 配置校验 | `zod` | Schema 校验 + 类型推断一体 |
| 测试 | `vitest` | 快、TS 友好 |
| 打包 | `tsup` | 输出 ESM/CJS 双格式 |

### 7.2 项目结构

```
ask-experts-mcp/
├── src/
│   ├── index.ts              # 入口,启动 MCP server
│   ├── config/
│   │   ├── schema.ts         # zod schema
│   │   ├── loader.ts         # 配置加载 + 环境变量替换 + 三层合并
│   │   ├── merge.ts          # expertise 字段级合并(§5.4)
│   │   └── presets.ts        # build 时从 presets/*.json 生成,不要手改 .ts
│   ├── mcp/
│   │   ├── server.ts         # MCP server 初始化
│   │   ├── tool-builder.ts   # 根据 config 动态生成工具
│   │   └── tool-handler.ts   # 工具调用 → LLM 调用
│   ├── llm/
│   │   ├── client.ts         # OpenAI 兼容客户端封装
│   │   └── prompt.ts         # system prompt 模板
│   └── utils/
│       ├── logger.ts
│       └── errors.ts
├── tests/
│   ├── config.test.ts
│   ├── tool-builder.test.ts
│   └── e2e.test.ts           # 用 mock provider 跑端到端
├── presets/                   # **source of truth** —— 预设 expertise 元数据
│   ├── hunyuan.json           # build 时通过脚本生成 src/config/presets.ts
│   ├── dashscope.json         # 社区改 preset 只改 JSON 即可
│   └── ...
├── examples/
│   ├── claude-code-config.md
│   └── cursor-config.md
├── package.json
├── tsconfig.json
├── README.md                 # 包含安装、配置、使用、调优 4 部分
├── LICENSE                   # MIT
└── CHANGELOG.md
```

### 7.3 安装与启动

**全局安装**:

```bash
npm install -g ask-experts-mcp
```

**注册到 Claude Code**:

```bash
claude mcp add ask-experts \
  -e HUNYUAN_API_KEY=sk-xxx \
  -e DASHSCOPE_API_KEY=sk-xxx \
  -- npx ask-experts-mcp
```

**或手写 `.mcp.json`**:

```json
{
  "mcpServers": {
    "ask-experts": {
      "command": "npx",
      "args": ["-y", "ask-experts-mcp"],
      "env": {
        "HUNYUAN_API_KEY": "sk-xxx",
        "DASHSCOPE_API_KEY": "sk-xxx"
      }
    }
  }
}
```

### 7.4 CLI 子命令

除了作为 MCP server 启动,二进制还提供以下子命令,便于配置阶段排错:

| 命令 | 用途 |
|---|---|
| `ask-experts-mcp`(无参数) | 作为 MCP stdio server 启动(默认行为) |
| `ask-experts-mcp list` | 加载配置 → 合并 → 打印每个 enabled expert 的最终 `name` / `provider` / `model` / 完整 description / token 估算 |
| `ask-experts-mcp check` | 加载配置 → 校验 schema → 对每个 enabled expert 发一次 1-token 探活请求,打印 ok / 401 / 网络等结果 |
| `ask-experts-mcp --config <path>` | 用指定配置文件启动(完全替换默认两层,见 §5.1) |

`list` 是调优工具描述时的核心反馈工具:改完 trigger_keywords,跑一次就能看到最终的 description 长什么样、有没有触发截断。

### 7.5 关键代码骨架(伪代码,不在 PRD 实现)

```typescript
// src/index.ts
async function main() {
  const config = await loadConfig();          // 读 + 校验 + 解析环境变量
  const experts = config.experts.filter(e => e.enabled !== false);

  const server = new Server({ name: "ask-experts", version: VERSION });

  // 动态注册工具列表
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: experts.map(buildTool)             // 按 4.2 + 6.2 拼装 description
  }));

  // 工具调用分发
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const expert = experts.find(e => `ask_${e.name}` === req.params.name);
    if (!expert) throw new Error(`Unknown tool: ${req.params.name}`);
    return await callExpert(expert, req.params.arguments);
  });

  await server.connect(new StdioServerTransport());
}
```

---

## 8. 测试与质量

### 8.1 单元测试

- 配置加载:环境变量替换、缺字段报错、schema 校验
- 工具描述生成:预设 + 用户覆盖的合并逻辑
- 错误映射:401 / 429 / 超时 / 网络错误的返回格式

### 8.2 集成测试

- 用 `nock` 或本地 mock server 模拟 OpenAI 端点
- 端到端跑一遍 list_tools → call_tool → 返回结果

### 8.3 路由质量测试(关键)

这是产品最核心的质量指标:**Claude 拿到工具描述后,会不会在该用的时候用、不该用的时候不用**。

#### 测试集

- **位置**:`tests/routing/cases.jsonl`(每行一条 case,便于增量 PR)
- **规模**:v0.3.0 之前累计 ≥50 条;每个预设 provider 至少 5 条正例 + 5 条负例(误用场景);至少 10 条"通用问题"负例(全部 expert 都不该调用)
- **格式**:
  ```jsonl
  {"id": "wx-001", "prompt": "微信小程序 wx.login 拿 unionid 流程", "expected": ["hunyuan"], "tags": ["wechat", "miniprogram"]}
  {"id": "generic-001", "prompt": "写个二分查找", "expected": [], "tags": ["algorithm"]}
  {"id": "multi-001", "prompt": "小程序前端调阿里云 OSS 直传签名", "expected": ["hunyuan", "qwen"], "tags": ["multi-domain"]}
  ```

#### Runner

`tests/routing/run.ts`:
1. 启动一个 mock MCP server,暴露当前配置生成的工具列表(只暴露 description,不真正发请求)
2. 对每条 case,用 Claude API(`claude-sonnet-4-6` 或最新 Sonnet)发起对话,system prompt 模拟 Claude Code 的工具调用环境
3. 记录 Claude 的 `tool_use` 决策(集合 `S_actual`)与 `expected` 集合 `S_expected`
4. 输出 per-expert 与宏平均指标

#### 指标定义(多标签)

每个 expert `e` 单独算:
- TP_e = `e ∈ S_actual ∩ S_expected` 的 case 数
- FP_e = `e ∈ S_actual \ S_expected`
- FN_e = `e ∈ S_expected \ S_actual`
- precision_e = TP_e / (TP_e + FP_e)
- recall_e = TP_e / (TP_e + FN_e)

整体指标 = 各 expert 的**宏平均**(避免某个高频 expert 拉高整体数字)。

#### 目标

- **每个 expert** recall ≥ 0.85, precision ≥ 0.90
- **宏平均** recall ≥ 0.85, precision ≥ 0.90
- **通用问题误触发率**(`S_expected = ∅` 的 case 中 `S_actual ≠ ∅` 的比例) ≤ 5%

#### CI

`v0.3.0` 起,每个 PR 跑一次 routing test,如果**任一指标**回退超过 2 个百分点,CI 阻断(允许人工 override + 在 PR 描述里写明原因)。

### 8.4 路由质量调优反馈循环

测试集发现误判的 case → 分析 Claude 的判断理由(开 verbose mode 看 reasoning) → 调整对应 expert 的 trigger_keywords / avoid_keywords → 重测。

这个反馈循环应该在 README 里写清楚,鼓励社区贡献修订过的 `presets/*.json`。

---

## 9. 发布与维护

### 9.1 版本规划

| 版本 | 内容 |
|---|---|
| v0.1.0 | MVP:`hunyuan` + `dashscope` + `custom` 三个 provider 跑通;`ask-experts-mcp list` 子命令;字段级 `expertise` 合并;基础错误处理(401/429/超时不重试,5xx/连接重试 1 次)。**仅验证 OpenAI 兼容的非 streaming + 纯 messages 子集**,tools/response_format 等参数不传 |
| v0.2.0 | 补齐另外 5 个预设 provider(`doubao` / `deepseek` / `zhipu` / `moonshot` / `openai`);`thinking` 字段处理;`check` 子命令;三层配置合并(全局/项目/--config) |
| v0.3.0 | `tests/routing/cases.jsonl` ≥50 条 + runner + 宏平均指标 + CI 阻断;首次发布到 npm |
| v1.0.0 | README 8 章节齐全;7 个预设 provider 路由质量达标(§8.3 目标);可对外推荐 |
| v1.x | 社区维护 presets,接受 PR 改进擅长领域元数据;已知不兼容 provider 的 workaround 收录到 README |

### 9.2 文档

README 必须包含的章节:

1. 30 秒上手(install + add + 配 1 个 key + 试一句话)
2. 为什么需要这个工具(场景对比图)
3. 配置参考
4. 预设 provider 列表
5. 自定义 provider 教程
6. 调优你的工具描述(讲清楚怎么改 trigger_keywords)
7. FAQ
8. 贡献指南(改 presets 怎么提 PR)

### 9.3 不做的事

- 不维护 Web Dashboard
- 不做使用统计 / 上报
- 不做账单聚合
- 不做付费层 / SaaS 托管

---

## 10. 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| Claude 不按预期调用工具 | 核心价值丧失 | 路由质量测试集 + 调优反馈循环 |
| 各厂商 API 兼容性差异 | 部分 provider 用不了 | OpenAI 兼容是底线;不兼容的写到 README "已知不兼容" |
| 工具描述太长导致 token 浪费 | 每次对话开销变大 | 限制 description ≤ 1000 字符 / 约 250 tokens(见 §6.2 截断策略) |
| 用户配了 5+ 个 expert,Claude 不知道选哪个 | 选错或不选 | 文档建议 ≤3 个 expert;trigger_keywords 应尽量互斥;**显式不做"运行时自动选 expert"的特性**(违反"零运行时路由"原则) |
| 模型名/baseURL 频繁变化 | 预设过期 | presets 用 JSON 文件,社区可 PR 更新 |
| MCP 协议变化 | SDK 升级 break | 跟随官方 SDK,主版本号同步 |

---

## 11. 决策记录(对比放弃方案)

| 方案 | 为什么不选 |
|---|---|
| 单一 `ask_expert` 工具 + 内置 LLM 路由 | 多一次 LLM 调用,延迟 + 成本翻倍;调用方 Claude 已经在 reasoning,让它选更合理 |
| 配置文件里写关键词 → 模型映射 | 关键词覆盖不全,长尾问题路由不到;Claude 看工具描述自选才是正解 |
| 在 MCP 里维护对话历史 | 复杂度暴涨,且 Claude Code 自己已经管理了主对话上下文 |
| 包装成 SaaS / 托管服务 | 持有用户 API Key 是负担,不商业化 |
| 用 Python 实现 | TS 在 MCP 生态更主流,npm 分发更顺 |

---

## 12. 成功指标

由于不商业化,指标偏体验向:

- **路由准确率**(测试集):recall ≥ 0.85, precision ≥ 0.90
- **首次配置成功时间**:用户从 `npm install` 到第一次成功调用 ≤ 5 分钟
- **README 完整度**:常见问题 0 issue / 1 issue 即可解决
- **社区贡献**:6 个月内有 ≥3 个外部 PR(presets 修订或新 provider)

完成 v1.0.0 = 上述四项达标。
