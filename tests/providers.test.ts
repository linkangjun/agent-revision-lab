import { describe, expect, it } from 'vitest';
import { parseAnthropicMessage, parseOpenAICompletion } from '../src/providers.js';

describe('provider parsers', () => {
  it('drops tool calls when either provider truncated the message', () => {
    expect(parseOpenAICompletion({ choices: [{ finish_reason: 'length', message: {
      content: 'partial', tool_calls: [{ id: 'x', type: 'function', function: { name: 'publish_report', arguments: '{' } }],
    } }] })).toEqual({ stop: 'length', text: 'partial', calls: [] });
    expect(parseAnthropicMessage({
      stop_reason: 'max_tokens',
      content: [{ type: 'text', text: 'partial' }, { type: 'tool_use', id: 'toolu_1', name: 'publish_report', input: { report: 'cut' } }],
    })).toEqual({ stop: 'length', text: 'partial', calls: [] });
  });

  it('keeps Anthropic tool_use input objects', () => {
    expect(parseAnthropicMessage({
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: 'Publishing.' },
        { type: 'tool_use', id: 'toolu_1', name: 'publish_report', input: { report: 'Stable v1 removed users.name [ev_users_name].' } },
      ],
    })).toEqual({
      stop: 'tools',
      text: 'Publishing.',
      calls: [{ id: 'toolu_1', name: 'publish_report', arguments: { report: 'Stable v1 removed users.name [ev_users_name].' } }],
    });
  });
});
