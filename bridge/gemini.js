// Gemini writer: Claude's `gemini` tool (an in-process MCP server given to every Claude session) asks the
// Android app, over the app's own bridge connection, to have Gemini write a reply. The app drives the Gemini
// web app in a hidden 1px WebView signed in with the phone's Google account (temporary chat, chosen model and
// thinking level), so the words count against that account's Gemini chat limits and nothing shows on screen.
// The reply goes straight into a file; Claude only sees a one-line summary.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const GEMINI_MODELS = ['auto', 'hydrogen', 'neon', 'carbon'];
export const GEMINI_THINKING = ['low', 'medium', 'high'];
export const GEMINI_TOOL = 'mcp__gemini__write';
const LIMIT_RE = /(reached|hit) (your|the|a) .*limit|limit (was|has been) reached|try again (later|after|in)/i;

/** Passes write requests to the most recently connected app and their results back. */
export class GeminiRelay {
  #clients = [];
  #pending = new Map();

  /** Registers an authenticated app connection's send function; returns its remover. */
  addClient(send) {
    this.#clients.push(send);
    return () => {
      this.#clients = this.#clients.filter((c) => c !== send);
    };
  }

  /** Resolves with `{ text, words, seconds, label }` once the app answers. */
  write({ prompt, model = null, thinking = null, timeoutSeconds = 600 }) {
    const send = this.#clients.at(-1);
    if (!send) return Promise.reject(new Error('the Android app is not connected to the bridge'));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        reject(new Error(`no answer from the app after ${timeoutSeconds + 60}s`));
      }, (timeoutSeconds + 60) * 1000);
      timer.unref?.();
      this.#pending.set(requestId, { resolve, reject, timer });
      send({ type: 'gemini.write', requestId, prompt, model, thinking, timeoutSeconds });
    });
  }

  /** The app's `gemini.result` request. */
  result({ requestId, text, words, seconds, label, error }) {
    const waiter = this.#pending.get(requestId);
    if (!waiter) return false;
    this.#pending.delete(requestId);
    clearTimeout(waiter.timer);
    if (error) waiter.reject(new Error(error));
    else waiter.resolve({ text: String(text ?? ''), words: Number(words) || 0, seconds: Number(seconds) || 0, label: label ?? null });
    return true;
  }
}

const DESCRIPTION = `Have Gemini write a reply, on the user's Gemini chat limits (not Claude's). Runs in the background.
Reads the prompt from prompt_file, sends it to Gemini in a temporary chat, and writes Gemini's reply to out_file
(which must not exist yet). With append: true, out_file must exist instead, and the reply is added to its end
after a "---" scene break (the next scene of a chapter). Returns only a short summary, never the reply text:
read out_file if you need it.
model: auto, hydrogen (everyday), neon (deeper analysis) or carbon (complex work; Ultra plans only).
thinking: low, medium or high. Leave either out to keep what Gemini currently has.
The first use may open a one-time Google account picker in the app.`;

/** Handles one `gemini` tool call for a session working in [cwd]. */
export async function runGeminiTool(relay, cwd, args) {
  const fail = (text) => ({ content: [{ type: 'text', text: `Gemini writer failed: ${text}` }], isError: true });
  const promptFile = path.resolve(cwd, args.prompt_file);
  const outFile = path.resolve(cwd, args.out_file);
  if (args.append && !existsSync(outFile)) return fail(`${args.out_file} does not exist; append adds a scene to an existing chapter`);
  if (!args.append && existsSync(outFile)) return fail(`${args.out_file} already exists; pick another file, or pass append: true to add a scene to it`);
  let prompt;
  try {
    prompt = (await readFile(promptFile, 'utf8')).trim();
  } catch (err) {
    return fail(`could not read ${args.prompt_file}: ${err.message}`);
  }
  if (!prompt) return fail(`${args.prompt_file} is empty`);
  let reply;
  try {
    reply = await relay.write({ prompt, model: args.model ?? null, thinking: args.thinking ?? null, timeoutSeconds: args.timeout_seconds ?? 600 });
  } catch (err) {
    return fail(err.message);
  }
  const text = reply.text.trim();
  if (!text) return fail('Gemini returned no text');
  if (reply.words < 80 && LIMIT_RE.test(text)) return fail(`Gemini says: ${text}`);
  if (args.append) {
    // A blank line before the rule, or Markdown reads the paragraph above it as a heading.
    const before = (await readFile(outFile, 'utf8')).trimEnd();
    await writeFile(outFile, `${before}\n\n---\n\n${text}\n`);
  } else {
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, `${text}\n`);
  }
  return {
    content: [{ type: 'text', text: `${args.append ? 'Appended' : 'Wrote'} ${reply.words} words to ${args.out_file} (Gemini ${reply.label ?? 'app'}, ${reply.seconds}s).` }],
  };
}

/** The `gemini` MCP server for one Claude session, or null when the SDK cannot host one. */
export function geminiMcpServer(sdk, relay, cwd) {
  if (typeof sdk.createSdkMcpServer !== 'function' || typeof sdk.tool !== 'function') return null;
  return sdk.createSdkMcpServer({
    name: 'gemini',
    version: '1.0.0',
    tools: [
      sdk.tool('write', DESCRIPTION, {
        prompt_file: z.string().describe('File holding the prompt (relative to the working directory, or absolute)'),
        out_file: z.string().describe('File to write Gemini\'s reply to; must not exist (unless append)'),
        append: z.boolean().optional().describe('Add the reply to the end of out_file, after a --- scene break; out_file must exist'),
        model: z.enum(GEMINI_MODELS).optional(),
        thinking: z.enum(GEMINI_THINKING).optional(),
        timeout_seconds: z.number().int().min(30).max(1800).optional(),
      }, (args) => runGeminiTool(relay, cwd, args)),
    ],
  });
}
