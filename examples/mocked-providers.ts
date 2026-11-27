/**
 * Tool calls from mocked OpenAI and Anthropic responses, then the same approval gate.
 * Run: npx tsx examples/mocked-providers.ts
 * No network. No API key. The scripted label is the model name printed below.
 */
import assert from 'node:assert/strict';
import { approveOperation, canonicalHash, parseAnthropicMessage, parseOpenAICompletion, validateCall, type ToolSpec } from '../src/index.js';

const publish: ToolSpec = {
  name: 'publish_report',
  description: 'Publish one cited report.',
  effect: 'write',
  parameters: {
    type: 'object',
    properties: { report: { type: 'string', minLength: 20 } },
    required: ['report'],
    additionalProperties: false,
  },
};
const report = 'Stable v1 removed users.name [ev_users_name].';

const openAI = parseOpenAICompletion({
  choices: [{
    finish_reason: 'tool_calls',
    message: {
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'publish_report', arguments: JSON.stringify({ report }) } }],
    },
  }],
});
const anthropic = parseAnthropicMessage({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', id: 'toolu_1', name: 'publish_report', input: { report } }],
});
const truncated = parseAnthropicMessage({
  stop_reason: 'max_tokens',
  content: [{ type: 'tool_use', id: 'toolu_cut', name: 'publish_report', input: { report: 'cut' } }],
});

assert.equal(openAI.stop, 'tools');
assert.equal(anthropic.stop, 'tools');
assert.deepEqual(truncated, { stop: 'length', text: '', calls: [] });
for (const call of [...openAI.calls, ...anthropic.calls]) {
  assert.deepEqual(validateCall(call, [publish]), { ok: true });
}

const argsHash = canonicalHash(openAI.calls[0].arguments);
const proposal = { id: 'report:r1', revision: 1, argsHash, state: 'PROPOSED' as const, approvedUntil: null };
assert.deepEqual(approveOperation({ goalRevision: 2, expectedRevision: 1, operation: proposal }), {
  ok: false, reason: 'stale_revision',
});

console.log('mocked providers: scripted fixtures, OpenAI and Anthropic tool calls validated, stale approval rejected');
