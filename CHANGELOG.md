# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格,版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- `check` 子命令:逐个 enabled expert 发一个 ping 请求,报告 OK / FAIL + 延迟,退出码 0 / 1 可在 CI 里当 gate
- `scripts/probe-compat.ts`:一次性 OpenAI 兼容性探针(11 项),输出可直接喂给 `docs/openai-compat.md`
- `docs/openai-compat.md`:hunyuan / dashscope / doubao 三家预设的兼容性偏差清单(2026-05-02 实测)

## [0.1.0] - 2026-05-02

首个版本(MVP)。

### Added
- MCP stdio server,按配置文件生成 `ask_<name>` 工具集,描述里含"何时调用 / 何时不调用 / 提问技巧"三段
- 三家预设 provider:`hunyuan`(腾讯混元)/ `dashscope`(阿里 Qwen)/ `doubao`(字节)+ `custom` 兜底任意 OpenAI 兼容端点
- 三层配置查找:全局 `~/.config/ask-experts/config.json`、项目级 `.ask-experts.json`、`--config <path>` 完全替换
- 字段级 `expertise` 深合并(`summary` / `trigger_keywords` / `avoid_keywords` / `system_prompt` 各自支持替换或 `_append`,加 `override: true` 整体替换)
- API Key 占位符 `${ENV_VAR}`;环境变量缺失的 expert **自动 disable + warn**,不阻断启动
- 错误分类:401/403 不重试、429 不重试、超时不重试、5xx / 连接错误重试 1 次(1s 退避)、空响应直接返回错误
- `thinking` 模式三选一(`drop` / `prepend` / `separate`),处理 reasoning 模型的 `reasoning_content` 字段
- `list` 子命令:打印每个工具最终 description,长度截断会出 warning
- 日志写 stderr + `~/.cache/ask-experts/log/server.log`(滚动 5MB × 3),API Key 自动脱敏
- 测试:46 单测(config / merge / tool-builder / prompt)+ 15 nock 集成测试

### Notes
- 代码里只用 `system + user` + `max_tokens` + `temperature` 这个最小协议子集,绕开了三家预设的多数兼容性坑(详见 `docs/openai-compat.md`)
- 故意**不**内置 `deepseek` / `zhipu` / `moonshot` / `openai` 预设——这些不带独立中文生态,走 `custom` 即可

