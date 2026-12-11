# Examples

These programs import the public helpers and run with `npx tsx`. They keep the revision decision in memory. They do not start Postgres, DBOS, or a model provider. A crashed worker is simulated by leaving an operation `IN_FLIGHT`. The real `SIGKILL` regression is `tests/integration/durable.test.ts`.

```sh
npx tsx examples/plain-loop.ts
npx tsx examples/mocked-providers.ts
npx tsx examples/langgraph-node.ts
npx tsx examples/vercel-ai-sdk-tool.ts
npx tsx examples/mcp-write-tool.ts
npx tsx examples/openai-agents-sdk-tool.ts
npx tsx examples/langgraph-tool-node.ts
npx tsx examples/custom-read-tool.ts
```

| File | What it does |
| --- | --- |
| `plain-loop.ts` | Revises the goal, rejects the old approval, records the old receipt, and requires a new approval |
| `mocked-providers.ts` | Parses fixture OpenAI and Anthropic tool calls, validates them, and rejects a stale approval. The model label is the scripted fixture |
| `langgraph-node.ts` | Registers `revisionNode` through an `addNode` function with LangGraph's shape. Installing `@langchain/langgraph` is left to the host app |
| `vercel-ai-sdk-tool.ts` | Puts the revision approval in front of a Vercel AI SDK `tool({ description, inputSchema, execute })` write. No `ai` package. The scripted model proposes the write, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval |
| `mcp-write-tool.ts` | Puts the revision approval in front of an MCP `tools/call` (method, name, arguments, and a call id). No `@modelcontextprotocol/sdk`. The scripted model proposes the write, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval. In memory; not a hosted MCP server |
| `openai-agents-sdk-tool.ts` | Puts the revision approval in front of an OpenAI Agents SDK `tool({ name, description, parameters, needsApproval, execute })` write. No `@openai/agents` package. The scripted model proposes the write, `needsApproval` surfaces an interruption, a goal change rejects the old approval, lookup replaces a resend, and the new revision needs its own approval. In memory |
| `langgraph-tool-node.ts` | Mirrors a LangGraph.js `StateGraph` and `ToolNode` and does not import `@langchain/langgraph`. A write the tools node was about to run is deferred when it was planned against a stale goal revision; the agent node plans again on the current revision, and that write is approved and sent once. In memory |
| `custom-read-tool.ts` | Validates a read schema, retries a synthetic transient failure within a total deadline, and reuses the repository evidence fixture; see the [guide](../docs/custom-tool.md) |

After the package is published, the public helpers (excluding the repository-only `inspectSpecs` fixture) are imported from `agent-revision-lab`. Publishing steps are in [docs/publishing.md](../docs/publishing.md). This alpha does not claim those helpers are a durable executor.
