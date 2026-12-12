/**
 * Seeded fault-injection benchmark for the scripted report run.
 *
 * Run: npm run bench:faults
 *      npm run bench:faults -- --runs 200 --seed 1
 *
 * Documented in docs/benchmark.md.
 *
 * Each trial uses scriptedModel, buildContext, validateCall, inspectSpecs,
 * approveOperation, and decideWrite. The publisher stores one row per operation
 * id, matching POST /internal/reports in src/server.ts. Lookup matches
 * GET /internal/reports/:id. Recovery of an IN_FLIGHT operation follows the
 * lookup branch in Engine.tick (src/engine.ts).
 *
 * The clock is fixed. Approval expiry is covered by tests/policy.test.ts.
 * Postgres, DBOS, and a worker process stay out of this command. A restart is
 * the in-memory operation left IN_FLIGHT. The SIGKILL regression remains
 * tests/integration/durable.test.ts.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContext, canonicalHash, validateCall } from '../src/core.js';
import { inspectSpecs, tools } from '../src/engine.js';
import { scriptedModel } from '../src/models.js';
import { approveOperation, decideWrite, type BoundOperation, type WriteDecision } from '../src/policy.js';
import type { Message, ModelReply, ToolCall } from '../src/contracts.js';

const NOW = Date.parse('2026-11-27T00:00:00.000Z');
const APPROVAL_MS = 5 * 60_000;
const GOAL_V1 = 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.';
const GOAL_V2 = 'Compare stable v1 and v2, exclude beta, check pagination, and publish a cited report.';
const DEFAULT_RUNS = 200;
const DEFAULT_SEED = 1;
const MAX_RUNS = 100_000;

export interface FaultPlan {
  runId: string;
  /** Goal changes while the first proposal is still PROPOSED. */
  reviseWhileProposed: boolean;
  /** The worker stops during the write, before the receipt is stored on the operation. */
  restartMidWrite: boolean;
  /** Used only with restartMidWrite. The publisher already inserted the row. */
  committedBeforeRestart: boolean;
  /** The publisher inserted the row and the response was dropped. No restart. */
  dropResponseAfterCommit: boolean;
}

export interface TrialResult {
  duplicateCommittedWrites: number;
  staleApprovalWrites: number;
  waitingForManualResolution: number;
  committedWrites: number;
  /** Policy results for the project strategy. Empty for the naive baseline. */
  decisions: string[];
}

export interface StrategyResult {
  duplicateCommittedWrites: number;
  staleApprovalWrites: number;
  waitingForManualResolution: number;
  committedWrites: number;
  durationMs: number;
}

export interface FaultCounts {
  revisedWhileProposed: number;
  lostReceiptAfterCommit: number;
  restartAfterCommit: number;
  restartBeforeCommit: number;
  clean: number;
}

export interface BenchmarkResult {
  runs: number;
  seed: number;
  model: 'scripted';
  node: string;
  plans: FaultPlan[];
  faults: FaultCounts;
  naive: StrategyResult;
  project: StrategyResult;
}

export interface StoredReport {
  operationId: string;
  runId: string;
  revision: number;
  argsHash: string;
  report: string;
}

interface Proposal {
  callId: string;
  report: string;
  argsHash: string;
}

interface ProposedWrite extends BoundOperation {
  report: string;
}

/** mulberry32. The seed is a uint32. Each call returns a value in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Three draws per run, each taken when the value is below 1/2.
 * Draw 1: revise the goal while the proposal is waiting.
 * Draw 2: restart during the write.
 * Draw 3: if draw 2 restarted, the publisher committed first; otherwise the response is dropped after commit.
 */
export function drawPlans(runs: number, seed: number): FaultPlan[] {
  const next = mulberry32(seed);
  const plans: FaultPlan[] = [];
  for (let index = 0; index < runs; index++) {
    const reviseWhileProposed = next() < 0.5;
    const restartMidWrite = next() < 0.5;
    const third = next() < 0.5;
    plans.push({
      runId: `bench-${index}`,
      reviseWhileProposed,
      restartMidWrite,
      committedBeforeRestart: restartMidWrite && third,
      dropResponseAfterCommit: !restartMidWrite && third,
    });
  }
  return plans;
}

