# Examples

These programs import the public helpers and run with `tsx`. They keep the revision decision in memory. They do not start Postgres, DBOS, or a model provider. A crashed worker is simulated by leaving an operation `IN_FLIGHT`. The real `SIGKILL` regression is `tests/integration/durable.test.ts`.

`npm run examples:smoke` runs every `examples/*.ts` file. It uses `tsx`, removes API keys and proxy variables from the child environment, and fails if an example throws, exits non-zero, or opens a network connection. No example calls a live model.

The six write-tool examples mark the operation `IN_FLIGHT` before calling the synthetic destination. They check that an immediate retry looks up the receipt instead of sending again, including lost-response scenarios. This state belongs to the same in-memory operation object; it does not coordinate separate processes or survive a crash. A real host must durably record intent before dispatch.

A row that names a framework is shaped like that API. Those files do not import the real SDK.

| Example | Framework shape it mimics | What it demonstrates | Run |
| --- | --- | --- | --- |
| `plain-loop.ts` | None. Calls the decision helpers directly | A goal change rejects the old approval, the old receipt is kept, and the new revision needs its own approval | `npx tsx examples/plain-loop.ts` |
| `mocked-providers.ts` | Fixture OpenAI and Anthropic messages. No provider SDK | Parses those fixtures, validates the tool calls, and rejects a stale approval. The printed model is the scripted fixture | `npx tsx examples/mocked-providers.ts` |
| `langgraph-node.ts` | Shaped like LangGraph `StateGraph.addNode`. Does not import `@langchain/langgraph` | Registers `revisionNode`. A stale revision is refused. An in-flight write with no lookup waits | `npx tsx examples/langgraph-node.ts` |
| `vercel-ai-sdk-tool.ts` | Shaped like Vercel AI SDK `tool({ description, inputSchema, execute })`. Does not import `ai` | A scripted proposal pauses, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval | `npx tsx examples/vercel-ai-sdk-tool.ts` |
| `mcp-write-tool.ts` | Shaped like MCP `tools/call`. Does not import `@modelcontextprotocol/sdk`. Not a hosted server | The same gate in front of that request. A goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval | `npx tsx examples/mcp-write-tool.ts` |
| `openai-agents-sdk-tool.ts` | Shaped like OpenAI Agents SDK `tool({ name, description, parameters, needsApproval, execute })`. Does not import `@openai/agents` | `needsApproval` pauses on an interruption. A goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval | `npx tsx examples/openai-agents-sdk-tool.ts` |
| `langgraph-tool-node.ts` | Shaped like LangGraph.js `StateGraph` and `ToolNode`. Does not import `@langchain/langgraph` | A write planned against an older goal revision is deferred. The re-plan on the current revision is approved and sent once | `npx tsx examples/langgraph-tool-node.ts` |
| `anthropic-tool-use.ts` | Shaped like Anthropic Messages API `tool_use` / `tool_result` content blocks. Does not import `@anthropic-ai/sdk`. Does not call a live model | A scripted assistant `tool_use` pauses for approval. A goal change rejects the old approval. Lookup replaces a resend. The re-plan on the new revision is approved, and one `tool_result` is returned | `npx tsx examples/anthropic-tool-use.ts` |
| `langchain-tool.ts` | Shaped like LangChain.js `tool(fn, { name, description, schema })` and `ToolMessage`. Does not import `langchain` or `@langchain/core`. Shape-compatible, not an official LangChain integration | A write runs under the current goal revision. After the goal changes, the stale call is refused. Lookup replaces a resend. A fresh approval on the new revision is dispatched once, and a retry does not write again | `npx tsx examples/langchain-tool.ts` |
| `custom-read-tool.ts` | None. A local read tool | Validates a read schema, retries one synthetic transient failure within a deadline, and reuses the repository evidence fixture. See the [guide](../docs/custom-tool.md) | `npx tsx examples/custom-read-tool.ts` |
| `recipe-email.ts` | None. A mocked mail provider | The provider accepts the message, the caller times out, lookup recovers the original email, and a missing lookup waits. See the [recipes](../docs/recipes.md) | `npx tsx examples/recipe-email.ts` |
| `recipe-refund.ts` | None. A mocked payment refund | The provider commits, the caller times out, lookup recovers the original refund, and a missing lookup waits. See the [recipes](../docs/recipes.md) | `npx tsx examples/recipe-refund.ts` |
| `recipe-ticket.ts` | Shaped like Linear or Jira ticket create. Does not import a Linear or Jira SDK | The provider creates the ticket, the caller times out, lookup recovers the original ticket by operation id, and a missing lookup waits. See the [recipes](../docs/recipes.md) | `npx tsx examples/recipe-ticket.ts` |

After the package is published, the public helpers (excluding the repository-only `inspectSpecs` fixture) are imported from `agent-revision-lab`. Publishing steps are in [docs/publishing.md](../docs/publishing.md). This alpha does not claim those helpers are a durable executor.
