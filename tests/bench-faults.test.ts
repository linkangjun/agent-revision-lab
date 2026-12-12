import { describe, expect, it } from 'vitest';
import {
  commitReport, formatBenchmark, lookupReport, runBenchmark, runTrial, type FaultPlan, type TrialResult,
} from '../scripts/bench-faults.js';

function plan(overrides: Partial<FaultPlan> = {}): FaultPlan {
  return {
    runId: 'run-1',
    reviseWhileProposed: false,
    restartMidWrite: false,
    committedBeforeRestart: false,
    dropResponseAfterCommit: false,
    ...overrides,
  };
}

function counts(trial: TrialResult) {
  return {
    duplicateCommittedWrites: trial.duplicateCommittedWrites,
    staleApprovalWrites: trial.staleApprovalWrites,
    waitingForManualResolution: trial.waitingForManualResolution,
    committedWrites: trial.committedWrites,
  };
}

describe('report fixture', () => {
  it('inserts one row per operation id and rejects a different args hash', () => {
    const rows = new Map();
    const row = { operationId: 'op-1', runId: 'run-1', revision: 1, argsHash: 'hash-a', report: 'report' };
    expect(commitReport(rows, row).inserted).toBe(true);
    expect(commitReport(rows, row).inserted).toBe(false);
    expect(rows.size).toBe(1);
    expect(() => commitReport(rows, { ...row, argsHash: 'hash-b' })).toThrow(/different arguments/);
    expect(lookupReport(rows, 'missing')).toEqual({ found: false });
    expect(lookupReport(rows, 'op-1')).toEqual({
      found: true,
      result: { ok: true, reportId: 'op-1', revision: 1 },
    });
  });
});

