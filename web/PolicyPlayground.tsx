import { useMemo, useState } from 'react';
import {
  approveOperation,
  decideWrite,
  type BoundOperation,
  type OperationState,
  type WriteDecision,
} from '../src/policy';

const MATCHING_ARGS_HASH = 'report-hash';
const MUTATED_ARGS_HASH = 'mutated-hash';
const OPERATION_ID = 'report:r1';

const operationStates: OperationState[] = ['PROPOSED', 'APPROVED', 'IN_FLIGHT', 'UNKNOWN', 'CONFIRMED', 'ABANDONED'];
const revisions = [1, 2] as const;
const approvedUntilKinds = ['valid', 'expired', 'unreadable', 'null'] as const;

export type ApprovedUntilKind = typeof approvedUntilKinds[number];

export interface PlaygroundInputs {
  state: OperationState;
  goalRevision: 1 | 2;
  expectedRevision: 1 | 2;
  operationRevision: 1 | 2;
  argsMatch: boolean;
  approvedUntil: ApprovedUntilKind;
  lookupAvailable: boolean;
  terminal: boolean;
}

export const playgroundPresets: {
  id: string;
  title: string;
  inputs: PlaygroundInputs;
}[] = [
  {
    id: 'fresh-proposal',
    title: 'Fresh proposal',
    inputs: {
      state: 'PROPOSED', goalRevision: 1, expectedRevision: 1, operationRevision: 1,
      argsMatch: true, approvedUntil: 'valid', lookupAvailable: true, terminal: false,
    },
  },
  {
    id: 'stale-approval',
    title: 'Stale approval after revise',
    inputs: {
      state: 'APPROVED', goalRevision: 2, expectedRevision: 1, operationRevision: 1,
      argsMatch: true, approvedUntil: 'valid', lookupAvailable: true, terminal: false,
    },
  },
  {
    id: 'missing-receipt',
    title: 'Crash with missing receipt',
    inputs: {
      state: 'IN_FLIGHT', goalRevision: 2, expectedRevision: 2, operationRevision: 1,
      argsMatch: true, approvedUntil: 'valid', lookupAvailable: true, terminal: true,
    },
  },
  {
    id: 'no-lookup',
    title: 'Crash with no lookup',
    inputs: {
      state: 'IN_FLIGHT', goalRevision: 1, expectedRevision: 1, operationRevision: 1,
      argsMatch: true, approvedUntil: 'valid', lookupAvailable: false, terminal: false,
    },
  },
  {
    id: 'unreadable-expiry',
    title: 'Unreadable / expired approval',
    inputs: {
      state: 'APPROVED', goalRevision: 1, expectedRevision: 1, operationRevision: 1,
      argsMatch: true, approvedUntil: 'unreadable', lookupAvailable: true, terminal: false,
    },
  },
  {
    id: 'mutated-arguments',
    title: 'Mutated arguments',
    inputs: {
      state: 'APPROVED', goalRevision: 1, expectedRevision: 1, operationRevision: 1,
      argsMatch: false, approvedUntil: 'valid', lookupAvailable: true, terminal: false,
    },
  },
];

const approvedUntilLabels: Record<ApprovedUntilKind, string> = {
  valid: 'valid (+5m)',
  expired: 'expired (-1m)',
  unreadable: 'unreadable ("not-a-date")',
  null: 'null',
};

function approvedUntilValue(kind: ApprovedUntilKind, now: number): string | null {
  if (kind === 'valid') return new Date(now + 5 * 60_000).toISOString();
  if (kind === 'expired') return new Date(now - 60_000).toISOString();
  if (kind === 'unreadable') return 'not-a-date';
  return null;
}

export function evaluatePlayground(inputs: PlaygroundInputs, now: number) {
  const operation: BoundOperation = {
    id: OPERATION_ID,
    revision: inputs.operationRevision,
    argsHash: MATCHING_ARGS_HASH,
    state: inputs.state,
    approvedUntil: approvedUntilValue(inputs.approvedUntil, now),
  };
  const argsHash = inputs.argsMatch ? MATCHING_ARGS_HASH : MUTATED_ARGS_HASH;
  const approval = approveOperation({
    goalRevision: inputs.goalRevision,
    expectedRevision: inputs.expectedRevision,
    operation,
  });
  const decision = decideWrite({
    goalRevision: inputs.goalRevision,
    terminal: inputs.terminal,
    operation,
    argsHash,
    now,
    lookupAvailable: inputs.lookupAvailable,
  });
  return { operation, argsHash, approval, decision };
}

