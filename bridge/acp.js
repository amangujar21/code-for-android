// Antigravity CLI sessions, driven over the Agent Client Protocol (`agy acp`: JSON-RPC 2.0, one message per
// line on stdio). AcpSession has the same surface as LiveSession, and translates ACP's session updates into
// the Agent SDK message shapes the app already renders (stream events, assistant messages with text, thinking
// and tool_use blocks, user messages with tool_result blocks, a result at the end of a turn).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, statSync, renameSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_BUFFERED_EVENTS = 4000;
/** The app signs in to Antigravity by running this prompt; the conversation it leaves is not the user's. */
export const SIGN_IN_PROMPT = 'code-android sign-in check: reply OK';
const PROTOCOL_VERSION = 1;
/** First line of every tools/gemini-write.mjs prompt; those one-shot conversations are not the user's either. */
export const WRITER_PROMPT_MARKER = 'code-android gemini-write request';
/** The empty folder gemini-write's conversations run in. */
export const writerCwd = () => process.env.GEMINI_WRITER_CWD || path.join(os.homedir(), '.cache', 'gemini-write');

/** One `agy acp` process, shared by every Antigravity session. Started on first use, restarted after it exits. */
export class AcpClient {
  #proc = null;
  #ready = null;
  #nextId = 1;
  #pending = new Map();
  #buffer = '';
  /** sessionId -> handler for that session's notifications and requests. */
  sessions = new Map();
  initResult = null;

  constructor({ command = 'agy', args = ['acp'], cwd, env = process.env, tracePath = null } = {}) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.tracePath = tracePath;
  }

  #trace(direction, line) {
    if (!this.tracePath) return;
    try {
      if (statSync(this.tracePath, { throwIfNoEntry: false })?.size > 2_000_000) renameSync(this.tracePath, `${this.tracePath}.1`);
      appendFileSync(this.tracePath, `${new Date().toISOString()} ${direction} ${line.slice(0, 4000)}\n`);
    } catch {
      // tracing is best effort
    }
  }

  start() {
    if (this.#ready) return this.#ready;
    this.#ready = new Promise((resolve, reject) => {
      const proc = spawn(this.command, this.args, { cwd: this.cwd, env: this.env, stdio: ['pipe', 'pipe', 'pipe'] });
      this.#proc = proc;
      proc.on('error', (err) => {
        this.#reset(err);
        reject(new Error(`Could not start Antigravity: ${err.message}`));
      });
      proc.on('exit', (code, signal) => this.#reset(new Error(`Antigravity exited (${signal ?? code})`)));
      proc.stderr.on('data', (d) => {
        this.#trace('stderr', String(d));
        process.stderr.write(`[agy] ${d}`);
      });
      proc.stdout.on('data', (chunk) => this.#onData(chunk));
      this.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        // The agent does its own file and terminal work inside the rootfs; the app has nothing to add.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'code-android-bridge', version: '1' },
      }).then((result) => {
        this.initResult = result;
        resolve(result);
      }, reject);
    });
    this.#ready.catch(() => {});
    return this.#ready;
  }

  #reset(err) {
    if (!this.#proc) return;
    this.#proc = null;
    this.#ready = null;
    for (const { reject } of this.#pending.values()) reject(err);
    this.#pending.clear();
    for (const handler of this.sessions.values()) handler.onAgentExit?.(err);
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let newline;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      this.#trace('<-', line);
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue; // not JSON-RPC (a stray log line)
      }
      this.#onMessage(msg);
    }
  }

  #onMessage(msg) {
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message ?? 'Antigravity reported an error');
        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    const sessionId = msg.params?.sessionId;
    const handler = sessionId ? this.sessions.get(sessionId) : null;
    if (msg.id !== undefined) {
      // A request from the agent.
      if (msg.method === 'session/request_permission' && handler) {
        handler.onPermissionRequest(msg.params).then(
          (result) => this.#send({ jsonrpc: '2.0', id: msg.id, result }),
          (err) => this.#send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(err?.message ?? err) } }),
        );
      } else {
        this.#send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not supported: ${msg.method}` } });
      }
      return;
    }
    if (msg.method === 'session/update' && handler) handler.onUpdate(msg.params.update ?? {});
  }

  #send(msg) {
    const line = JSON.stringify(msg);
    this.#trace('->', line);
    this.#proc?.stdin.write(`${line}\n`);
  }

  request(method, params) {
    if (!this.#proc) return Promise.reject(new Error('Antigravity is not running'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) {
    this.#send({ jsonrpc: '2.0', method, params });
  }

  async call(method, params) {
    await this.start();
    return this.request(method, params);
  }

  get supportsList() {
    return Boolean(this.initResult?.agentCapabilities?.sessionCapabilities?.list);
  }

  /** Sessions Antigravity has stored, as rows for sessions.list. */
  async listSessions({ cwd } = {}) {
    await this.start();
    if (!this.supportsList) return [];
    const rows = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const result = await this.request('session/list', { ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) });
      for (const s of result?.sessions ?? []) {
        // Also the prompt the first 0.7.0 build used.
        if (s.title === SIGN_IN_PROMPT || s.title === 'Reply with just: signed in') continue;
        if (s.title?.startsWith(WRITER_PROMPT_MARKER) || (s.cwd && s.cwd === writerCwd())) continue;
        rows.push({
          sessionId: s.sessionId,
          summary: s.title || 'Antigravity session',
          lastModified: s.updatedAt ? Date.parse(s.updatedAt) || Number(s.updatedAt) : Date.now(),
          cwd: s.cwd ?? null,
        });
      }
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    return rows;
  }

  stop() {
    this.#proc?.kill();
  }
}