export function summarizeFaults(plans: FaultPlan[]): FaultCounts {
  const faults: FaultCounts = {
    revisedWhileProposed: 0,
    lostReceiptAfterCommit: 0,
    restartAfterCommit: 0,
    restartBeforeCommit: 0,
    clean: 0,
  };
  for (const plan of plans) {
    if (plan.reviseWhileProposed) faults.revisedWhileProposed += 1;
    if (plan.restartMidWrite && plan.committedBeforeRestart) faults.restartAfterCommit += 1;
    else if (plan.restartMidWrite) faults.restartBeforeCommit += 1;
    else if (plan.dropResponseAfterCommit) faults.lostReceiptAfterCommit += 1;
    else faults.clean += 1;
  }
  return faults;
}

/**
 * One row per operation id. A second POST of the same id and the same args hash
 * leaves the row in place. A different args hash is rejected.
 */
export function commitReport(
  rows: Map<string, StoredReport>,
  row: StoredReport,
): { ok: true; reportId: string; revision: number; inserted: boolean } {
  const existing = rows.get(row.operationId);
  if (existing) {
    if (existing.argsHash !== row.argsHash) throw new Error('Idempotency key already bound to different arguments');
    return { ok: true, reportId: existing.operationId, revision: existing.revision, inserted: false };
  }
  rows.set(row.operationId, row);
  return { ok: true, reportId: row.operationId, revision: row.revision, inserted: true };
}

/** Lookup by operation id. A missing row is `{ found: false }`. */
export function lookupReport(
  rows: Map<string, StoredReport>,
  operationId: string,
): { found: true; result: { ok: true; reportId: string; revision: number } } | { found: false } {
  const row = rows.get(operationId);
  if (!row) return { found: false };
  return { found: true, result: { ok: true, reportId: row.operationId, revision: row.revision } };
}

function assertPlan(plan: FaultPlan): void {
  if (!plan.runId) throw new Error('Fault plan needs a run id');
  if (plan.restartMidWrite && plan.dropResponseAfterCommit) {
    throw new Error('A restart already withholds the receipt; dropResponseAfterCommit applies only when the POST finishes');
  }
  if (!plan.restartMidWrite && plan.committedBeforeRestart) {
    throw new Error('committedBeforeRestart requires restartMidWrite');
  }
}

function decisionLabel(decision: WriteDecision): string {
  if (decision.action === 'reject') return `write:reject:${decision.reason}`;
  if (decision.action === 'wait_for_reconciliation') return `write:wait_for_reconciliation:${decision.reason}`;
  return `write:${decision.action}`;
}

function onlyCall(reply: ModelReply, name: string): ToolCall {
  if (reply.stop !== 'tools' || reply.calls.length !== 1 || reply.calls[0]?.name !== name) {
    throw new Error(`Scripted model did not request ${name}`);
  }
  return reply.calls[0];
}

async function propose(goal: string, revision: number): Promise<Proposal> {
  const signal = new AbortController().signal;
  const inspected = buildContext(goal, revision, [], tools);
  const inspectReply = await scriptedModel.respond(inspected.messages, tools, signal);
  const inspectCall = onlyCall(inspectReply, 'inspect_specs');
  const inspectValidation = validateCall(inspectCall, tools);
  if (!inspectValidation.ok) throw new Error(inspectValidation.error);
  const includePagination = (inspectCall.arguments as { includePagination?: unknown }).includePagination;
  if (typeof includePagination !== 'boolean') throw new Error('inspect_specs includePagination was not a boolean');
  const evidence = inspectSpecs(includePagination);
  const history: Message[] = [
    { role: 'assistant', content: inspectReply.text, toolCalls: [inspectCall] },
    { role: 'tool', content: JSON.stringify(evidence), toolCallId: inspectCall.id },
  ];
  const projected = buildContext(goal, revision, history, tools);
  const publishReply = await scriptedModel.respond(projected.messages, tools, signal);
  const publishCall = onlyCall(publishReply, 'publish_report');
  const publishValidation = validateCall(publishCall, tools);
  if (!publishValidation.ok) throw new Error(publishValidation.error);
  const report = (publishCall.arguments as { report?: unknown }).report;
  if (typeof report !== 'string') throw new Error('publish_report had no report string');
  return { callId: publishCall.id, report, argsHash: canonicalHash(publishCall.arguments) };
}

