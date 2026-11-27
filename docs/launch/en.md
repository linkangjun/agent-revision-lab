# Launch drafts (English)

Drafts for the maintainer to copy. Nothing here has been posted. The project is an experimental alpha: scripted model by default, synthetic tools, trusted local use. Do not add star-for-star asks, paid-model claims, or a production promise before posting.

Repo: https://github.com/linkangjun/agent-revision-lab

One command from a checkout: `docker compose up --build`, then http://127.0.0.1:4317

Recorded workbench (no Postgres): `docs/try`. The public Pages URL works only after Settings → Pages → Deploy from branch → `main` → `/docs`: https://linkangjun.github.io/agent-revision-lab/try/

## X

Thread, two posts.

1. An approval should die when the goal changes. A tool write that already left the process should be looked up, not sent again. Agent Revision Lab is a TypeScript harness and local workbench for that case. Scripted model, no API key.

https://github.com/linkangjun/agent-revision-lab

2. LangGraph checkpoints, Temporal, and DBOS resume work. This project asks whether the resumed write is still authorized for the goal you have now. `docker compose up --build`, then revise the goal before you approve. The old proposal is abandoned.

## Hacker News (Show HN)

Title: Show HN: Agent Revision Lab – goal changes invalidate approvals, missing receipts are looked up

I kept losing the plot when an agent write succeeded and the process died, or when I changed the task after I had already approved the previous one. Checkpoints resume the workflow. They do not, by themselves, refuse the old approval.

Agent Revision Lab is a small TypeScript harness on Postgres and DBOS. It stores the write intent before dispatch, binds approval to the goal revision and the argument hash, and will not POST again when the receipt is missing. A late receipt stays in the ledger and does not complete the new goal. The workbench shows the abandoned proposal.

It is an experimental single-user alpha. The default model is a script, the report service is synthetic, and there is no exactly-once claim for arbitrary external tools. `docker compose up --build` from the repo opens the workbench on 127.0.0.1:4317.

https://github.com/linkangjun/agent-revision-lab

## Reddit r/LocalLLaMA

Title: A local workbench for “the model already called the tool, then the goal changed”

This is not a model. The default path is a scripted tool loop with no API key, so you can see the failure without paying for tokens. Optional OpenAI is protocol-tested with mocks only.

The case I care about: a write may already have landed, the worker died before the receipt was stored, and the user revised the goal. Agent Revision Lab keeps that approval from authorizing the new goal and looks the receipt up instead of sending the write again. DBOS and Postgres do the durable part. The UI is a local workbench.

Alpha, synthetic tools, not a production agent host.

https://github.com/linkangjun/agent-revision-lab

## Reddit r/typescript

Title: TypeScript harness for stale tool approvals and crash recovery

I wanted the approval object to be invalid after the goal revision, and I wanted that rule in the type of the command, not only in a prompt. Agent Revision Lab is a Node 22 harness: strict tool arguments, revision-bound approval, an operation ledger, and a React workbench.

Durable execution is DBOS on Postgres. There is one queue. In-memory helpers (`approveOperation`, `decideWrite`) are exported for a plain loop, a mocked OpenAI/Anthropic tool call, and a LangGraph-shaped node. Those helpers do not survive a crash. The SIGKILL regression is an integration test.

`docker compose up --build`. MIT. Experimental.

https://github.com/linkangjun/agent-revision-lab
