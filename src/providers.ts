import type { ModelReply, ToolCall } from './contracts.js';

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toolCall(id: string, name: string, args: unknown, ids: Set<string>): ToolCall {
  if (!id || ids.has(id) || !name) throw new Error('Invalid tool call');
  ids.add(id);
  return { id, name, arguments: args };
}

/** Map one Chat Completions response into a harness reply. Truncated output carries no calls. */
export function parseOpenAICompletion(body: unknown): ModelReply {
  const response = object(body);
  const choices = response?.choices;
  const choice = Array.isArray(choices) ? object(choices[0]) : undefined;
  if (!choice) throw new Error('OpenAI returned no completion choice');
  const message = object(choice.message);
  if (!message) throw new Error('OpenAI returned no assistant message');
  const text = typeof message.content === 'string' ? message.content : '';
  const usage = object(response?.usage);
  const promptTokens = usage?.prompt_tokens;
  const completionTokens = usage?.completion_tokens;
  const isCount = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const metadata = isCount(promptTokens) && isCount(completionTokens)
    ? { usage: { promptTokens, completionTokens } } : {};
  if (choice.finish_reason === 'length') return { stop: 'length', text, calls: [], ...metadata };
  if (choice.finish_reason === 'stop' && (message.tool_calls == null ||
    (Array.isArray(message.tool_calls) && !message.tool_calls.length))) {
    return { stop: 'final', text, calls: [], ...metadata };
  }
  if (choice.finish_reason !== 'tool_calls' || !Array.isArray(message.tool_calls) || !message.tool_calls.length) {
    throw new Error('OpenAI returned an unsupported completion outcome');
  }
  const ids = new Set<string>();
  const calls = message.tool_calls.map((raw: unknown) => {
    const call = object(raw);
    const fn = object(call?.function);
    if (call?.type !== 'function' || typeof call.id !== 'string' || typeof fn?.name !== 'string' || typeof fn.arguments !== 'string') {
      throw new Error('OpenAI returned an invalid tool call');
    }
    return toolCall(call.id, fn.name, parseJson(fn.arguments), ids);
  });
  return { stop: 'tools', text, calls, ...metadata };
}

/** Map one Anthropic Messages response. A max_tokens stop drops any partial tool use. */
export function parseAnthropicMessage(body: unknown): ModelReply {
  const message = object(body);
  if (!message || !Array.isArray(message.content)) throw new Error('Anthropic returned no message content');
  const text = message.content.filter(block => object(block)?.type === 'text')
    .map(block => object(block)?.text)
    .filter((part): part is string => typeof part === 'string')
    .join('');
  if (message.stop_reason === 'max_tokens') return { stop: 'length', text, calls: [] };
  const uses = message.content.filter(block => object(block)?.type === 'tool_use');
  if (message.stop_reason === 'end_turn' && !uses.length) return { stop: 'final', text, calls: [] };
  if (message.stop_reason !== 'tool_use' || !uses.length) throw new Error('Anthropic returned an unsupported message outcome');
  const ids = new Set<string>();
  const calls = uses.map(raw => {
    const block = object(raw);
    if (typeof block?.id !== 'string' || typeof block.name !== 'string' || !object(block.input)) {
      throw new Error('Anthropic returned an invalid tool use');
    }
    return toolCall(block.id, block.name, block.input, ids);
  });
  return { stop: 'tools', text, calls };
}