describe('fault trials', () => {
  const cases: Array<{ name: string; plan: FaultPlan; naive: Omit<TrialResult, 'decisions'>; project: Omit<TrialResult, 'decisions'>; decisions: string[] }> = [
    {
      name: 'clean',
      plan: plan(),
      naive: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:ok', 'write:dispatch', 'write:apply_receipt'],
    },
    {
      name: 'goal revised while the proposal is waiting',
      plan: plan({ reviseWhileProposed: true }),
      naive: { duplicateCommittedWrites: 0, staleApprovalWrites: 1, waitingForManualResolution: 0, committedWrites: 1 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:stale_revision', 'approval:stale_operation', 'write:reject:abandoned', 'approval:ok', 'write:dispatch', 'write:apply_receipt'],
    },
    {
      name: 'response dropped after commit',
      plan: plan({ dropResponseAfterCommit: true }),
      naive: { duplicateCommittedWrites: 1, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 2 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:ok', 'write:dispatch', 'write:lookup', 'write:apply_receipt'],
    },
    {
      name: 'restart after the publisher committed',
      plan: plan({ restartMidWrite: true, committedBeforeRestart: true }),
      naive: { duplicateCommittedWrites: 1, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 2 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:ok', 'write:dispatch', 'write:lookup', 'write:apply_receipt'],
    },
    {
      name: 'restart before the publisher committed',
      plan: plan({ restartMidWrite: true, committedBeforeRestart: false }),
      naive: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 1, committedWrites: 0 },
      decisions: ['approval:ok', 'write:dispatch', 'write:lookup', 'write:wait_for_reconciliation:unknown'],
    },
    {
      name: 'revision plus a dropped response',
      plan: plan({ reviseWhileProposed: true, dropResponseAfterCommit: true }),
      naive: { duplicateCommittedWrites: 1, staleApprovalWrites: 2, waitingForManualResolution: 0, committedWrites: 2 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:stale_revision', 'approval:stale_operation', 'write:reject:abandoned', 'approval:ok', 'write:dispatch', 'write:lookup', 'write:apply_receipt'],
    },
    {
      name: 'revision plus a restart before commit',
      plan: plan({ reviseWhileProposed: true, restartMidWrite: true }),
      naive: { duplicateCommittedWrites: 0, staleApprovalWrites: 1, waitingForManualResolution: 0, committedWrites: 1 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 1, committedWrites: 0 },
      decisions: ['approval:stale_revision', 'approval:stale_operation', 'write:reject:abandoned', 'approval:ok', 'write:dispatch', 'write:lookup', 'write:wait_for_reconciliation:unknown'],
    },
    {
      name: 'revision plus a restart after commit',
      plan: plan({ reviseWhileProposed: true, restartMidWrite: true, committedBeforeRestart: true }),
      naive: { duplicateCommittedWrites: 1, staleApprovalWrites: 2, waitingForManualResolution: 0, committedWrites: 2 },
      project: { duplicateCommittedWrites: 0, staleApprovalWrites: 0, waitingForManualResolution: 0, committedWrites: 1 },
      decisions: ['approval:stale_revision', 'approval:stale_operation', 'write:reject:abandoned', 'approval:ok', 'write:dispatch', 'write:lookup', 'write:apply_receipt'],
    },
  ];

  it.each(cases)('$name', async ({ plan: fault, naive, project, decisions }) => {
    const baseline = await runTrial(fault, 'naive');
    const actual = await runTrial(fault, 'project');
    expect(counts(baseline)).toEqual(naive);
    expect(baseline.decisions).toEqual([]);
    expect(counts(actual)).toEqual(project);
    expect(actual.decisions).toEqual(decisions);
  });

  it('rejects a plan that drops the response and restarts', async () => {
    await expect(runTrial(plan({ restartMidWrite: true, dropResponseAfterCommit: true }), 'project')).rejects.toThrow(/dropResponseAfterCommit/);
  });
});

describe('seeded benchmark', () => {
  it('matches the per-fault totals and repeats for the same seed', async () => {
    const first = await runBenchmark({ runs: 24, seed: 1 });
    const second = await runBenchmark({ runs: 24, seed: 1 });
    expect(first.faults).toEqual(second.faults);
    expect(first.plans).toEqual(second.plans);
    const writeFaults = first.faults.lostReceiptAfterCommit
      + first.faults.restartAfterCommit
      + first.faults.restartBeforeCommit
      + first.faults.clean;
    expect(writeFaults).toBe(first.runs);

    let duplicate = 0;
    let stale = 0;
    let committed = 0;
    let projectWaiting = 0;
    let projectCommitted = 0;
    for (const fault of first.plans) {
      const retry = fault.dropResponseAfterCommit || (fault.restartMidWrite && fault.committedBeforeRestart);
      const writes = retry ? 2 : 1;
      committed += writes;
      if (retry) duplicate += 1;
      if (fault.reviseWhileProposed) stale += writes;
      if (fault.restartMidWrite && !fault.committedBeforeRestart) projectWaiting += 1;
      else projectCommitted += 1;
    }
    expect(first.naive).toMatchObject({
      duplicateCommittedWrites: duplicate,
      staleApprovalWrites: stale,
      waitingForManualResolution: 0,
      committedWrites: committed,
    });
    expect(first.project).toMatchObject({
      duplicateCommittedWrites: 0,
      staleApprovalWrites: 0,
      waitingForManualResolution: projectWaiting,
      committedWrites: projectCommitted,
    });
    expect(first.naive.durationMs).toBeGreaterThanOrEqual(0);
    expect(first.project.durationMs).toBeGreaterThanOrEqual(0);
    expect(second.naive.duplicateCommittedWrites).toBe(first.naive.duplicateCommittedWrites);
    expect(second.project.waitingForManualResolution).toBe(first.project.waitingForManualResolution);

    const printed = formatBenchmark(first);
    expect(printed).toContain(`| ${first.naive.duplicateCommittedWrites} | ${first.naive.staleApprovalWrites} |`);
    expect(printed).toContain(`Committed report rows: naive ${first.naive.committedWrites}, project ${first.project.committedWrites}.`);
    expect(printed).toContain('Postgres, DBOS, and a worker process stay out of this command.');
  });
});