/** Text of an ACP content block, or of a tool call's content list. */
function contentText(content) {
  if (!content) return '';
  if (Array.isArray(content)) return content.map(contentText).filter(Boolean).join('\n');
  if (content.type === 'text') return content.text ?? '';
  if (content.type === 'content') return contentText(content.content);
  if (content.type === 'diff') return `${content.path ?? ''} changed`;
  if (content.type === 'resource') return content.resource?.text ?? '';
  if (content.type === 'resource_link') return content.uri ?? '';
  return '';
}

/** An ACP tool call as an Agent SDK tool_use block, using the tool names the app's tool cards know. */
export function toolUseBlock(call) {
  const raw = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  const title = call.title ?? '';
  const diff = (call.content ?? []).find((c) => c?.type === 'diff');
  const location = call.locations?.[0]?.path;
  let name;
  let input;
  switch (call.kind) {
    case 'execute':
      name = 'Bash';
      input = { command: raw.command ?? raw.CommandLine ?? raw.cmd ?? title, description: title };
      break;
    case 'edit':
      if (diff && diff.oldText == null) {
        name = 'Write';
        input = { file_path: diff.path, content: diff.newText ?? '' };
      } else if (diff) {
        name = 'Edit';
        input = { file_path: diff.path, old_string: diff.oldText ?? '', new_string: diff.newText ?? '' };
      } else {
        name = 'Edit';
        input = { file_path: location ?? raw.path ?? raw.file_path ?? title };
      }
      break;
    case 'read':
      name = 'Read';
      input = { file_path: location ?? raw.path ?? raw.file_path ?? title };
      break;
    case 'search':
      name = 'Grep';
      input = { pattern: raw.pattern ?? raw.query ?? title };
      break;
    case 'fetch':
      name = 'WebFetch';
      input = { url: raw.url ?? title };
      break;
    default:
      name = title || call.kind || 'Tool';
      input = Object.keys(raw).length ? raw : {};
  }
  return { type: 'tool_use', id: call.toolCallId, name, input };
}

/**
 * Turns ACP session updates into Agent SDK messages. [sink] receives each message; with [streaming] it also
 * receives stream_event deltas while a message is being written (left out when replaying history).
 */
export class AcpTranslator {
  #segment = null; // assistant text/thinking being streamed: { uuid, blocks: [{ type, text }] }
  #userText = null; // user message being replayed by session/load
  #tools = new Map(); // toolCallId -> merged tool call

  constructor({ sessionId, sink, streaming }) {
    this.sessionId = sessionId;
    this.sink = sink;
    this.streaming = streaming;
    this.commands = [];
    this.mode = null;
  }