export function summarizePlayground(
  approval: ReturnType<typeof approveOperation>,
  decision: WriteDecision,
): { summary: string; mayDispatch: boolean } {
  const approvalText = approval.ok
    ? 'approveOperation accepts this proposal.'
    : `approveOperation refuses this proposal (${approval.reason}).`;
  switch (decision.action) {
    case 'wait_for_approval':
      return {
        mayDispatch: false,
        summary: `${approvalText} decideWrite waits for approval. The write is not dispatched.`,
      };
    case 'dispatch':
      return {
        mayDispatch: true,
        summary: `${approvalText} decideWrite returns dispatch. A host may send this write after recording IN_FLIGHT. This page does not send it.`,
      };
    case 'lookup':
      return {
        mayDispatch: false,
        summary: `${approvalText} The write is already in flight. decideWrite looks up the same operation and does not send it again.`,
      };
    case 'wait_for_reconciliation':
      return {
        mayDispatch: false,
        summary: decision.reason === 'no_lookup'
          ? `${approvalText} The write is in flight and lookup is unavailable. decideWrite waits for reconciliation and does not resend.`
          : `${approvalText} The outcome is unknown. decideWrite waits for reconciliation and does not resend.`,
      };
    case 'record_only':
      return {
        mayDispatch: false,
        summary: `${approvalText} A confirmed receipt belongs to a different goal revision. decideWrite records it and does not treat it as success for the current goal.`,
      };
    case 'apply_receipt':
      return {
        mayDispatch: false,
        summary: `${approvalText} A confirmed receipt matches the current goal revision. decideWrite applies that receipt. The write is not sent again.`,
      };
    case 'reject':
      return {
        mayDispatch: false,
        summary: `${approvalText} decideWrite rejects the write (${decision.reason}). The write is not dispatched.`,
      };
  }
}

export function playgroundSnippet(inputs: PlaygroundInputs, now: number): string {
  const { operation, argsHash } = evaluatePlayground(inputs, now);
  return `import { approveOperation, decideWrite, type BoundOperation } from './src/policy.ts';

const now = ${now};
const operation: BoundOperation = ${JSON.stringify(operation, null, 2)};

const approval = approveOperation({
  goalRevision: ${inputs.goalRevision},
  expectedRevision: ${inputs.expectedRevision},
  operation,
});

const decision = decideWrite({
  goalRevision: ${inputs.goalRevision},
  terminal: ${inputs.terminal},
  operation,
  argsHash: ${JSON.stringify(argsHash)},
  now,
  lookupAvailable: ${inputs.lookupAvailable},
});
`;
}

function sameInputs(left: PlaygroundInputs, right: PlaygroundInputs) {
  return left.state === right.state
    && left.goalRevision === right.goalRevision
    && left.expectedRevision === right.expectedRevision
    && left.operationRevision === right.operationRevision
    && left.argsMatch === right.argsMatch
    && left.approvedUntil === right.approvedUntil
    && left.lookupAvailable === right.lookupAvailable
    && left.terminal === right.terminal;
}

function RadioRow<T extends string | number>({
  name,
  value,
  options,
  onChange,
  format = String,
}: {
  name: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  format?: (value: T) => string;
}) {
  return <div className="playground-options">
    {options.map(option => {
      const id = `${name}-${option}`;
      return <label key={String(option)} className="playground-choice" htmlFor={id}>
        <input
          id={id}
          type="radio"
          name={name}
          value={String(option)}
          checked={value === option}
          onChange={() => onChange(option)}
        />
        {format(option)}
      </label>;
    })}
  </div>;
}

