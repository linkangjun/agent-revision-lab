<div align="center">

# Agent Revision Lab

**一次批准只对一个目标版本有效。回执丢失时先查询，不自动重发写入。**

LangGraph 检查点、Temporal 和 DBOS 都能把工作流接着跑下去。这个 TypeScript 执行框架要回答的是：恢复之后的那一次写入，是否仍然落在用户现在批准的目标上，并在本地工作台里把结论展示出来。

[![CI](https://github.com/linkangjun/agent-revision-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/linkangjun/agent-revision-lab/actions/workflows/ci.yml)
[![许可证：MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/linkangjun/agent-revision-lab?include_prereleases&label=release)](https://github.com/linkangjun/agent-revision-lab/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.12-339933)](package.json)
[![npm](https://img.shields.io/badge/npm-not%20published-lightgrey)](#常见问题)

**[打开免安装回放 →](https://linkangjun.github.io/agent-revision-lab/try/)** 改一次目标，看看旧的写入提案如何失效；也可以打开崩溃回放，看丢失的回执如何被查询而不是重发。

**[故障图鉴 →](docs/failure-gallery.md)** 六种常见的写工具事故：超时后重复退款、目标改了仍按旧计划发信、崩溃后重复建单、冲突 upsert、回执丢失、多步写入只完成一半。每条都有时间线、本仓库里的对应机制，以及一条离线命令。

**[最小模式 →](docs/minimal-pattern.md)** 用大约 90 行、不导入本仓库源码的 TypeScript 写出两条规则。运行 `npx tsx examples/minimal-pattern.ts`。

[快速开始](#快速开始) · [Codespaces](#codespaces) · [故障走查](#故障走查) · [故障图鉴](docs/failure-gallery.md) · [基准](#基准) · [对照](#对照) · [配方](docs/recipes.md) · [常见问题](#常见问题) · [英文问答](docs/faq.md) · [路线图](docs/roadmap.md) · [English](README.md)

</div>

![工作台录屏：脚本模型跑到待审批，修改目标后旧提案作废，新版本重新批准并完成](docs/workbench.gif)

修改目标之后的静止画面（旧提案为 Abandoned）：[docs/workbench.png](docs/workbench.png)。

**实验性 Alpha。** 面向可信的单用户本地环境。默认模型是脚本模型。API 文档和报告服务都是合成数据。这不是生产多租户服务，也不是任意工具沙箱，更不保证任意外部写入恰好执行一次。

## 快速开始

不需要模型 API Key。工作台会标明当前用的是脚本模型。

从 alpha.6 开始，如果终端已设置 `DATABASE_URL`，`npm run demo` 会在连接前停止。想忽略它、使用临时库，运行 `npm run demo -- --ephemeral`。只有当它指向 Lab 专用数据库时，才使用 `npm run demo -- --use-database-url`；演示会建表，停止后保留数据。**使用 alpha.5 或更早版本时，请先取消设置 `DATABASE_URL`**，这些版本会自动使用它，并忽略上述参数。

### Codespaces

此入口为实验配置。本版尚未在托管环境验证启动流程和端口可见性。

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/linkangjun/agent-revision-lab?quickstart=1)

在 GitHub Codespaces 中打开本仓库。开发容器使用 Node 22，创建后执行 `npm ci`。然后运行：

```sh
npm run demo
```

在 **Ports（端口）** 面板确认 **4317（Workbench）** 的 **Port Visibility（端口可见性）** 为 **Private（私有）**，再用浏览器打开。工作台没有自己的登录功能，请保持端口私有。演示监听 localhost，并启动自己的临时 Postgres。停止演示会删除这次临时库。

### 本机使用 Docker

先克隆仓库，进入仓库目录后启动 Compose：

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
docker compose up --build
```

打开 **http://127.0.0.1:4317**。Compose 把工作台绑在本机回环地址，不把 Postgres 发布到宿主机。数据库只在 Compose 网络内使用 trust 认证，请留在本机。

第一次会构建镜像，之后会复用。用 `docker compose down` 停止并保留数据库命名卷。

### 本机使用 Node.js

不需要 Docker。安装 Node.js 22.12 或更新版本后运行：

```sh
git clone https://github.com/linkangjun/agent-revision-lab.git
cd agent-revision-lab
npm ci && npm run demo
```

默认情况下，`npm run demo` 会启动专用的临时 Postgres、API，以及单独的 DBOS Worker。停止演示会删掉这次临时库。任一子进程退出时，启动器也会关掉整套演示并删除临时库。若要练习 Worker 恢复，需要单独留住 Postgres，并在确认原 Worker 已停止后用同一个执行器 ID 启动替代进程。见 [DBOS 恢复说明](docs/dbos-notes.md#recovering-a-stopped-worker)。

在工作台里可以做三个实验：

1. **Clean run（正常运行）。** 批准报告提案，查看确认回执。
2. **Lost receipt（回执丢失）。** 演示服务写完报告后断开响应。Worker 查询同一笔操作，不再 POST。
3. **No lookup（无法查询）。** 同样的不确定写入没有查询接口。任务等待。你查看合成报告后，手工记录对账结论。

在批准前点击 **Revise goal**。旧提案变为 Abandoned，新报告需要一次新的批准。

### 不安装也能看

[`docs/try`](docs/try/index.html) 里有两段录制。默认回放修改等待中的目标，旧提案作废，再批准新提案。第二段也可通过 [`?scenario=missing-receipt`](https://linkangjun.github.io/agent-revision-lab/try/?scenario=missing-receipt) 打开：批准后的写入在 Worker 停止后保持 `IN_FLIGHT`，恢复时查询回执，最终只有一次写入。Restart replay 会把当前场景从头重播。这些页面是带合成数据的离线录制：不启动 Postgres 或 DBOS，不调用模型，也不写入报告。真实的 `SIGKILL` 恢复回归在 [`tests/integration/durable.test.ts`](tests/integration/durable.test.ts)。直接打开 [https://linkangjun.github.io/agent-revision-lab/try/](https://linkangjun.github.io/agent-revision-lab/try/)。更新两段录制时，先执行 `npx tsx scripts/capture-replay.mjs`，再运行 `npm run build:replay`。脚本自行启动临时 Postgres、本机回环 API 和 Worker，忽略 `ARL_E2E_URL`，无需提前启动演示。

策略演练页 [https://linkangjun.github.io/agent-revision-lab/try/?scenario=playground](https://linkangjun.github.io/agent-revision-lab/try/?scenario=playground) 在浏览器里运行 `src/policy.ts` 的 `approveOperation` 和 `decideWrite`。

## 工作原理

一次批准绑定一个目标版本，以及该写入参数的规范化哈希。`approveOperation` 只检查当前 `PROPOSED` 操作是否仍可批准；用户批准后，宿主程序记录 `APPROVED`、`approvedUntil` 和 `argsHash`。崩溃或响应丢失后，写入若停在 `IN_FLIGHT`，有查询接口就先查询该操作，没有则等待对账，回执缺失时也不会重发。

```mermaid
stateDiagram-v2
    [*] --> PROPOSED
    PROPOSED --> APPROVED: approveOperation 通过；宿主记录 APPROVED、approvedUntil 和 argsHash
    PROPOSED --> ABANDONED: 修改目标
    APPROVED --> ABANDONED: 修改目标
    ABANDONED --> ABANDONED: decideWrite reject abandoned
    APPROVED --> APPROVED: decideWrite reject expired、args_mismatch 或 terminal
    APPROVED --> IN_FLIGHT: decideWrite dispatch；宿主在调用工具前标记 IN_FLIGHT
    IN_FLIGHT --> CONFIRMED: lookupAvailable true；lookup 找到回执
    IN_FLIGHT --> UNKNOWN: lookupAvailable true；lookup 未找到
    IN_FLIGHT --> IN_FLIGHT: lookupAvailable false；wait_for_reconciliation no_lookup
    UNKNOWN --> UNKNOWN: wait_for_reconciliation unknown
    CONFIRMED --> CONFIRMED: 同一 goalRevision 则 apply_receipt；更早 goalRevision 则 record_only
```

`decideWrite` 只返回下一步动作，不落盘，也不调用工具。宿主在派发前把操作标成 `IN_FLIGHT`。

## 故障走查

下面的脚本打向已经跑起来的本地工作台。模型是脚本模型，报告服务是进程内的演示夹具。

### 1. 提案还在等待时，目标变了

```js
const base = 'http://127.0.0.1:4317';
const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then(async response => ({ status: response.status, body: await response.json() }));

const created = await post('/api/runs', {
  goal: 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  scenario: 'clean',
  model: 'scripted',
});
const id = created.body.id;

let detail;
for (let i = 0; i < 50; i++) {
  detail = await fetch(`${base}/api/runs/${id}`).then(response => response.json());
  if (detail.run.status === 'WAITING_APPROVAL') break;
  await new Promise(resolve => setTimeout(resolve, 200));
}
const oldOperation = detail.operations.find(operation => operation.state === 'PROPOSED');

const revised = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'revise',
  goal: 'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.',
});
// revised.body.revision === 2
```

版本 2 会归档上一版快照，清空模型历史，并把尚未发出的提案标成 `ABANDONED`。同一个 `commandId` 配上同一份参数，会返回已经记下的结果。

### 2. 旧批准被拒绝

```js
const staleRevision = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'approve',
  operationId: oldOperation.id,
});
// staleRevision.status === 409
// staleRevision.body.error === "Goal changed. Refresh before submitting this command."

const staleOperation = await post(`/api/runs/${id}/commands`, {
  commandId: crypto.randomUUID(),
  expectedRevision: 2,
  kind: 'approve',
  operationId: oldOperation.id,
});
// staleOperation.status === 409
// staleOperation.body.error === "This proposal is no longer current"
```

批准记录绑定操作 ID、目标版本和参数的规范化哈希，五分钟后过期。拿上一版提案去批准，不会发出写入。

派发前，如果 Worker 无法解析批准的到期时间，就会要求重新批准。重放旧命令不会续期。已经发出的写入仍然先查回执，无法确认时等待对账。

### 3. 远端已经提交，Worker 却退出了

崩溃场景在集成测试里，不在工作台按钮上。[`tests/integration/durable.test.ts`](tests/integration/durable.test.ts) 启动真实 Worker，让演示发布端写完报告，然后在回执落库前对 Worker 发送 `SIGKILL`。操作保持 `IN_FLIGHT`。测试接着修改目标，并用同一个执行器 ID 启动替代 Worker。

这次运行要确认的是：

- 旧操作只产生 **一次** POST。
- 替代 Worker 查询该操作，不会再次 POST。
- 回执记为 `operation.recovered`，且 `staleForCurrentGoal: true`。
- 这条回执不会变成版本 2 的工具结果。
- 用版本 2 去批准旧操作 ID 会得到 409。
- 版本 2 的新提案要单独批准。发布这份新报告才是第二次 POST。

```ts
const revise = {
  commandId: crypto.randomUUID(),
  expectedRevision: 1,
  kind: 'revise',
  goal: 'Compare stable v1 and v2, exclude beta, and include pagination in the cited compatibility report.',
};
// Worker 被终止后，这条命令返回 revision 2，状态为 WAITING_RECONCILIATION。
// 新版本上的恢复事件：
// { type: 'operation.recovered',
//   detail: { operationRevision: 1, staleForCurrentGoal: true } }
```

工具没有查询接口时，任务停在 `WAITING_RECONCILIATION`。**Reconcile outcome** 记下你在目标端核实的结果，不会重发或撤销写入。若写入已经发出、执行随后报错、任务又被取消，**Recover pending receipt** 只查询这笔待确认写入，任务保持取消。

## 基准

`npm run bench:faults` 用固定种子在进程内跑 200 次：提交后丢响应、提案等待时修改目标、写入中途重启。一列会重发 POST 并沿用原提案，另一列调用 `approveOperation` 和 `decideWrite`。计数和限制见 [docs/benchmark.md](docs/benchmark.md)。这条命令不启动 Postgres。对照用的重发只写在基准脚本里。

## 对照

| | LangGraph 检查点 | Temporal | DBOS | Agent Revision Lab |
| --- | --- | --- | --- | --- |
| 进程崩溃后继续 | 可以，从检查点恢复 | 可以，从工作流历史恢复 | 可以，步骤已做检查点 | 可以。持久执行器是 Postgres 上的 DBOS |
| 人工批准绑定目标版本和精确参数 | 由应用自己实现 | 由应用自己实现 | 由应用自己实现 | 写在操作上。修改目标会作废尚未发出的批准 |
| 响应丢失的写入 | 由工具的重试策略决定 | 由 Activity 的重试策略决定 | 由步骤的重试策略决定 | 先把意图记为 `IN_FLIGHT`。恢复时查询这一笔，或等待人工 |
| 目标已经改变后才到达的回执 | 作用在恢复后的图上 | 作用在仍打开的工作流上 | 作用在恢复的步骤上 | 留在账本里，标记 `staleForCurrentGoal`，不完成新目标 |
| 观察这次失败的界面 | 自己做 | Temporal Web 展示工作流 | 自己的界面，或 DBOS 控制台 | 本地工作台：版本、时间线、参数、上下文估算 |

LangGraph 的中断、Temporal 的 Activity 幂等和 DBOS 的事务各自解决自己的问题。本仓库使用 DBOS，并在上面加了目标版本账本。它不取代这些系统，也没有给出相对它们的性能测量。上表是简表。每种做法解决什么、留下什么、以及何时不该用本仓库，见 [docs/comparison.md](docs/comparison.md)。背景和致谢见 [docs/references.md](docs/references.md)。

## 已经实现的部分

| 模块 | 当前 Alpha |
| --- | --- |
| Agent 循环 | 明确的停止原因；工具调用和结果按 ID 配对；轮数、总期限和单次超时有上限。参数被截断时不执行工具 |
| 工具控制 | 严格 JSON Schema 校验、工具白名单、逐笔批准、有上限的只读重试。不自动重发写请求 |
| 上下文 | 可信的目标和版本；成组保留历史；留下写入回执；估算计入工具定义；必要内容超预算时停止 |
| 崩溃恢复 | Postgres 操作账本、DBOS 持久步骤、真实 `SIGKILL` 回归、旧结果处理、人工对账 |
| 工作台 | 修改目标、批准、时间线、上下文、人工对账、执行错误后的重试、脱敏事件导出 |

队列最多同时跑 8 个工作流。等待批准或对账时，短执行结束并释放名额。另有一个持久任务处理无人值守的到期；若还有进行中的写入或执行错误，先保留恢复入口。这不是吞吐量或公平性结论。见[路线图](docs/roadmap.md)。

```text
模型 → 校验工具调用 → 绑定目标版本的批准 → 先记下操作意图
                                              ↓
                                        外部工具服务
                                              ↓
                     确认回执或明确的未知结果 → 下一轮模型
```

- [`src/engine.ts`](src/engine.ts)：循环和恢复决策
- [`src/core.ts`](src/core.ts)：上下文、校验、期限、只读重试
- [`src/store.ts`](src/store.ts)：命令、版本快照、批准、事件
- [`src/durable.ts`](src/durable.ts)：DBOS 执行。没有第二套任务队列
- [`tests/integration/durable.test.ts`](tests/integration/durable.test.ts)：Worker 退出和实际 HTTP 写请求计数

可运行的工作台比较两个合成 API 版本。接到真实工具前，需要写明副作用，以及查询接口或人工对账契约。见[架构说明](docs/architecture.md)。

## 使用决策辅助函数

`agent-revision-lab` 导出 `approveOperation`、`decideWrite`、上下文投影、供应商响应解析，以及一个符合 LangGraph 节点形状的函数。下面的示例把同样的批准检查放在普通循环、模拟的供应商响应，以及几种框架形状的工具前面。这些辅助函数只在内存里运行。它们不启动 DBOS，进程退出后也不保留状态。持久路径仍然是本仓库里的 Postgres Worker。

从[普通循环](examples/plain-loop.ts)开始。把同一套检查放到真实副作用工具前面，见 [docs/recipes.md](docs/recipes.md)。`approveOperation` 只检查提案是否仍可批准，操作仍处于 `PROPOSED`。用户明确批准后，宿主程序才为该操作记录 `APPROVED` 和有效期 `approvedUntil`。恢复时先核对调用 ID 和参数，再直接调用 `decideWrite`。如果此时再次要求通过批准检查，已批准的写入和进行中的回执查询都会被拦下。

请在仓库检出目录运行。npm 包尚未发布。这些辅助函数只在内存里运行：不启动 DBOS，进程退出后也不保留状态。

```ts
import { approveOperation, canonicalHash, decideWrite, type BoundOperation } from './src/index.js';

const argsHash = canonicalHash({ title: 'Compatibility report' });
const now = Date.parse('2026-12-26T00:00:00.000Z');
const operation: BoundOperation = {
  id: 'report:r1', revision: 1, argsHash, state: 'PROPOSED', approvedUntil: null,
};

const approval = approveOperation({ goalRevision: 1, expectedRevision: 1, operation });
// approval 为 { ok: true }。宿主随后记录 APPROVED、approvedUntil 和 argsHash。
operation.state = 'APPROVED';
operation.approvedUntil = new Date(now + 5 * 60_000).toISOString();

const decision = decideWrite({
  goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true,
});
// decision 为 { action: 'dispatch' }。宿主在调用工具前把操作标成 IN_FLIGHT。
console.log(approval, decision);
```

写工具示例会在调用合成目的端之前记录 `IN_FLIGHT`，使用同一内存操作对象重试时查询回执，不再次发送。这不能跨进程退出保留状态；真实宿主须在派发前持久化意图。

`npm run examples:smoke` 用 `tsx` 运行 `examples/*.ts` 里的每一个文件。子进程拿不到 API key；示例一旦访问网络，命令就会失败。表里点名某个框架时，文件只是模仿该 API 的形状，并没有导入真正的 SDK。

| 示例 | 模仿的框架形状 | 演示的内容 | 运行 |
| --- | --- | --- | --- |
| `minimal-pattern.ts` | 无。不导入 `src/`，也不依赖 npm 包 | 目标版本变更后拒绝旧批准；丢失的回执靠查询找回且只发送一次；查询不可用时进入 `UNKNOWN` 并等待对账 | `npx tsx examples/minimal-pattern.ts` |
| `plain-loop.ts` | 无。直接调用决策辅助函数 | 目标变更会拒绝旧批准，旧回执被保留，新版本需要自己的批准 | `npx tsx examples/plain-loop.ts` |
| `mocked-providers.ts` | OpenAI 与 Anthropic 的固定响应。没有供应商 SDK | 解析这些固定响应，校验工具调用，并拒绝过期批准。打印出来的模型是脚本模型 | `npx tsx examples/mocked-providers.ts` |
| `langgraph-node.ts` | 形状类似 LangGraph 的 `StateGraph.addNode`。不导入 `@langchain/langgraph` | 注册 `revisionNode`。过期版本被拒绝。没有查询接口的在途写入会等待 | `npx tsx examples/langgraph-node.ts` |
| `vercel-ai-sdk-tool.ts` | 形状类似 Vercel AI SDK 的 `tool({ description, inputSchema, execute })`。不导入 `ai` | 脚本提案会暂停；目标变更拒绝旧批准；查询代替重发；新版本需要自己的批准 | `npx tsx examples/vercel-ai-sdk-tool.ts` |
| `mcp-write-tool.ts` | 形状类似 MCP 的 `tools/call`。不导入 `@modelcontextprotocol/sdk`，也不是托管服务器 | 同样的批准检查放在该请求前面 | `npx tsx examples/mcp-write-tool.ts` |
| `openai-agents-sdk-tool.ts` | 形状类似 OpenAI Agents SDK 的 `tool({ name, description, parameters, needsApproval, execute })`。不导入 `@openai/agents` | `needsApproval` 停在一次中断上。目标变更拒绝旧批准，查询代替重发，新版本需要自己的批准 | `npx tsx examples/openai-agents-sdk-tool.ts` |
| `langgraph-tool-node.ts` | 形状类似 LangGraph.js 的 `StateGraph` 和 `ToolNode`。不导入 `@langchain/langgraph` | 按旧目标版本规划的写入会被推迟。在当前版本上重新规划后，批准并只发送一次 | `npx tsx examples/langgraph-tool-node.ts` |
| `anthropic-tool-use.ts` | 形状类似 Anthropic Messages API 的 `tool_use` / `tool_result` 内容块。不导入 `@anthropic-ai/sdk`，也不调用真实模型 | 脚本 `tool_use` 会暂停等待批准；目标变更拒绝旧批准；查询代替重发；在新版本上重新规划后，批准并只返回一次 `tool_result` | `npx tsx examples/anthropic-tool-use.ts` |
| `langchain-tool.ts` | 形状类似 LangChain.js 的 `tool(fn, { name, description, schema })` 和 `ToolMessage`。不导入 `langchain` 或 `@langchain/core`。只是形状兼容，不是官方 LangChain 集成 | 写入在当前目标版本下执行。目标变更后，过期调用被拒绝。查询代替重发。新版本上的新批准只派发一次，重试不会再次写入 | `npx tsx examples/langchain-tool.ts` |
| `mastra-tool.ts` | 形状类似 Mastra 的 `createTool({ id, description, inputSchema, execute })`。不导入 `@mastra/core`。只是形状兼容，不是官方 Mastra 集成 | 第一次批准后的调用只派发一次。用同一幂等键重试时查询回执，不再次发送。结果未知或无法查询时停下来等待人工核对 | `npx tsx examples/mastra-tool.ts` |
| `custom-read-tool.ts` | 无。一个本地读工具 | 校验读参数，在截止时间内重试一次合成的暂时失败，并复用仓库里的证据夹具 | `npx tsx examples/custom-read-tool.ts` |
| `recipe-email.ts` | 无。模拟邮件供应商 | 供应商接受邮件后调用方超时，查询找回原邮件，发送次数保持为 1 | `npx tsx examples/recipe-email.ts` |
| `recipe-refund.ts` | 无。模拟支付退款 | 支付端提交后调用方超时，查询找回原退款，发送次数保持为 1 | `npx tsx examples/recipe-refund.ts` |
| `recipe-ticket.ts` | 形状类似 Linear 或 Jira 创建工单。不导入 Linear 或 Jira SDK | 工单创建后调用方超时，按操作 ID 查询找回原工单，创建次数保持为 1 | `npx tsx examples/recipe-ticket.ts` |

说明见 [examples/README.md](examples/README.md)。npm 包尚未发布。打 tag 触发的工作流只有在仓库里配置了 `NPM_TOKEN` 之后才会发布。见 [docs/publishing.md](docs/publishing.md)。

## 可选：真实模型

在 API 和 Worker 的环境里设置 `OPENAI_API_KEY` 和明确的 `OPENAI_MODEL`，然后在工作台选择 OpenAI。适配器调用 Chat Completions 的工具调用，输出上限 1000 token。密钥留在这两个进程里。

协议用模拟响应测过。**没有声称跑过付费的真实模型。** 上下文预算是序列化请求的 `o200k_base` 估算，不是供应商的用量计数。OpenAI 返回完整计数时，工作台会单独显示当前请求的提示词和补全 token 数。这些数字只对应单次请求，不代表整个运行的用量、账单或预算。

## 常见问题

更完整的英文问答见 [docs/faq.md](docs/faq.md)。

**为什么不直接用 LangGraph 检查点、Temporal 或 DBOS？**
需要恢复一张图、一条工作流或一个步骤时，用它们。难的是授权时用这个仓库：用户改了目标、批准属于上一版，或者写入可能已经落地。DBOS 已经是本仓库底下的执行器。含普通重试和 API 幂等键的完整对照见 [docs/comparison.md](docs/comparison.md)。

**需要 API Key 吗？**
不需要。默认模型是脚本，不调用推理接口。工作台把它标成 **Scripted model**。

**可以不要 Postgres 吗？**
持久演示不行。DBOS 是唯一的任务后端，这个 Alpha 用 Postgres 保存账本、锁和 Worker 恢复。`npm run demo` 通过 `embedded-postgres` 启动临时数据库，不需要你自己安装 Postgres。[在线录制页面](https://linkangjun.github.io/agent-revision-lab/try/)（`docs/try`）不需要 Docker，也不需要 Postgres。没有第二套内存队列。

**命令或工具会恰好执行一次吗？**
相同 id、相同参数的命令会返回已保存的结果。参数变了，或 `expectedRevision` 过期，会冲突。外部写入不声称恰好一次。回执缺失时，Worker 不会再发一次。

**工具不能查询怎么办？**
任务停在 `WAITING_RECONCILIATION`。你记下在目标端核实的结果。框架不猜测，也不重发。

**可以把 Compose 演示暴露出去吗？**
留在本机。Compose 网络里的数据库信任所有连接，API 也只面向一个本地用户。身份认证和租户隔离在[路线图](docs/roadmap.md)上，排在任何托管版本之前。

**想参与从哪里开始？**
一个小的、可复现的失败最有用。见 [CONTRIBUTING.md](CONTRIBUTING.md)。只提交脱敏场景：不要密钥、生产提示词或私人文档。事件导出会去掉目标正文、提示词、报告和操作员备注，保留 id 和哈希。分享前先看一遍。更完整的中文操作步骤在 [docs/zh-CN.md](docs/zh-CN.md)。

## 如何验证

```sh
npm run verify             # 类型、单元和界面测试、离线示例、生产构建
npm run examples:smoke     # examples/*.ts 全部文件；模拟供应商，无网络，无 API key
npm run test:integration   # 临时 Postgres 和真实 Worker 进程
```

集成测试默认自己建临时数据库。如果设置 `ARL_TEST_DATABASE_URL`，只能指向专用测试库。它同时检查最终状态和实际发出的写请求数量。

演示已运行，且本机有 Microsoft Edge 时：

```sh
ARL_E2E_URL=http://127.0.0.1:4317 node tests/e2e/smoke.mjs
```

脚本会另开一个无头浏览器，不读取个人浏览器配置。[验证记录](docs/validation.md)区分了模拟推理、真实 Postgres、HTTP 和进程故障、浏览器检查，以及没有作出的声明。