  update(u) {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        return this.#chunk('text', contentText(u.content));
      case 'agent_thought_chunk':
        return this.#chunk('thinking', contentText(u.content));
      case 'user_message_chunk': {
        this.flush();
        this.#userText = (this.#userText ?? '') + contentText(u.content);
        return;
      }
      case 'tool_call': {
        this.flush();
        const call = { ...(this.#tools.get(u.toolCallId) ?? {}), ...u };
        this.#tools.set(u.toolCallId, call);
        this.#announce(call);
        if (u.status === 'completed' || u.status === 'failed') this.#toolResult(call);
        return;
      }
      case 'tool_call_update': {
        this.flush();
        const call = { ...(this.#tools.get(u.toolCallId) ?? { toolCallId: u.toolCallId }) };
        for (const [k, v] of Object.entries(u)) if (v !== undefined && v !== null && k !== 'sessionUpdate') call[k] = v;
        this.#tools.set(u.toolCallId, call);
        // An update for a call this side never saw (after a reconnect, say) still gets a card.
        this.#announce(call);
        if (call.status === 'completed' || call.status === 'failed') this.#toolResult(call);
        return;
      }
      case 'available_commands_update':
        this.commands = (u.availableCommands ?? []).map((c) => ({
          name: c.name,
          description: c.description ?? '',
          argumentHint: c.input?.hint ?? '',
        }));
        return;
      case 'current_mode_update':
        this.mode = u.currentModeId ?? this.mode;
        return;
      default:
        // plan and anything newer: nothing the app renders yet.
        return;
    }
  }

  #announce(call) {
    if (call.announced) return;
    call.announced = true;
    this.#emit({
      type: 'assistant',
      uuid: `acp-tool-${call.toolCallId}`,
      parent_tool_use_id: null,
      session_id: this.sessionId,
      message: { role: 'assistant', content: [toolUseBlock(call)] },
    });
  }

  /** What is known about a tool call so far, merged from its updates. */
  toolCall(toolCallId) {
    return this.#tools.get(toolCallId) ?? {};
  }

  #toolResult(call) {
    if (call.resultSent) return;
    call.resultSent = true;
    let text = contentText(call.content);
    if (!text && call.rawOutput !== undefined) text = typeof call.rawOutput === 'string' ? call.rawOutput : JSON.stringify(call.rawOutput);
    this.#emit({
      type: 'user',
      parent_tool_use_id: null,
      session_id: this.sessionId,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: call.toolCallId, content: text, is_error: call.status === 'failed' }],
      },
    });
  }

  #chunk(type, text) {
    if (!text) return;
    this.#flushUser();
    if (!this.#segment) {
      this.#segment = { uuid: `acp-${randomUUID()}`, blocks: [] };
      if (this.streaming) this.#stream({ type: 'message_start' });
    }
    const blocks = this.#segment.blocks;
    let index = blocks.length - 1;
    if (index < 0 || blocks[index].type !== type) {
      blocks.push({ type, text: '' });
      index = blocks.length - 1;
      if (this.streaming) {
        this.#stream({ type: 'content_block_start', index, content_block: type === 'text' ? { type, text: '' } : { type, thinking: '' } });
      }
    }
    blocks[index].text += text;
    if (this.streaming) {
      this.#stream({
        type: 'content_block_delta',
        index,
        delta: type === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text },
      });
    }
  }

  #stream(event) {
    this.sink({ type: 'stream_event', parent_tool_use_id: null, session_id: this.sessionId, event });
  }

  #flushUser() {
    if (this.#userText == null) return;
    const text = this.#userText;
    this.#userText = null;
    if (text.trim()) {
      this.#emit({ type: 'user', uuid: `acp-user-${randomUUID()}`, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'text', text }] } });
    }
  }

  /** Ends the message being streamed, emitting it whole. */
  flush() {
    this.#flushUser();
    const segment = this.#segment;
    this.#segment = null;
    if (!segment?.blocks.length) return;
    this.#emit({
      type: 'assistant',
      uuid: segment.uuid,
      parent_tool_use_id: null,
      session_id: this.sessionId,
      message: {
        role: 'assistant',
        content: segment.blocks.map((b) => (b.type === 'text' ? { type: 'text', text: b.text } : { type: 'thinking', thinking: b.text })),
      },
    });
  }

  #emit(message) {
    this.sink(message);
  }
}

const APP_MODES = {
  default: ['default', 'ask', 'normal'],
  acceptEdits: ['accept-edits', 'acceptEdits', 'accept_edits'],
  plan: ['plan'],
  bypassPermissions: ['auto', 'yolo', 'bypass'],
};

/** An Antigravity conversation with the same surface as LiveSession (see session.js). */
export class AcpSession {
  agent = 'antigravity';