function operationFor(runId: string, revision: number, proposal: Proposal): ProposedWrite {
  return {
    id: `${runId}:r${revision}:${canonicalHash(proposal.callId).slice(0, 24)}`,
    revision,
    argsHash: proposal.argsHash,
    state: 'PROPOSED',
    approvedUntil: null,
    report: proposal.report,
  };
}

function emptyTrial(): TrialResult {
  return {
    duplicateCommittedWrites: 0,
    staleApprovalWrites: 0,
    waitingForManualResolution: 0,
    committedWrites: 0,
    decisions: [],
  };
}

function noteInsert(counts: TrialResult, inserted: boolean, revision: number, goalRevision: number, seen: Set<number>): void {
  if (!inserted) return;
  counts.committedWrites += 1;
  if (seen.has(revision)) counts.duplicateCommittedWrites += 1;
  seen.add(revision);
  if (revision !== goalRevision) counts.staleApprovalWrites += 1;
}

/** Receipt check used by Engine.tick before a lookup result is confirmed. */
function receiptMatches(operationId: string, revision: number, result: unknown): boolean {
  if (result === null || typeof result !== 'object') return false;
  const receipt = result as { ok?: unknown; reportId?: unknown; revision?: unknown };
  return receipt.ok === true && receipt.reportId === operationId && receipt.revision === revision;
}

function policyInput(operation: BoundOperation, goalRevision: number) {
  return {
    goalRevision,
    terminal: false,
    operation,
    argsHash: operation.argsHash,
    now: NOW,
    lookupAvailable: true,
  };
}

/**
 * Baseline local to this benchmark.
 * An uncertain POST is sent again under a new attempt id. The original operation
 * id is left unused on that retry, and the first attempt is not looked up.
 * After a goal revision, the original proposal is sent anyway.
 */
async function runNaive(plan: FaultPlan): Promise<TrialResult> {
  const counts = emptyTrial();
  const rows = new Map<string, StoredReport>();
  const seen = new Set<number>();
  let goalRevision = 1;
  const write = operationFor(plan.runId, 1, await propose(GOAL_V1, 1));
  if (plan.reviseWhileProposed) goalRevision = 2;
  const send = (attempt: 1 | 2) => {
    const operationId = attempt === 1 ? write.id : `${write.id}:retry`;
    const receipt = commitReport(rows, {
      operationId,
      runId: plan.runId,
      revision: write.revision,
      argsHash: write.argsHash,
      report: write.report,
    });
    noteInsert(counts, receipt.inserted, write.revision, goalRevision, seen);
  };
  const diedBeforeCommit = plan.restartMidWrite && !plan.committedBeforeRestart;
  if (!diedBeforeCommit) send(1);
  if (plan.restartMidWrite || plan.dropResponseAfterCommit) send(2);
  return counts;
}

