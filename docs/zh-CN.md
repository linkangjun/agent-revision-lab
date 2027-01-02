# Agent Revision Lab 中文指南

[完整中文 README](../README.zh-CN.md) · [English README](../README.md)

英文常见问题见 [faq.md](faq.md)。写工具接入步骤见 [recipes.md](recipes.md)。写工具事故图鉴见 [failure-gallery.md](failure-gallery.md)。不安装本仓库也能读的最小模式见 [minimal-pattern.md](minimal-pattern.md)。

[Agent Revision Lab](https://github.com/linkangjun/agent-revision-lab) 是一个 MIT 开源实验台，当前版本为 **0.1.0-alpha.6**。它用合成 API 文档演示一个实际问题：Agent 已经发出经批准的写请求，用户这时修改需求，或者 Worker 崩溃了，系统如何处理旧批准和丢失的回执？

默认使用脚本模型，结果可复现，无需模型 API Key。OpenAI 适配器只完成了模拟 HTTP 协议测试，尚未验证真实模型调用。

## 最小模式

[minimal-pattern.md](minimal-pattern.md) 用一份不导入 `src/`、也不依赖 npm 包的 TypeScript 写出两条规则：批准绑定一个目标版本和参数哈希，目标改了就作废旧批准；派发前先把操作记为 `IN_FLIGHT`，回执缺失时按原操作键查询，查不到或无法查询就标成 `UNKNOWN` 并等待人工对账。在仓库运行 `npx tsx examples/minimal-pattern.ts`。账本和目的端都在内存里。真实宿主必须在派发前持久化 `IN_FLIGHT`。这不是任意外部写入恰好执行一次的保证。完整辅助函数是 `approveOperation` 和 `decideWrite`，持久路径是 Postgres Worker。更多说明见 [recipes.md](recipes.md) 和 [failure-gallery.md](failure-gallery.md)。

## 故障图鉴

[failure-gallery.md](failure-gallery.md) 用六种通用模式说明：Agent 调用写工具时，超时重试、模型重规划、步骤中途崩溃、过期读取后的冲突 upsert、对端已成功但回执丢失、多步写入只完成一半，分别会怎样把同一笔副作用做两次。每条先写没有防护时的短时间线，再指出本仓库里已经存在的机制（`approveOperation`、`decideWrite`、先把操作记为 `IN_FLIGHT`、按原操作 ID 查询或等待人工对账），并给出一条可离线运行的命令。这些是模式说明，不是某家公司的事故报道，也不引用统计数字。示例账本在内存中，不能在进程退出后恢复；持久路径仍是本仓库的 Postgres Worker。未知写入会查询或等待对账，不会自动重发，也不表示任意外部写入恰好执行一次。

## 何时选用

进程崩溃后要把图或工作流接着跑，用检查点或持久执行引擎。本仓库回答的是下一问：恢复之后的写入是否仍属于当前目标版本和这一次批准；回执丢失时按原操作查询，查不到就等待人工，不自动重发。只读调用、目标中途不变、或对端已用同一幂等键消重时，不需要这套账本。当前是可信单用户的本地实验台，持久执行只用 Postgres 上的 DBOS，不取代 LangGraph、Temporal 或 DBOS，也不保证任意外部写入恰好执行一次。完整对照见 [comparison.md](comparison.md)。

## 本地运行

先克隆仓库，进入仓库目录后启动带数据库的工作台，不需要模型 API Key：

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
docker compose up --build
```

浏览器打开 [http://127.0.0.1:4317](http://127.0.0.1:4317)。Compose 使用命名卷保存数据库，Web 端口只发布到主机回环地址，数据库端口不发布到主机。数据库在 Compose 网络内使用 trust 认证，仅用于可信本地演示。Compose 构建、启动及 API/Worker 冒烟检查已在 [GitHub Actions](https://github.com/linkangjun/agent-revision-lab/actions/runs/42522479080) 通过，未据此宣称生产可用或跨机器自动故障恢复。

没有 Docker 时，准备 Node.js 22.12 或更高版本：

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
npm ci && npm run demo
```

未设置 `DATABASE_URL` 时，`npm run demo` 启动临时 Postgres，停止演示会删除本次数据。若已设置该变量，从 alpha.6 开始会在连接前要求选择：用 `npm run demo -- --ephemeral` 忽略它，或用 `npm run demo -- --use-database-url` 连接 Lab 专用库并保留数据。alpha.5 及更早版本会自动使用该变量，试用前请先取消设置。

不想安装时，打开[在线录制页面](https://linkangjun.github.io/agent-revision-lab/try/)（仓库里的同一页是 [`docs/try`](try/index.html)）：按钮逐步播放一次真实的目标修改，不连接服务器。更完整的说明见 [中文 README](../README.zh-CN.md)。

## 跑一遍故障场景

1. 选择 **Scripted (no API key)**，创建一个比较 stable API 版本、排除 beta 的任务。Agent 读取合成证据，再生成一项待批准的报告写入。
2. 在审批前点击 **Revise goal**，加入检查分页的要求。时间线会显示目标版本增加、旧提案作废；新版本的报告包含分页证据，需要重新批准。
3. 选择 **Lost receipt** 创建任务并批准写入。演示发布端保存报告后断开响应，Worker 通过查询原操作找回回执，不再次提交。
4. 选择 **No lookup** 重复实验。回执缺失且没有查询契约时，任务进入待对账状态。确认外部结果后，用 **Reconcile outcome** 记录结论和依据；该操作不会再次写入或撤销原操作。

**Export trace** 可以下载诊断记录。导出保留事件、操作 ID 和参数哈希，省略目标、模型上下文、工具正文和人工备注。

## 工程行为

- **循环与终止**：模型请求工具后，结果按调用 ID 回传。输出截断、轮数耗尽或任务到期会停止推进；只返回一段文本不算报告发布成功。
- **权限与恢复**：校验参数和工具权限，批准绑定一次操作的目标版本与参数哈希。写入意图先落盘。回执未知时先查询，不能确认就等待人工；改变需求无法撤回已经发出的请求。
- **上下文**：每次重新放入当前目标，成组保留工具调用与结果，裁剪较旧的只读步骤。保留最近一步和写入记录；必要内容超预算就停止。界面显示本地 token 估算；如果 OpenAI 为当前显示的请求返回了两个有效计数，还会单独显示提示词和补全 token 数。
- **调度**：DBOS 与 Postgres 保存工作流状态。同一队列可由多个 Worker 处理，最多八条并行工作流；等待审批或对账会结束当前短执行并释放名额。用户命令与新执行在同一数据库事务提交，独立到期任务在无新命令时也会检查业务期限。不同执行器之间没有自动故障探测，尚未做万级容量验证。

运行 `npm run verify` 检查类型、单元测试和构建；运行 `npm run test:integration` 验证真实 Postgres 行为及 Worker 进程被杀死后的恢复。进程恢复测试在报告已写入、运行账本尚未确认时杀掉 Worker，再以相同执行器 ID 启动替代进程，检查旧回执不会推进新目标，也不会触发重复写入。

这是一套面向本机可信单用户的实验环境。技术细节见[架构说明](architecture.md)和 [DBOS 恢复说明](dbos-notes.md)。

## 已结束任务的回执恢复

若外部写入已发出、执行随后报错，即使任务已取消，仍可点击 **Recover pending receipt** 显式查询原操作回执。任务保持结束，不会重新调用模型或发送写请求；查不到结果则进入人工对账。没有进行中写入的已结束任务仍不能重试。

## 从 alpha.5 升级

备份要保留的 Lab 专用数据库，停止全部旧 Worker 和 API。让新版 API 连接原库，确认 `/api/health` 返回 `0.1.0-alpha.6`，再用原执行器 ID 启动 Worker。使用 Compose 时保留项目名和数据库卷。演示启动器使用原专用库时需显式运行 `npm run demo -- --use-database-url`；临时库无法恢复原任务。

DBOS 应用版本仍为 alpha.2，数据库结构和工作流步骤顺序不变。批准到期时间无法解析时，尚未发出的写入需要重新批准；已发出的写入仍按原操作 ID 对账，不重发。详见[停启验证与限制](validation.md#010-alpha6--2026-12-21-asiashanghai)。

## 从 alpha.4 升级

alpha.5 的软件包、健康接口和导出版本均为 alpha.5，DBOS 应用版本仍为 alpha.2。持久工作流步骤和数据库结构没有变化。新增的框架示例和 `npm run bench:faults` 在内存中运行，不启动 DBOS 或 Postgres。录制页面不再显示 **Export trace**；本地工作台的脱敏导出保持不变。

备份需要保留的数据并停止旧 API 和 Worker。保留数据库和原有稳定执行器 ID，先启动新 API，健康检查通过后再启动新 Worker。使用 Compose 时保留项目名称和数据库卷，不要运行 `docker compose down -v`。默认的 `npm run demo` 使用临时库，停止时会删除。数据库恢复不能撤回已经发出的外部写入，未知结果仍须用原操作 ID 对账。未验证混合版本、降级、滚动升级或跨主机接管。本次发布没有重复 alpha.3 到 alpha.4 的停机再启动演练。详见 [DBOS 恢复与升级说明](dbos-notes.md#upgrading-from-alpha4)。

## 从 alpha.3 升级

alpha.4 的软件包、健康接口和导出版本均为 alpha.4，DBOS 应用版本仍为 alpha.2。现有数据库无需迁移；旧上下文没有供应商计数时，工作台仍只显示估算。脱敏导出新增事件标题，仍不包含供应商返回的 token 计数、提示词或报告正文。

备份需要保留的数据并停止旧 API 和 Worker。保留数据库和原有稳定执行器 ID，先启动新 API，健康检查通过后再启动新 Worker。使用 Compose 时保留项目名称和数据库卷，不要运行 `docker compose down -v`。默认的 `npm run demo` 使用临时库，停止时会删除。数据库恢复不能撤回已经发出的外部写入，未知结果仍须用原操作 ID 对账。未验证混合版本、降级、滚动升级或跨主机接管。详见 [DBOS 恢复与升级说明](dbos-notes.md#upgrading-from-alpha3)。

## 从 alpha.2 升级

alpha.3 沿用 alpha.2 的持久执行合同和 DBOS 应用版本，保留现有数据库与稳定执行器 ID。先停止旧 API/Worker，再一起替换，不并行运行同 ID 的 Worker。软件包、健康接口和导出版本为 alpha.3；这不代表已验证滚动升级或跨主机接管。

## 从 alpha.1 升级

alpha.1 到 alpha.2 的执行检查点合同有变化。请先用 alpha.1 完成现有任务，再一起升级 API 与 Worker；不要混用版本，也不提供旧检查点的自动迁移。合成演示推荐使用新的专用数据库，保留需要的旧记录。详见 [DBOS 恢复与升级说明](dbos-notes.md)。

## 接入框架形状的写工具

仓库里的示例把同一套内存中的批准检查放在几种框架形状的调用前面。点名某个框架时，文件只模仿该 API 的形状，并不导入真正的 SDK，也不启动检查点、托管 MCP 服务器或模型供应商。这些辅助函数不启动 DBOS，进程退出后也不保留状态。崩溃后的持久路径仍然是本仓库里的 Postgres Worker。

`examples/langchain-tool.ts` 模仿 LangChain.js 的 `tool(fn, { name, description, schema })` 和 `ToolMessage` 回复。它不导入 `langchain` 或 `@langchain/core`，只是形状兼容，不是官方 LangChain 集成。写入在当前目标版本下执行；目标改到下一版本后，过期调用被策略拒绝或拦住；查询代替重发；当前版本上的新批准只派发一次，重试不会再次写入。在仓库运行 `npx tsx examples/langchain-tool.ts`。

`examples/mastra-tool.ts` 模仿 Mastra 的 `createTool({ id, description, inputSchema, execute })`。它不导入 `@mastra/core`，只是形状兼容，不是官方 Mastra 集成。第一次批准后的调用只派发一次；用同一幂等键重试或重复调用时查询原回执，不再次派发；结果未知或无法查询时停下来等待人工核对。在仓库运行 `npx tsx examples/mastra-tool.ts`。`npm run examples:smoke` 会离线运行 `examples/*.ts` 里的每一个文件，不带 API key，也不访问网络。

其余框架形状示例和各自演示的内容见 [examples/README.md](../examples/README.md) 与 [中文 README](../README.zh-CN.md)。

## 接入自定义只读工具

参见[自定义工具指南](custom-tool.md)和[可运行示例](../examples/custom-read-tool.ts)。在仓库运行 `npx tsx examples/custom-read-tool.ts`，可验证严格参数校验与暂时读取错误重试，并查看总超时配置；示例复用合成证据，不连接网络、数据库或模型，也不会自动注册到工作台。写工具仍须先保存意图，通过原操作 ID 查询回执或人工对账；结果未知的写请求不能重发。

## 写工具配方

邮件通知、支付退款、创建工单、数据库 upsert 的失败模式、稳定操作键和对账读取见 [recipes.md](recipes.md)。邮件、退款和工单配方的离线可运行示例是 [`examples/recipe-email.ts`](../examples/recipe-email.ts)、[`examples/recipe-refund.ts`](../examples/recipe-refund.ts) 和 [`examples/recipe-ticket.ts`](../examples/recipe-ticket.ts)：模拟目的端提交后调用方超时，恢复时按原操作 ID 查询，不再次发送或创建。在仓库运行 `npx tsx examples/recipe-email.ts`、`npx tsx examples/recipe-refund.ts` 或 `npx tsx examples/recipe-ticket.ts`。这些辅助函数仍在内存中，不启动 DBOS，也不访问真实供应商。