  constructor({ id, cwd, resume, model, effort, client, uploadsDir, onClosed, onState }) {
    this.id = id;
    this.epoch = randomUUID();
    this.cwd = cwd;
    this.model = null;
    this.mode = 'default';
    this.effort = null;
    this.state = 'idle';
    this.lastActivity = Date.now();
    this.subscribers = new Set();
    this.pendingPermissions = new Map();
    this.events = [];
    this.seq = 0;
    this.evictedThrough = 0;
    this.history = [];
    this.closed = false;
    this.client = client;
    this.uploadsDir = uploadsDir;
    this.onClosed = onClosed;
    this.onState = onState;
    this.availableModes = [];
    /** Models in the app's ModelInfo shape; thinking levels are offered as effort levels. */
    this.models = [];
    this.configOptions = [];
    this.requested = { model: model ?? null, effort: effort ?? null };
    this.translator = new AcpTranslator({ sessionId: id, sink: (m) => this.#onMessage(m), streaming: true });
    this.query = {
      getContextUsage: async () => {
        throw new Error('Context usage is not available for Antigravity sessions');
      },
      mcpServerStatus: async () => [],
      supportedCommands: async () => this.translator.commands,
    };
    this.ready = this.#open(resume);
    this.ready.catch(() => {});
  }

  /** Starts a new ACP session, or loads [id]'s, collecting its replayed messages as history. */
  async #open(resume) {
    await this.client.start();
    if (resume) {
      const history = [];
      const loader = new AcpTranslator({ sessionId: this.id, sink: (m) => { if (m.type !== 'stream_event') history.push(m); }, streaming: false });
      this.client.sessions.set(this.id, { onUpdate: (u) => loader.update(u), onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }) });
      const result = await this.client.request('session/load', { sessionId: this.id, cwd: this.cwd, mcpServers: [] });
      loader.flush();
      this.history = history;
      this.translator.commands = loader.commands;
      this.#applyModes(result?.modes);
      this.#applyModels(result);
    } else {
      const result = await this.client.request('session/new', { cwd: this.cwd, mcpServers: [] });
      // Antigravity picks the id; the bridge follows it.
      this.id = result.sessionId;
      this.translator.sessionId = this.id;
      this.#applyModes(result?.modes);
      this.#applyModels(result);
      // The model and thinking level last picked for Antigravity, when they still exist.
      const { model, effort } = this.requested;
      if (model && model !== this.model && this.models.some((m) => m.value === model)) await this.#setModel(model).catch(() => {});
      if (effort && effort !== this.effort && this.#effortOption()?.options?.some((o) => o.value === effort)) {
        await this.#setConfig(this.#effortOption().id, effort).catch(() => {});
      }
    }
    this.client.sessions.set(this.id, {
      onUpdate: (u) => {
        this.lastActivity = Date.now();
        this.translator.update(u);
        if (u.sessionUpdate === 'current_mode_update') {
          this.mode = this.#appMode(u.currentModeId);
          this.#emitSettings();
        }
        if (u.sessionUpdate === 'config_option_update' || u.sessionUpdate === 'current_model_update') {
          this.#applyModels(u);
          this.#emitSettings();
        }
      },
      onPermissionRequest: (params) => this.#askPermission(params),
      onAgentExit: (err) => {
        this.#emit({ type: 'error', message: String(err?.message ?? err) });
        this.close();
      },
    });
  }

  #modelOption() {
    return this.configOptions.find((o) => o.category === 'model' || o.id === 'model');
  }

  #effortOption() {
    return this.configOptions.find((o) => o.category === 'thought_level' || o.id === 'thought_level');
  }

  /**
   * Reads models from a session/new or session/load result, or an update. Antigravity reports them twice:
   * as config options (base model plus a separate thinking level) and as a flat list of model+level
   * combinations. The config options match the app's model and effort pickers, so they win.
   */
  #applyModels(source) {
    if (Array.isArray(source?.configOptions)) this.configOptions = source.configOptions;
    const modelOption = this.#modelOption();
    const effortOption = this.#effortOption();
    if (modelOption?.options?.length) {
      const levels = (effortOption?.options ?? []).map((o) => o.value);
      this.models = modelOption.options.map((o) => ({
        value: o.value,
        displayName: o.name ?? o.value,
        description: o.description ?? '',
        supportedEffortLevels: levels,
      }));
      this.model = modelOption.currentValue ?? this.model;
      this.effort = effortOption?.currentValue ?? this.effort;
      this.flatModels = false;
    } else if (source?.models?.availableModels?.length) {
      this.models = source.models.availableModels.map((m) => ({
        value: m.modelId, displayName: m.name ?? m.modelId, description: m.description ?? '', supportedEffortLevels: [],
      }));
      this.model = source.models.currentModelId ?? this.model;
      this.flatModels = true;
    } else if (source?.currentModelId) {
      this.model = source.currentModelId;
    }
  }

  async #setConfig(configId, value) {
    const result = await this.client.request('session/set_config_option', { sessionId: this.id, configId, value });
    if (Array.isArray(result?.configOptions)) this.#applyModels(result);
    else {
      const option = this.configOptions.find((o) => o.id === configId);
      if (option) option.currentValue = value;
      this.#applyModels({ configOptions: this.configOptions });
    }
  }

  async #setModel(model) {
    if (this.flatModels) {
      await this.client.request('session/set_model', { sessionId: this.id, modelId: model });
      this.model = model;
    } else {
      const option = this.#modelOption();
      if (!option) throw new Error('Antigravity offers no models to choose from');
      await this.#setConfig(option.id, model);
    }
  }

  #applyModes(modes) {
    this.availableModes = modes?.availableModes ?? [];
    if (modes?.currentModeId) this.mode = this.#appMode(modes.currentModeId);
  }

  #appMode(agentMode) {
    for (const [app, names] of Object.entries(APP_MODES)) if (names.includes(agentMode)) return app;
    return 'default';
  }

  #onMessage(message) {
    if (message.type === 'assistant') {
      this.events = this.events.filter((e) => !(e.event.type === 'sdk' && e.event.message.type === 'stream_event'));
    }
    this.#emit({ type: 'sdk', message });
  }

  #emit(event) {
    const entry = { seq: ++this.seq, event };
    this.events.push(entry);
    if (this.events.length > MAX_BUFFERED_EVENTS) {
      const evicted = this.events.splice(0, this.events.length - MAX_BUFFERED_EVENTS);
      this.evictedThrough = evicted[evicted.length - 1].seq;
    }
    for (const send of this.subscribers) send(this.id, entry);
  }

  #setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.#emitSettings();
    this.onState?.(this);
  }

  #emitSettings() {
    this.#emit({ type: 'state', state: this.state, model: this.model, mode: this.mode, effort: this.effort });
  }

  #askPermission(params) {
    const call = params.toolCall ?? {};
    const options = params.options ?? [];
    const requestId = call.toolCallId ?? randomUUID();
    // The request may carry only part of the call; what its updates said fills in the rest.
    const block = toolUseBlock({ ...this.translator.toolCall(call.toolCallId), ...call });
    return new Promise((resolve) => {
      const settle = (decision) => {
        if (!this.pendingPermissions.delete(requestId)) return;
        const pick = (kinds) => options.find((o) => kinds.includes(o.kind));
        const option = decision === 'allow_always' ? pick(['allow_always', 'allow_once'])
          : decision === 'allow' ? pick(['allow_once', 'allow_always'])
          : decision === 'deny' ? pick(['reject_once', 'reject_always']) : null;
        this.#emit({ type: 'permission.resolved', requestId, behavior: decision === 'deny' || !option ? 'deny' : 'allow' });
        this.#setState('running');
        resolve(option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } });
      };
      this.pendingPermissions.set(requestId, { settle });
      this.#emit({
        type: 'permission.request',
        requestId,
        toolName: block.name,
        input: block.input,
        // The app offers "always allow" when there is something to remember.
        suggestions: options.some((o) => o.kind === 'allow_always') ? [{ type: 'acp', behavior: 'allow' }] : [],
        blockedPath: null,
        decisionReason: null,
        agentId: null,
      });
      this.#setState('waiting_permission');
    });
  }

  resolvePermission(requestId, decision) {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return false;
    pending.settle(decision);
    return true;
  }

  async sendUserMessage({ text = '', attachments = [] }) {
    if (this.closed) throw new Error('Session is closed');
    await this.ready;
    const prompt = [];
    const fileNotes = [];
    for (const attachment of attachments) {
      if (attachment.kind === 'image') prompt.push({ type: 'image', mimeType: attachment.mediaType, data: attachment.data });
      else fileNotes.push(await this.#saveUpload(attachment));
    }
    const fullText = [text, ...fileNotes.map((p) => `[Attached file: ${p}]`)].filter(Boolean).join('\n');
    if (fullText) prompt.unshift({ type: 'text', text: fullText });
    if (!prompt.length) throw new Error('Empty message');

    this.lastActivity = Date.now();
    this.#emit({
      type: 'user.echo',
      text,
      attachments: attachments.map((a) => ({ kind: a.kind, name: a.name ?? null, mediaType: a.mediaType ?? null })),
    });
    this.#setState('running');
    const started = Date.now();
    this.client.request('session/prompt', { sessionId: this.id, prompt }).then(
      (result) => this.#endTurn(result?.stopReason ?? 'end_turn', null, started),
      (err) => this.#endTurn('error', err, started),
    );
  }

  #endTurn(stopReason, err, started) {
    this.translator.flush();
    const ok = stopReason === 'end_turn' || stopReason === 'cancelled';
    const authFailed = err && (err.code === -32000 || /auth/i.test(err.message ?? ''));
    if (authFailed) {
      // The app shows its sign-in card for this shape.
      this.#emit({
        type: 'sdk',
        message: {
          type: 'assistant',
          uuid: `acp-auth-${randomUUID()}`,
          error: 'authentication_failed',
          parent_tool_use_id: null,
          message: { role: 'assistant', content: [{ type: 'text', text: 'Antigravity is not signed in.' }] },
        },
      });
    }
    this.#emit({
      type: 'sdk',
      message: {
        type: 'result',
        subtype: ok ? 'success' : 'error_during_execution',
        is_error: !ok,
        duration_ms: Date.now() - started,
        result: err ? String(err.message ?? err) : ok ? '' : `Antigravity stopped: ${stopReason}`,
        session_id: this.id,
      },
    });
    this.events = this.events.filter((e) => !(e.event.type === 'sdk' && e.event.message.type === 'stream_event'));
    this.#setState('idle');
  }

  async #saveUpload(attachment) {
    const dir = path.join(this.uploadsDir, this.id);
    await mkdir(dir, { recursive: true });
    const safeName = path.basename(String(attachment.name || 'file')).replace(/[^\w.\-]+/g, '_') || 'file';
    const target = path.join(dir, `${Date.now()}-${safeName}`);
    await writeFile(target, Buffer.from(attachment.data, 'base64'));
    return target;
  }

  async interrupt() {
    for (const pending of [...this.pendingPermissions.values()]) pending.settle('cancel');
    this.client.notify('session/cancel', { sessionId: this.id });
  }

  async setModel(model) {
    await this.ready;
    if (!model) return; // "default": keep what Antigravity has
    await this.#setModel(model);
    this.#emitSettings();
  }

  async setMode(mode) {
    const wanted = APP_MODES[mode] ?? [];
    const target = this.availableModes.find((m) => wanted.includes(m.id));
    if (!target) throw new Error(`Antigravity has no "${mode}" mode`);
    await this.client.request('session/set_mode', { sessionId: this.id, modeId: target.id });
    this.mode = mode;
    this.#emitSettings();
  }

  async setEffort(effort) {
    await this.ready;
    const option = this.#effortOption();
    if (!option) throw new Error('Antigravity offers no thinking levels for this model');
    const value = effort ?? option.options?.find((o) => o.value === 'high')?.value ?? option.options?.[0]?.value;
    if (!option.options?.some((o) => o.value === value)) throw new Error(`Antigravity has no "${effort}" thinking level`);
    await this.#setConfig(option.id, value);
    this.#emitSettings();
  }

  async info() {
    await this.ready;
    return {
      sessionId: this.id,
      agent: this.agent,
      epoch: this.epoch,
      cwd: this.cwd,
      state: this.state,
      model: this.model,
      mode: this.mode,
      effort: this.effort,
      seq: this.seq,
      commands: this.translator.commands,
      models: this.models,
      account: {},
      claudeCodeVersion: null,
      pendingPermissions: this.events
        .filter((e) => e.event.type === 'permission.request' && this.pendingPermissions.has(e.event.requestId))
        .map((e) => e.event),
    };
  }

  replay(afterSeq = 0) {
    return { gap: afterSeq < this.evictedThrough, events: this.events.filter((e) => e.seq > afterSeq) };
  }

  resetBuffer(history) {
    this.history = history;
    this.evictedThrough = this.seq;
    this.events = this.events.filter((e) => e.event.type === 'permission.request' && this.pendingPermissions.has(e.event.requestId));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of [...this.pendingPermissions.values()]) pending.settle('cancel');
    this.client.sessions.delete(this.id);
    this.onClosed?.(this);
  }
}