export function PolicyPlayground() {
  const [now] = useState(() => Date.now());
  const [inputs, setInputs] = useState<PlaygroundInputs>(playgroundPresets[0].inputs);
  const [copied, setCopied] = useState(false);
  const result = useMemo(() => evaluatePlayground(inputs, now), [inputs, now]);
  const { summary, mayDispatch } = summarizePlayground(result.approval, result.decision);
  const snippet = playgroundSnippet(inputs, now);
  const activePreset = playgroundPresets.find(preset => sameInputs(preset.inputs, inputs))?.id;

  function update<K extends keyof PlaygroundInputs>(key: K, value: PlaygroundInputs[K]) {
    setCopied(false);
    setInputs(current => ({ ...current, [key]: value }));
  }

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
    } catch {
      const block = document.getElementById('playground-snippet');
      if (block) {
        const range = document.createRange();
        range.selectNodeContents(block);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    }
  }

  return <>
    <a className="skip" href="#workspace">Skip to workspace</a>
    <header className="masthead">
      <div className="wordmark"><span className="mark" aria-hidden="true"><svg className="glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="3.5" r="1.5"/><path d="M4 5v6m8-6c0 4-8 2-8 6"/></svg></span><span>Agent Revision Lab</span></div>
      <span className="local-label"><span aria-hidden="true" />In-browser policy</span>
    </header>
    <main id="workspace" className="playground">
      <header className="playground-intro">
        <span className="eyebrow accent">POLICY HELPERS</span>
        <h1>Policy playground</h1>
        <p>This page runs the real in-memory helpers from <code>src/policy.ts</code> in the browser: <code>approveOperation</code> and <code>decideWrite</code>. It does not start Postgres or DBOS, call a model, or dispatch a write.</p>
      </header>

      <section className="playground-presets" aria-labelledby="playground-presets-heading">
        <h2 id="playground-presets-heading">Presets</h2>
        <div className="playground-preset-list">
          {playgroundPresets.map(preset => (
            <button
              key={preset.id}
              type="button"
              className="button outline"
              aria-current={activePreset === preset.id ? 'true' : undefined}
              onClick={() => { setCopied(false); setInputs(preset.inputs); }}
            >
              {preset.title}
            </button>
          ))}
        </div>
      </section>

      <div className="playground-layout">
        <form className="playground-controls" onSubmit={event => event.preventDefault()}>
          <fieldset>
            <legend>operation.state</legend>
            <RadioRow name="operation-state" value={inputs.state} options={operationStates} onChange={value => update('state', value)} />
          </fieldset>
          <fieldset>
            <legend>goalRevision</legend>
            <RadioRow name="goal-revision" value={inputs.goalRevision} options={revisions} onChange={value => update('goalRevision', value)} />
          </fieldset>
          <fieldset>
            <legend>expectedRevision</legend>
            <RadioRow name="expected-revision" value={inputs.expectedRevision} options={revisions} onChange={value => update('expectedRevision', value)} />
          </fieldset>
          <fieldset>
            <legend>operation.revision</legend>
            <RadioRow name="operation-revision" value={inputs.operationRevision} options={revisions} onChange={value => update('operationRevision', value)} />
          </fieldset>
          <fieldset>
            <legend>argsMatch</legend>
            <RadioRow
              name="args-match"
              value={inputs.argsMatch ? 'matching' : 'mutated'}
              options={['matching', 'mutated'] as const}
              onChange={value => update('argsMatch', value === 'matching')}
              format={value => value === 'matching' ? 'matching argsHash' : 'mutated argsHash'}
            />
          </fieldset>
          <fieldset>
            <legend>approvedUntil</legend>
            <RadioRow
              name="approved-until"
              value={inputs.approvedUntil}
              options={approvedUntilKinds}
              onChange={value => update('approvedUntil', value)}
              format={value => approvedUntilLabels[value]}
            />
          </fieldset>
          <fieldset>
            <legend>lookupAvailable and terminal</legend>
            <label className="check-label" htmlFor="lookup-available">
              <input
                id="lookup-available"
                type="checkbox"
                checked={inputs.lookupAvailable}
                onChange={event => update('lookupAvailable', event.target.checked)}
              />
              lookupAvailable
            </label>
            <label className="check-label" htmlFor="run-terminal">
              <input
                id="run-terminal"
                type="checkbox"
                checked={inputs.terminal}
                onChange={event => update('terminal', event.target.checked)}
              />
              terminal (run cancelled)
            </label>
          </fieldset>
        </form>

        <section className="playground-results" aria-live="polite">
          <h2>Live results</h2>
          <p className={mayDispatch ? 'playground-dispatch yes' : 'playground-dispatch no'}>
            {mayDispatch ? 'The write may be dispatched.' : 'The write may not be dispatched.'}
          </p>
          <p className="playground-summary">{summary}</p>
          <h3>approveOperation</h3>
          <pre className="data-block" aria-label="approveOperation result"><code>{JSON.stringify(result.approval, null, 2)}</code></pre>
          <h3>decideWrite</h3>
          <pre className="data-block" aria-label="decideWrite result"><code>{JSON.stringify(result.decision, null, 2)}</code></pre>
          <div className="playground-snippet-heading">
            <h3>TypeScript snippet</h3>
            <button type="button" className="button outline" onClick={() => void copySnippet()}>
              {copied ? 'Copied' : 'Copy snippet'}
            </button>
          </div>
          <pre className="data-block playground-snippet" id="playground-snippet"><code>{snippet}</code></pre>
        </section>
      </div>
    </main>
  </>;
}
