// Stand-in for `agy acp` in tests: speaks just enough of the Agent Client Protocol (JSON-RPC over stdio).
// A prompt streams a thought and some text, runs one "execute" tool call that asks permission first, and ends
// the turn. A prompt containing "please fail" ends with an authentication error instead.
import { createInterface } from 'node:readline';

let nextId = 1000;
const configOptions = [
  { id: 'model', category: 'model', type: 'select', currentValue: 'neon', options: [{ value: 'neon', name: 'Gemini Neon' }, { value: 'flash', name: 'Gemini Flash' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];
const waiting = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const ask = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  send({ id, method, params });
});

async function prompt(params) {
  const { sessionId } = params;
  const text = params.prompt.find((b) => b.type === 'text')?.text ?? '';
  if (text.includes('please fail')) return { error: { code: -32000, message: 'Authentication required' } };
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } });
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me ' } });
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'check.' } });
  const toolCall = { toolCallId: 'call-1', title: 'Show the architecture', kind: 'execute', status: 'pending', rawInput: { command: 'uname -m' } };
  update(sessionId, { sessionUpdate: 'tool_call', ...toolCall });
  const answer = await ask('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 'call-1', title: 'Show the architecture' },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  });
  const allowed = answer.outcome?.outcome === 'selected' && answer.outcome.optionId !== 'no';
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-1',
    status: allowed ? 'completed' : 'failed',
    content: [{ type: 'content', content: { type: 'text', text: allowed ? 'aarch64' : 'rejected' } }],
  });
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: allowed ? 'It is aarch64.' : 'Not allowed.' } });
  return { result: { stopReason: 'end_turn' } };
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result);
    waiting.delete(msg.id);
    return;
  }
  const p = msg.params ?? {};
  switch (msg.method) {
    case 'initialize':
      return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }, authMethods: [] } });
    case 'session/new':
      return send({
        id: msg.id,
        result: {
          sessionId: 'acp-new-1',
          modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] },
          models: { currentModelId: 'neon-high', availableModels: [{ modelId: 'neon-high', name: 'Neon (High)' }] },
          configOptions,
        },
      });
    case 'session/set_config_option': {
      const option = configOptions.find((o) => o.id === p.configId);
      if (!option || !option.options.some((o) => o.value === p.value)) {
        return send({ id: msg.id, error: { code: -32602, message: `bad option ${p.configId}=${p.value}` } });
      }
      option.currentValue = p.value;
      return send({ id: msg.id, result: { configOptions } });
    }
    case 'session/list':
      return send({ id: msg.id, result: { sessions: [
        { sessionId: 'acp-old-1', cwd: p.cwd ?? '/tmp', title: 'Earlier chat', updatedAt: '2026-11-01T10:00:00Z' },
        { sessionId: 'acp-signin', cwd: '/root', title: 'code-android sign-in check: reply OK', updatedAt: '2026-11-02T10:00:00Z' },
      ] } });
    case 'session/load':
      update(p.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'What is 2+2?' } });
      update(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'It is 4.' } });
      return send({ id: msg.id, result: {} });
    case 'session/set_mode':
      return send({ id: msg.id, result: {} });
    case 'session/prompt': {
      const reply = await prompt(p);
      return send({ id: msg.id, ...reply });
    }
    case 'session/cancel':
      return undefined;
    default:
      return send({ id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } });
  }
});
