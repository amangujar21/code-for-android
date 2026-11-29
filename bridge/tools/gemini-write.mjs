#!/usr/bin/env node
// One-shot text generation with Gemini through the Antigravity CLI (`agy acp`), on the Google account it is
// signed in with. Claude Code calls this when another model should do the writing, so the words come out of
// the Google quota rather than Claude's.
//
//   gemini-write [--out FILE] [--model ID] [--effort LEVEL] [--timeout SECONDS] [--prompt-file FILE]
//   gemini-write --list-models
//
// The prompt is read from --prompt-file or stdin. The reply text goes to --out (or stdout); progress and
// errors go to stderr. Gemini gets no tools: every permission request is refused and it runs in an empty
// folder, so it can only answer in text. Exit codes: 0 ok, 1 failure, 2 usage, 3 not signed in.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpClient, WRITER_PROMPT_MARKER, writerCwd } from '../acp.js';

function parseArgs(argv) {
  const opts = { out: null, model: process.env.GEMINI_WRITER_MODEL || null, effort: process.env.GEMINI_WRITER_EFFORT || null,
    timeout: 600, promptFile: null, listModels: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) usage(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--out') opts.out = value();
    else if (a === '--model') opts.model = value();
    else if (a === '--effort') opts.effort = value();
    else if (a === '--timeout') opts.timeout = Number(value());
    else if (a === '--prompt-file') opts.promptFile = value();
    else if (a === '--list-models') opts.listModels = true;
    else usage(`unknown argument ${a}`);
  }
  if (!(opts.timeout > 0)) usage('--timeout must be a positive number of seconds');
  return opts;
}

function usage(message) {
  console.error(`gemini-write: ${message}`);
  console.error('usage: gemini-write [--out FILE] [--model ID] [--effort LEVEL] [--timeout SECONDS] [--prompt-file FILE] | --list-models');
  process.exit(2);
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** Drops a code fence wrapped around the whole reply, which models add to "files" now and then. */
function cleanReply(text) {
  let t = text.trim();
  const fenced = t.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  if (fenced) t = fenced[1].trim();
  return t;
}

function modelChoices(result) {
  const option = (result?.configOptions ?? []).find((o) => o.category === 'model' || o.id === 'model');
  if (option?.options?.length) {
    return { kind: 'config', option, values: option.options.map((o) => ({ value: o.value, name: o.name ?? o.value })), current: option.currentValue };
  }
  const flat = result?.models?.availableModels ?? [];
  return { kind: 'flat', values: flat.map((m) => ({ value: m.modelId, name: m.name ?? m.modelId })), current: result?.models?.currentModelId };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const agy = process.env.AGY_BIN || path.join(os.homedir(), '.local/bin/agy');
  if (!existsSync(agy) && !process.env.AGY_BIN) {
    console.error('gemini-write: the Antigravity CLI is not installed. Install it in the app (setup, third step) and sign in with Google.');
    process.exit(1);
  }
  const cwd = writerCwd();
  mkdirSync(cwd, { recursive: true });

  let prompt = '';
  if (!opts.listModels) {
    prompt = (opts.promptFile ? readFileSync(opts.promptFile, 'utf8') : readStdin()).trim();
    if (!prompt) usage('empty prompt (pass --prompt-file or pipe it on stdin)');
  }

  // A .mjs/.js stand-in (the tests' fake agent) runs under this Node.
  const script = /\.m?js$/.test(agy);
  const client = new AcpClient({ command: script ? process.execPath : agy, args: script ? [agy, 'acp'] : ['acp'], cwd });
  const timer = setTimeout(() => {
    console.error(`gemini-write: no answer after ${opts.timeout}s`);
    client.stop();
    process.exit(1);
  }, opts.timeout * 1000);

  try {
    await client.start();
    const session = await client.request('session/new', { cwd, mcpServers: [] });
    const sessionId = session.sessionId;
    const choices = modelChoices(session);

    if (opts.listModels) {
      for (const m of choices.values) console.log(`${m.value}\t${m.name}${m.value === choices.current ? '\t(current)' : ''}`);
      return 0;
    }

    if (opts.model && opts.model !== choices.current) {
      if (!choices.values.some((m) => m.value === opts.model)) {
        console.error(`gemini-write: Antigravity has no model "${opts.model}". Choices: ${choices.values.map((m) => m.value).join(', ') || 'none'}`);
        return 1;
      }
      if (choices.kind === 'config') await client.request('session/set_config_option', { sessionId, configId: choices.option.id, value: opts.model });
      else await client.request('session/set_model', { sessionId, modelId: opts.model });
    }
    if (opts.effort) {
      const level = (session.configOptions ?? []).find((o) => o.category === 'thought_level' || o.id === 'thought_level');
      if (level?.options?.some((o) => o.value === opts.effort)) {
        await client.request('session/set_config_option', { sessionId, configId: level.id, value: opts.effort });
      } else {
        console.error(`gemini-write: ignoring --effort ${opts.effort} (not offered for this model)`);
      }
    }

    // Text is kept per segment; a segment ends at a tool call. The answer is the last segment, after any
    // (refused) attempt to use tools.
    const segments = [''];
    let refused = 0;
    client.sessions.set(sessionId, {
      onUpdate: (u) => {
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') segments[segments.length - 1] += u.content.text ?? '';
        else if (u.sessionUpdate === 'tool_call' && segments[segments.length - 1].trim()) segments.push('');
      },
      onPermissionRequest: async (params) => {
        refused++;
        const reject = (params.options ?? []).find((o) => o.kind === 'reject_once' || o.kind === 'reject_always');
        return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } };
      },
    });

    const started = Date.now();
    const text = `${WRITER_PROMPT_MARKER}\nAnswer in plain text only. Do not use any tools, read files or run commands.\n\n${prompt}`;
    let result;
    try {
      result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
    } catch (err) {
      if (err.code === -32000 || /auth|sign.?in|login/i.test(err.message ?? '')) {
        console.error('gemini-write: Antigravity is not signed in. Sign in with Google in the app, then retry.');
        return 3;
      }
      throw err;
    }
    const reply = cleanReply(segments.filter((s) => s.trim()).at(-1) ?? '');
    if (!reply) {
      console.error(`gemini-write: Gemini returned no text (stop reason: ${result?.stopReason ?? 'unknown'})`);
      return 1;
    }
    if (opts.out) {
      mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      writeFileSync(opts.out, `${reply}\n`);
    } else {
      process.stdout.write(`${reply}\n`);
    }
    const model = opts.model ?? choices.current ?? 'default';
    console.error(`gemini-write: ${model}, ${reply.split(/\s+/).filter(Boolean).length} words, ${Math.round((Date.now() - started) / 1000)}s` +
      `${refused ? `, refused ${refused} tool request(s)` : ''}${opts.out ? ` -> ${opts.out}` : ''}`);
    return 0;
  } finally {
    clearTimeout(timer);
    client.stop();
  }
}

main().then((code) => process.exit(code ?? 0), (err) => {
  console.error(`gemini-write: ${err.message ?? err}`);
  process.exit(1);
});
