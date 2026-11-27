# Examples

These three programs import the public helpers and run with `npx tsx`. They keep the revision decision in memory. They do not start Postgres, DBOS, or a model provider. A crashed worker is simulated by leaving an operation `IN_FLIGHT`. The real `SIGKILL` regression is `tests/integration/durable.test.ts`.

```sh
npx tsx examples/plain-loop.ts
npx tsx examples/mocked-providers.ts
npx tsx examples/langgraph-node.ts
```

| File | What it does |
| --- | --- |
| `plain-loop.ts` | Revises the goal, rejects the old approval, records the old receipt, and requires a new approval |
| `mocked-providers.ts` | Parses fixture OpenAI and Anthropic tool calls, validates them, and rejects a stale approval. The model label is the scripted fixture |
| `langgraph-node.ts` | Registers `revisionNode` through an `addNode` function with LangGraph's shape. Installing `@langchain/langgraph` is left to the host app |

After the package is published, the same functions are imported from `agent-revision-lab`. Publishing steps are in [docs/publishing.md](../docs/publishing.md). This alpha does not claim those helpers are a durable executor.