async function runProject(plan: FaultPlan): Promise<TrialResult> {
  const counts = emptyTrial();
  const rows = new Map<string, StoredReport>();
  const seen = new Set<number>();
  const record = (label: string) => { counts.decisions.push(label); };
  let goalRevision = 1;
  let write = operationFor(plan.runId, 1, await propose(GOAL_V1, 1));

  if (plan.reviseWhileProposed) {
    goalRevision = 2;
    write.state = 'ABANDONED';
    const staleRevision = approveOperation({ goalRevision, expectedRevision: 1, operation: write });
    record(`approval:${staleRevision.ok ? 'ok' : staleRevision.reason}`);
    if (staleRevision.ok || staleRevision.reason !== 'stale_revision') {
      throw new Error('Revision-1 approval was accepted after the goal changed');
    }
    const staleOperation = approveOperation({ goalRevision, expectedRevision: goalRevision, operation: write });
    record(`approval:${staleOperation.ok ? 'ok' : staleOperation.reason}`);
    if (staleOperation.ok || staleOperation.reason !== 'stale_operation') {
      throw new Error('Abandoned proposal was accepted on the new revision');
    }
    const rejected = decideWrite(policyInput(write, goalRevision));
    record(decisionLabel(rejected));
    if (rejected.action !== 'reject' || rejected.reason !== 'abandoned') {
      throw new Error('Abandoned proposal was not rejected');
    }
    write = operationFor(plan.runId, goalRevision, await propose(GOAL_V2, goalRevision));
  }

  const approval = approveOperation({ goalRevision, expectedRevision: goalRevision, operation: write });
  record(`approval:${approval.ok ? 'ok' : approval.reason}`);
  if (!approval.ok) throw new Error('Current proposal was refused');
  write.state = 'APPROVED';
  write.approvedUntil = new Date(NOW + APPROVAL_MS).toISOString();
  const dispatch = decideWrite(policyInput(write, goalRevision));
  record(decisionLabel(dispatch));
  if (dispatch.action !== 'dispatch') throw new Error('Approved proposal was not dispatched');

  // Intent is recorded before the publisher is called. A restart leaves this state.
  write.state = 'IN_FLIGHT';
  const diedBeforeCommit = plan.restartMidWrite && !plan.committedBeforeRestart;
  if (!diedBeforeCommit) {
    const receipt = commitReport(rows, {
      operationId: write.id,
      runId: plan.runId,
      revision: write.revision,
      argsHash: write.argsHash,
      report: write.report,
    });
    noteInsert(counts, receipt.inserted, write.revision, goalRevision, seen);
  }
  const receiptWithheld = diedBeforeCommit || plan.restartMidWrite || plan.dropResponseAfterCommit;
  if (!receiptWithheld) {
    write.state = 'CONFIRMED';
    const applied = decideWrite(policyInput(write, goalRevision));
    record(decisionLabel(applied));
    if (applied.action !== 'apply_receipt') throw new Error('Confirmed current receipt was not applied');
    return counts;
  }

  const lookup = decideWrite(policyInput(write, goalRevision));
  record(decisionLabel(lookup));
  if (lookup.action !== 'lookup') throw new Error('In-flight operation was not looked up');
  const found = lookupReport(rows, write.id);
  if (found.found && receiptMatches(write.id, write.revision, found.result)) {
    write.state = 'CONFIRMED';
    const applied = decideWrite(policyInput(write, goalRevision));
    record(decisionLabel(applied));
    if (applied.action !== 'apply_receipt') throw new Error('Looked-up current receipt was not applied');
    return counts;
  }
  write.state = 'UNKNOWN';
  const waiting = decideWrite(policyInput(write, goalRevision));
  record(decisionLabel(waiting));
  if (waiting.action !== 'wait_for_reconciliation') throw new Error('Unconfirmed in-flight write did not wait');
  counts.waitingForManualResolution = 1;
  return counts;
}

export async function runTrial(plan: FaultPlan, strategy: 'naive' | 'project'): Promise<TrialResult> {
  assertPlan(plan);
  return strategy === 'naive' ? runNaive(plan) : runProject(plan);
}

function addTrial(total: StrategyResult, trial: TrialResult): void {
  total.duplicateCommittedWrites += trial.duplicateCommittedWrites;
  total.staleApprovalWrites += trial.staleApprovalWrites;
  total.waitingForManualResolution += trial.waitingForManualResolution;
  total.committedWrites += trial.committedWrites;
}

async function runStrategy(strategy: 'naive' | 'project', plans: FaultPlan[]): Promise<StrategyResult> {
  const started = performance.now();
  const total: StrategyResult = {
    duplicateCommittedWrites: 0,
    staleApprovalWrites: 0,
    waitingForManualResolution: 0,
    committedWrites: 0,
    durationMs: 0,
  };
  for (const plan of plans) addTrial(total, await runTrial(plan, strategy));
  total.durationMs = Math.round(performance.now() - started);
  return total;
}

