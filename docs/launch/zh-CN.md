# 发布草稿（中文）

给维护者复制用。这些文字没有发到任何站点。项目是实验性 Alpha：默认脚本模型、合成工具、可信的本机环境。发布前不要加互赞、付费模型效果，或生产可用的承诺。

仓库：https://github.com/linkangjun/agent-revision-lab

检出后一条命令：`docker compose up --build`，然后打开 http://127.0.0.1:4317

不装数据库也能看的录制页面在 `docs/try`。公开地址要先在 Settings → Pages 里选择从 `main` 的 `/docs` 部署：https://linkangjun.github.io/agent-revision-lab/try/

## X

两条。

1. 目标一改，原来的批准就应该作废。已经发出的写入要先查询回执，而不是再 POST 一次。Agent Revision Lab 是做这件事的 TypeScript 执行框架和本地工作台。默认脚本模型，不需要 API Key。

https://github.com/linkangjun/agent-revision-lab

2. LangGraph 检查点、Temporal 和 DBOS 负责把流程接着跑。这个仓库问的是：恢复之后的那一次写入，还算不算你现在这个目标批准过。`docker compose up --build`，批准前改一次目标，旧提案会变成 Abandoned。

## V2EX

标题：Agent Revision Lab：目标改了之后，旧的工具批准不再有效

分享一个自己写的 MIT 实验项目。

Agent 已经发出写请求，Worker 在记下回执前退出，同时用户改了任务。只把工作流从检查点恢复，并不能说明这次写入仍然被批准。Agent Revision Lab 用 TypeScript 做了一件更窄的事：批准绑定目标版本和参数哈希，写入意图先落库，回执不清楚就查询或等人核实，不自动重发。迟到的回执留在账本里，不能拿去完成新目标。

默认是脚本模型，报告服务是合成数据，给单用户本机看。持久化用 Postgres 上的 DBOS，只有这一套队列。

```
docker compose up --build
```

http://127.0.0.1:4317

https://github.com/linkangjun/agent-revision-lab

## 掘金

标题：目标变更之后，上一次工具批准为什么不能继续用

很多 Agent 框架把检查点做好了，进程挂了可以接着跑。接着跑不能回答另一个问题：人已经把目标改掉了，上一版的批准还算不算数？写请求可能已经在外部成功，只是回执没记下来。

Agent Revision Lab 是一个 TypeScript 实验台，处理这三件事：

1. 修改目标会作废还没发出的提案，旧提案再批准会得到 409。
2. 写请求发出前先把意图记成 `IN_FLIGHT`。回执丢失时查询同一笔操作，不自动再 POST。
3. 旧回执可以审计，并标上 `staleForCurrentGoal`，不会变成新目标的工具结果。

本地工作台把修订、时间线和参数放在一起。默认脚本模型，不需要 Key。`docker compose up --build` 即可。也有一段不连接服务器的录制页面，放在仓库的 `docs/try`。

它不是生产多租户服务，也不保证任意外部工具恰好执行一次。npm 包还没发布，仓库里有三个不启动数据库的示例：普通循环、模拟的 OpenAI/Anthropic 工具调用、LangGraph 形状的节点。

https://github.com/linkangjun/agent-revision-lab

## CSDN

标题：用 TypeScript 看清 Agent 的旧批准和丢失回执

文章说明一个开源实验项目 Agent Revision Lab（MIT）。它不替代 LangGraph、Temporal 或 DBOS。DBOS 负责在 Postgres 上持久执行。这个项目在上面加了目标版本账本：批准只对一个版本和一组规范化参数有效；结果未知时先查询或人工对账。

适合本机看失败过程。默认脚本模型，工具和报告都是合成数据。崩溃恢复由集成测试在真实 Worker 上发送 SIGKILL 来验证，工作台本身不提供“杀掉进程”按钮。

启动：

```
docker compose up --build
```

浏览器打开 http://127.0.0.1:4317 ，在批准前点击 Revise goal，可以看到旧提案变为 Abandoned。

仓库：https://github.com/linkangjun/agent-revision-lab

中文说明：https://github.com/linkangjun/agent-revision-lab/blob/main/README.zh-CN.md
