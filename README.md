# ask-experts-mcp

> 让 Claude Code(以及任意支持 MCP 的客户端)在遇到自己不擅长的领域知识时,**主动咨询训练数据更对口的专家模型**。

适合的场景:你在写微信小程序,想问 `wx.login` 的最佳实践——Claude 训练数据里这块比较薄,但腾讯混元很熟。或者写阿里云 OSS 直传签名,通义千问对这套接口比 Claude 准。

`ask-experts-mcp` 给 Claude 暴露一组按"擅长领域"命名的工具(`ask_hunyuan`、`ask_qwen` 等),Claude 看工具描述就知道**什么时候该问、问哪个**——不需要你切 chat 窗口、复制粘贴。

---

## 30 秒上手

```bash
# 1. 安装
npm install -g ask-experts-mcp

# 2. 写配置(以混元为例)
mkdir -p ~/.config/ask-experts && cat > ~/.config/ask-experts/config.json <<'EOF'
{
  "experts": [
    {
      "name": "hunyuan",
      "provider": "hunyuan",
      "apiKey": "${HUNYUAN_API_KEY}",
      "model": "hunyuan-turbos-latest"
    }
  ]
}
EOF

# 3. 设置环境变量
export HUNYUAN_API_KEY=sk-xxx

# 4. 注册到 Claude Code
claude mcp add ask-experts -e HUNYUAN_API_KEY=$HUNYUAN_API_KEY -- npx -y ask-experts-mcp

# 5. 试一下
# 在 Claude Code 里说:"帮我实现微信小程序登录,要拿到 unionid"
# Claude 会自己调用 ask_hunyuan
```

---

## 为什么需要这个工具

Claude 在很多**中文互联网生态特有的领域**上,训练数据覆盖不如国产模型:

| 领域 | 谁更熟 |
|---|---|
| 微信生态(小程序、公众号、企业微信、视频号) | 混元 |
| 阿里云 / 钉钉 / 通义系产品 / 1688 / 淘宝 | Qwen |
| 抖音 / 飞书 / 火山引擎 / 字节系开放平台 | 豆包 |
| 国内合规 / 备案 / 信通院规范 | 国产模型普遍优于 Claude |

现有 workaround:开多个 chat 窗口手动切。低效。

`ask-experts-mcp` 解决两件事:

1. **路由**——通过工具描述告诉 Claude "这种问题该找谁"
2. **接入**——任意 OpenAI 兼容端点,baseURL + model 配置化

不做的事(显式声明):

- ❌ 不做内置 LLM 路由(那会增加一次模型调用,延迟和成本翻倍)
- ❌ 不做多模型对比 / 投票仲裁
- ❌ 不做对话历史管理(每次 `ask_*` 是无状态单轮)
- ❌ 不做流式输出
- ❌ 不持有用户的 API Key,不做 SaaS 托管

---

## 安装

要求 Node.js ≥ 18。

```bash
npm install -g ask-experts-mcp
# 或者直接用 npx
npx -y ask-experts-mcp --version
```

---

## 配置

### 配置文件查找

按下面的顺序查找,**全部存在时按规则合并**(不是后者完全覆盖前者):

1. `~/.config/ask-experts/config.json`(全局)
2. `${PROJECT}/.ask-experts.json`(项目级)
3. 启动参数 `--config <path>`(指定时**完全替换**前两层,适合 CI / 临时测试)

合并规则:

- `defaults`:深合并,项目级字段覆盖全局同名字段
- `experts`:按 `name` list-merge——同名的项目级 expert 字段级覆盖全局,新名字追加,在项目级显式 `{ "name": "x", "enabled": false }` 可屏蔽全局某个 expert