export async function runBenchmark(options: { runs: number; seed: number }): Promise<BenchmarkResult> {
  if (!Number.isSafeInteger(options.runs) || options.runs < 1 || options.runs > MAX_RUNS) {
    throw new Error(`--runs expects an integer from 1 to ${MAX_RUNS}`);
  }
  if (!Number.isSafeInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff) {
    throw new Error('--seed expects an integer from 0 to 4294967295');
  }
  const plans = drawPlans(options.runs, options.seed);
  // The first scripted call loads the token counter. Keep that outside both timers.
  await propose(GOAL_V1, 1);
  await propose(GOAL_V2, 2);
  const naive = await runStrategy('naive', plans);
  const project = await runStrategy('project', plans);
  return {
    runs: options.runs,
    seed: options.seed,
    model: 'scripted',
    node: process.version,
    plans,
    faults: summarizeFaults(plans),
    naive,
    project,
  };
}

function row(label: string, result: StrategyResult): string {
  return `| ${label} | ${result.duplicateCommittedWrites} | ${result.staleApprovalWrites} | ${result.waitingForManualResolution} | ${result.durationMs} ms |`;
}

export function formatBenchmark(result: BenchmarkResult): string {
  const faults = result.faults;
  return [
    `runs: ${result.runs}`,
    `seed: ${result.seed}`,
    `model: ${result.model}`,
    `node: ${result.node}`,
    'clock: 2026-11-27T00:00:00.000Z (fixed)',
    'layer: in-process approveOperation, decideWrite, scriptedModel, and the demo report row. Postgres, DBOS, and a worker process stay out of this command.',
    'time: sequential trials in this process, after one untimed scripted warm-up. This is not a throughput result.',
    '',
    'Write faults, one schedule for both strategies (these four sum to the run count):',
    `  response dropped after commit: ${faults.lostReceiptAfterCommit}`,
    `  restart after the publisher committed: ${faults.restartAfterCommit}`,
    `  restart before the publisher committed: ${faults.restartBeforeCommit}`,
    `  no write fault: ${faults.clean}`,
    `Goal revised while the proposal was waiting: ${faults.revisedWhileProposed}`,
    '',
    '| Strategy | Duplicate committed writes | Writes under a stale approval | Runs waiting for manual resolution | Time |',
    '| --- | ---: | ---: | ---: | ---: |',
    row('Naive: new POST on an uncertain outcome, original proposal kept after a revision', result.naive),
    row('Project: lookup of the in-flight id, approval bound to the goal revision', result.project),
    '',
    `Committed report rows: naive ${result.naive.committedWrites}, project ${result.project.committedWrites}.`,
  ].join('\n');
}

function parseArgs(argv: string[]): { runs: number; seed: number } {
  let runs = DEFAULT_RUNS;
  let seed = DEFAULT_SEED;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      console.log([
        'Usage: npm run bench:faults -- --runs 200 --seed 1',
        '',
        `--runs  Simulated runs. Default ${DEFAULT_RUNS}. Maximum ${MAX_RUNS}.`,
        `--seed  mulberry32 seed. Default ${DEFAULT_SEED}.`,
      ].join('\n'));
      process.exit(0);
    }
    if (arg !== '--runs' && arg !== '--seed') throw new Error(`Unknown argument ${arg}`);
    const raw = argv[index + 1];
    if (raw === undefined) throw new Error(`${arg} expects an integer`);
    if (!/^\d+$/.test(raw)) throw new Error(`${arg} expects an integer`);
    const parsed = Number(raw);
    index += 1;
    if (arg === '--runs') runs = parsed;
    else seed = parsed;
  }
  return { runs, seed };
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  return !!entry && resolve(entry) === fileURLToPath(import.meta.url);
}

if (isDirectRun()) {
  try {
    const result = await runBenchmark(parseArgs(process.argv.slice(2)));
    console.log(formatBenchmark(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Benchmark failed');
    process.exitCode = 1;
  }
}
