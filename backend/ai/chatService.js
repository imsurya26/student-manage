const defaultGroqClient = require('./groqClient');
const { buildSystemPrompt } = require('./systemPrompt');
const { TOOL_DEFINITIONS, executeStudentTool } = require('./studentTools');

const MAX_CONTEXT_MESSAGES = 10;
const MAX_USER_MESSAGE_CHARS = 1000;
const MAX_ASSISTANT_MESSAGE_CHARS = 2500;
const MAX_TOTAL_CONTEXT_CHARS = 12000;
const MAX_TOOL_ITERATIONS = 4;
// Includes headroom for reasoning tokens emitted by openai/gpt-oss-120b before final content.
const MAX_OUTPUT_TOKENS = 1000;

function makeAbortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

// Defense-in-depth sanitizer: enforces role allowlist (user/assistant only), per-message caps,
// last-10 window, and total character budget so client payloads cannot inject system/tool roles.
function sanitizeConversationMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) {
    return [];
  }

  const normalized = [];
  for (const entry of rawMessages) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      continue;
    }
    if (typeof entry.content !== 'string') {
      continue;
    }
    const maxLen =
      entry.role === 'user' ? MAX_USER_MESSAGE_CHARS : MAX_ASSISTANT_MESSAGE_CHARS;
    const trimmed = entry.content.trim().slice(0, maxLen);
    if (!trimmed) {
      continue;
    }
    normalized.push({ role: entry.role, content: trimmed });
  }

  const recent = normalized.slice(-MAX_CONTEXT_MESSAGES);
  const bounded = [];
  let totalChars = 0;

  // Walk backwards so the newest user message is always preserved within the budget.
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i];
    if (totalChars + msg.content.length > MAX_TOTAL_CONTEXT_CHARS) {
      break;
    }
    bounded.unshift(msg);
    totalChars += msg.content.length;
  }

  return bounded;
}

// Groq streams tool-call arguments across multiple chunks keyed by choice delta index.
function accumulateToolCallDeltas(toolCallMap, deltaToolCalls) {
  for (const tc of deltaToolCalls) {
    const index = Number.isInteger(tc?.index) ? tc.index : 0;
    if (!toolCallMap.has(index)) {
      toolCallMap.set(index, {
        id: '',
        type: 'function',
        function: {
          name: '',
          arguments: '',
        },
      });
    }

    const existing = toolCallMap.get(index);
    if (typeof tc?.id === 'string' && tc.id) {
      existing.id += tc.id;
    }
    if (typeof tc?.function?.name === 'string' && tc.function.name) {
      existing.function.name += tc.function.name;
    }
    if (typeof tc?.function?.arguments === 'string' && tc.function.arguments) {
      existing.function.arguments += tc.function.arguments;
    }
  }
}

function parseToolArguments(rawArgs) {
  const trimmed = typeof rawArgs === 'string' ? rawArgs.trim() : '';
  if (!trimmed) {
    return { ok: true, value: {} };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'Tool arguments were not valid JSON.' };
  }
}

// Orchestrates bounded streaming chat completions with deterministic read-only tool calls.
// Never logs prompts, student PII, tool results, or API keys.
// Accepts optional groqClientAdapter and toolExecutor for deterministic unit testing.
async function runChatStream({
  messages,
  user,
  accessToken,
  signal,
  emit,
  groqClientAdapter = defaultGroqClient,
  toolExecutor = executeStudentTool,
}) {
  const { createChatCompletion, callWithRetry, getConfiguredModel } = groqClientAdapter;
  const retrievedAt = new Date().toISOString();
  const safeEmit = typeof emit === 'function' ? emit : () => {};

  const conversation = [
    { role: 'system', content: buildSystemPrompt({ user, retrievedAt }) },
    ...sanitizeConversationMessages(messages),
  ];

  const toolsUsed = [];
  let toolRounds = 0;
  let emittedAnyText = false;

  safeEmit('status', { phase: 'thinking' });

  for (let round = 0; round <= MAX_TOOL_ITERATIONS; round += 1) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    // After MAX_TOOL_ITERATIONS rounds, disable tools so the model synthesizes a final answer.
    const allowTools = round < MAX_TOOL_ITERATIONS;

    const stream = await callWithRetry(
      () =>
        createChatCompletion({
          messages: conversation,
          tools: allowTools ? TOOL_DEFINITIONS : undefined,
          toolChoice: allowTools ? 'auto' : undefined,
          stream: true,
          maxTokens: MAX_OUTPUT_TOKENS,
          temperature: 0.1,
          signal,
        }),
      { signal }
    );

    const toolCallMap = new Map();
    let assistantText = '';

    for await (const chunk of stream) {
      if (signal?.aborted) {
        if (typeof stream?.controller?.abort === 'function') {
          stream.controller.abort();
        }
        throw makeAbortError();
      }

      const delta = chunk?.choices?.[0]?.delta;
      if (!delta) {
        continue;
      }

      // Intentionally ignore delta.reasoning so internal reasoning tokens are never streamed.
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        assistantText += delta.content;
        emittedAnyText = true;
        safeEmit('delta', { text: delta.content });
      }

      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
        accumulateToolCallDeltas(toolCallMap, delta.tool_calls);
      }
    }

    const toolCalls = Array.from(toolCallMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, call], idx) => ({
        id: call.id || `call_${round}_${idx}`,
        type: 'function',
        function: {
          name: call.function.name,
          arguments: call.function.arguments,
        },
      }));

    if (!allowTools || toolCalls.length === 0) {
      if (!emittedAnyText) {
        safeEmit('delta', {
          text: 'No response was generated. Please try rephrasing your question.',
        });
      }

      safeEmit('meta', {
        model: getConfiguredModel(),
        retrieved_at: retrievedAt,
        tools_used: toolsUsed,
        tool_rounds: toolRounds,
      });
      safeEmit('done', {});
      return { toolsUsed, toolRounds, retrievedAt };
    }

    toolRounds += 1;
    conversation.push({
      role: 'assistant',
      content: assistantText || null,
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      if (signal?.aborted) {
        throw makeAbortError();
      }

      const toolName = call.function.name;
      safeEmit('tool', { name: toolName, status: 'running' });

      const parsedArgs = parseToolArguments(call.function.arguments);
      let result;

      if (!parsedArgs.ok) {
        result = {
          status: 'invalid_arguments',
          message: parsedArgs.error,
        };
      } else {
        result = await toolExecutor({
          name: toolName,
          rawArguments: parsedArgs.value,
          user,
          accessToken,
          signal,
        });
      }

      if (!toolsUsed.includes(toolName)) {
        toolsUsed.push(toolName);
      }

      // Emit only tool name and status — never raw arguments or student PII.
      safeEmit('tool', { name: toolName, status: result?.status || 'ok' });

      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        name: toolName,
        content: JSON.stringify(result),
      });
    }

    safeEmit('status', { phase: 'generating' });
  }

  safeEmit('meta', {
    model: getConfiguredModel(),
    retrieved_at: retrievedAt,
    tools_used: toolsUsed,
    tool_rounds: toolRounds,
  });
  safeEmit('done', {});
  return { toolsUsed, toolRounds, retrievedAt };
}

module.exports = {
  MAX_CONTEXT_MESSAGES,
  MAX_USER_MESSAGE_CHARS,
  MAX_ASSISTANT_MESSAGE_CHARS,
  MAX_TOTAL_CONTEXT_CHARS,
  MAX_TOOL_ITERATIONS,
  MAX_OUTPUT_TOKENS,
  sanitizeConversationMessages,
  accumulateToolCallDeltas,
  parseToolArguments,
  runChatStream,
};