随时用 `ask-experts-mcp list` 查看合并后的最终配置(见下方 [CLI](#cli))。

### 配置示例

```json
{
  "$schema": "https://raw.githubusercontent.com/<repo>/main/schema.json",
  "experts": [
    {
      "name": "hunyuan",
      "provider": "hunyuan",
      "apiKey": "${HUNYUAN_API_KEY}",
      "model": "hunyuan-turbos-latest"
    },
    {
      "name": "qwen",
      "provider": "dashscope",
      "apiKey": "${DASHSCOPE_API_KEY}",
      "model": "qwen-plus-latest",
      "max_tokens": 4096,
      "expertise": {
        "trigger_keywords_append": ["阿里云函数计算 FC 3.0 触发器配置"]
      }
    },
    {
      "name": "internal",
      "provider": "custom",
      "baseURL": "https://internal-llm.company.com/v1",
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

### 字段参考

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | 工具名后缀,生成的工具是 `ask_{name}`。要求小写、字母数字下划线;**全局唯一** |
| `provider` | ✅ | `hunyuan` / `dashscope` / `doubao` / `deepseek` / `zhipu` / `moonshot` / `openai` / `custom` |
| `apiKey` | ✅ | API Key。**强烈建议**只写 `${ENV_VAR}` 占位符 |
| `model` | ✅ | 模型名 |
| `baseURL` | ⚠️ | `provider=custom` 时必填;预设 provider 自动填充 |
| `enabled` | ❌ | 默认 true;`false` 可临时禁用 |
| `expertise` | ❌ | 自定义擅长领域元数据;详见 [调优工具描述](#调优工具描述) |
| `timeout_ms` / `max_tokens` / `temperature` | ❌ | per-expert 覆盖 `defaults` 同名字段。reasoning 模型常需更大 `max_tokens` |
| `thinking` | ❌ | 思考类模型的 `reasoning_content` 处理:`drop`(默认)/ `prepend`(以 `<thinking>` 块附在前)/ `separate` |

### 安全提示

- **强烈建议**只用 `${ENV_VAR}` 占位符引用 API Key,**不要把明文 Key 写进配置文件**——配置文件常被 git 追踪、被备份工具同步,明文 Key 是常见泄露源
- MCP 启动时会对所有明文 Key 字段打 warning
- 环境变量未设置时,该 expert **自动 disable + warning**(不阻断启动)

---

## 预设 provider

| provider | baseURL | 推荐 model | 默认领域 |
|---|---|---|---|
| `hunyuan` | https://api.hunyuan.cloud.tencent.com/v1 | `hunyuan-turbos-latest` | 微信生态、腾讯云、QQ |
| `dashscope` | https://dashscope.aliyuncs.com/compatible-mode/v1 | `qwen-plus-latest` | 阿里云、钉钉、淘宝/天猫/1688 |
| `doubao` | https://ark.cn-beijing.volces.com/api/v3 | `doubao-seed-1-6-250615` | 字节系、抖音、飞书、火山引擎 |
| `deepseek` | https://api.deepseek.com/v1 | `deepseek-chat` | 通用代码、数学推理 |
| `zhipu` | https://open.bigmodel.cn/api/paas/v4 | `glm-4.6` | 通用中文、政企领域 |
| `moonshot` | https://api.moonshot.cn/v1 | `kimi-latest` | 长文本、文档分析 |
| `openai` | https://api.openai.com/v1 | `gpt-5` | 通用海外、英文场景 |

> 所有 7 个预设均已可用。`custom` 同时永远可用,自填 baseURL + expertise 即可。

具体 model 名和价格请在配置时核实(各厂商命名常调整)。如果发现某个预设的 model 名过期,改 `presets/<provider>.json` 然后提个 PR。

---

## CLI

```
ask-experts-mcp                     启动 MCP stdio server(默认)
ask-experts-mcp list                打印每个工具最终生效的 description(调优用)
ask-experts-mcp --config <path>     用指定配置文件,完全替换默认两层
ask-experts-mcp --help              帮助
ask-experts-mcp --version           版本号
```

`list` 是调优工具描述时的核心反馈工具:改完 `trigger_keywords`,跑一次就能看到最终 description 长什么样、有没有触发截断。

---

## 注册到 Claude Code / Cursor

### Claude Code

```bash
claude mcp add ask-experts \
  -e HUNYUAN_API_KEY=sk-xxx \
  -e DASHSCOPE_API_KEY=sk-xxx \
  -- npx -y ask-experts-mcp
```

### 手写 `.mcp.json`(项目根目录)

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

Cursor / Cline 等其他 MCP 客户端类似——只要支持 stdio MCP server 都能接入。

---

## 调优工具描述

整个产品的成败取决于一件事:**Claude 看到工具描述能不能正确判断该不该调用、该调用哪个**。

每个 `ask_*` 工具的 description 由三部分组成:

1. **WHEN(`trigger_keywords`)**——精确列出领域关键词
2. **WHEN NOT(`avoid_keywords`)**——防止过度调用
3. **HOW**——固定的提问技巧提示

### 字段级合并语义

`expertise` 与预设的合并是**字段级深合并**,不是整体覆盖。这样你只想加一个关键词,不需要把整段预设抄一遍。

| 用户写法 | 效果 |
|---|---|
| 不写 `expertise` | 完全使用预设 |
| `expertise.summary: "..."` | summary 替换;其他字段保留预设 |
| `expertise.summary_append: "..."` | summary 是"预设 + 换行 + 用户值" |
| `expertise.trigger_keywords: [...]` | 列表整体替换 |
| `expertise.trigger_keywords_append: [...]` | 追加到预设列表末尾 |
| `expertise.avoid_keywords` / `..._append` | 同上 |
| `expertise.system_prompt: "..."` | 完全替换 system prompt(此时 `response_language` 不再注入) |
| `expertise.system_prompt_append: "..."` | 在默认 system prompt 末尾追加(常用于加业务约束) |
| `expertise.override: true` | 整体替换,未列出字段视为空。`custom` provider 必须这么写 |

### 调优反馈循环

1. 改 `~/.config/ask-experts/config.json` 里的 `trigger_keywords`
2. 跑 `ask-experts-mcp list`——立刻看到最终 description
3. 在 Claude Code 里测几条该领域的问题,看 Claude 是否触发该 expert
4. 不触发就加更具体的关键词;过度触发就加 `avoid_keywords` 或缩小 `trigger`

### 长度上限

每个 description 上限 **1000 字符**(约 250 tokens)。超长时按以下优先级**保留 → 截断**:

1. 首行 summary —— 始终保留
2. `✅ 何时调用` —— 始终保留;实在装不下时按数量截断,末尾补 `(...省略 K 条)`
3. `❌ 何时不调用` —— 装不下时整段去掉
4. `📝 提问技巧` —— 最先去掉

启动时如果触发截断,stderr 会打 warning,但不阻断启动。

---

## 错误处理

| 错误类型 | 行为 |
|---|---|
| 401 / 403 API Key 无效 | 不重试,返回明确错误,提示检查配置 |
| 429 限流 / 配额耗尽 | 不重试,建议切换其他 expert |
| 超时(>`timeout_ms`) | 不重试(避免 turn 阻塞翻倍) |
| 5xx 服务端错误 | 重试 1 次(1s 退避) |
| 连接错误 / DNS 失败 | 重试 1 次(1s 退避) |
| 模型返回空响应 | 返回错误,不返回空字符串 |

错误以 MCP `isError: true` 形式返回,Claude 自行决定是否重试或换 expert。

---

## 日志

- 写到 stderr(MCP stdio 标准做法,Claude Code 会捕获)
- 同时写到 `~/.cache/ask-experts/log/server.log`(滚动,5MB × 3)
- 启动时打印一次配置加载摘要(API Key 脱敏)
- 每次工具调用打印 `[timestamp] ask_<name> latency=<ms> tokens_in=<n> tokens_out=<n> status=<ok|err:<code>>`
- `defaults.log_level: "debug"` 可看请求/响应体(API Key 脱敏)

---

## FAQ

**Q: 为什么不做内置 LLM 自动选 expert?**

A: 调用方 Claude 已经在做 reasoning,让它顺便选 expert 是零额外成本。内置路由会:增加一次 LLM 调用(延迟+费用),且和 Claude 的判断打架。工具描述写好,Claude 选得不会比一个小模型差。

**Q: 配了 5+ 个 expert,Claude 选不准怎么办?**

A: 文档建议 ≤3 个 expert,且 `trigger_keywords` 应尽量互斥。需要更多 expert 时可以分项目使用 `.ask-experts.json` 来局部启用。

**Q: 支持 streaming 吗?**

A: 不支持。MCP 协议返回完整结果即可,Claude 主对话本身的流式由 Claude Code 负责。

**Q: 支持思考类模型(deepseek-reasoner / qwen-thinking / doubao-seed)吗?**

A: 支持。在 expert 配置里加 `"thinking": "drop"`(默认丢弃)/ `"prepend"`(`<thinking>` 块附在答案前)/ `"separate"`(用分隔符切两段)。reasoning 模型一般要把 `max_tokens` 调大到 4K-8K。

**Q: 我自己的内部 LLM 服务可以接吗?**

A: 可以,只要兼容 OpenAI Chat Completions 非 streaming + 纯 messages 接口。配 `provider: "custom"` + `baseURL` + 完整 `expertise.override: true` 即可。

**Q: 可以让 ask_* 工具返回英文吗?**

A: 工具调用时传 `response_language: "en"` 即可。该参数会注入到 system prompt;若 expert 配置了完整自定义 `system_prompt`,则由用户自行控制语言。

---

## 贡献

欢迎贡献新 provider 或修订现有预设的擅长领域元数据。

- 改预设:编辑 `presets/<provider>.json`,跑 `npm run build` 重新生成
- 加 provider:新建 `presets/<name>.json` + 在 `src/config/schema.ts` 的 PROVIDERS 列表加项
- 跑测试:`npm test`

PR 请在描述里说明:为什么这条 trigger/avoid 关键词是必要的(最好附上一个真实的"Claude 选错了"的例子)。

---

## 路线图

| 版本 | 内容 |
|---|---|
| **v0.1.0**(当前) | MVP:7 个预设 + `custom` 全部可用;`list` 子命令;字段级 expertise 合并;基础错误处理;`thinking` 模式处理;46 个单元测试 |
| v0.2.0 | `check` 探活子命令;OpenAI 兼容性已知偏差清单;CHANGELOG |
| v0.3.0 | `tests/routing/cases.jsonl` ≥50 条 + runner + 宏平均 P/R + CI |
| v1.0.0 | 各预设路由质量达标,可对外推荐 |

---

## License

MIT
