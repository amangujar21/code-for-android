// Antigravity's usage limits, read from its own `/usage` and `/credits` commands. In print mode with JSON
// output (`agy -p /usage --output-format json`) they answer from the account's quota without starting a
// conversation or a model turn; the structured answer is in `command.data`.
import { spawn } from 'node:child_process';

const MAX_OUTPUT = 1_000_000;

/** Runs one slash command and resolves with its `command.data`. */
function runCommand({ command, args = [], cwd, env = process.env, timeoutMs }, slash) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, [...args, '-p', slash, '--output-format', 'json'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, timeoutMs);
    proc.stdout.on('data', (d) => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    proc.stderr.on('data', (d) => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Antigravity: ${err.message}`));
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`Antigravity did not answer ${slash} within ${Math.round(timeoutMs / 1000)} s`));
      const answer = lastJson(stdout);
      if (answer?.command?.data) return resolve(answer.command.data);
      // Signed out, an API key (which has no account quota), or an error: agy explains it in text.
      const message = String(answer?.response ?? '').trim() || tail(stderr) || tail(stdout) || `Antigravity exited with code ${code}`;
      reject(new Error(message));
    });
  });
}

/** The last line of [text] that is a JSON object; agy may log other lines first. */
function lastJson(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (const line of lines.reverse()) {
    try {
      return JSON.parse(line);
    } catch {
      // not the answer
    }
  }
  return null;
}

const tail = (text) => text.trim().split('\n').slice(-6).join('\n').slice(-1000);

/** Reset times of untouched limits are the Unix epoch: nothing to refresh. */
function resetMillis(value) {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** `command.data` of `/usage` (and of `/credits`, when it answered) in the shape the app reads. */
export function normalizeUsage(usage, credits = null) {
  const text = (v) => (typeof v === 'string' ? v : '');
  return {
    description: text(usage?.description),
    groups: (usage?.groups ?? []).map((group) => ({
      name: text(group.name),
      description: text(group.description),
      buckets: (group.buckets ?? []).map((bucket) => ({
        id: text(bucket.id),
        name: text(bucket.name),
        description: text(bucket.description),
        window: text(bucket.window),
        // The answer is protobuf JSON, which leaves out zero values: a used-up limit has no remaining_fraction.
        remainingFraction: Math.min(1, Math.max(0, Number(bucket.remaining_fraction ?? 0) || 0)),
        resetsAt: resetMillis(bucket.reset_time),
      })),
    })),
    credits: typeof credits?.remaining_credits === 'number' ? credits.remaining_credits : null,
  };
}

/**
 * Antigravity's quota per model group (weekly and 5-hour limits) plus its AI credit balance. Credits are
 * extra: if `/credits` fails, the limits are still returned.
 * @param {{ command: string, args?: string[], cwd?: string, env?: object, timeoutMs?: number }} options
 */
export async function readAntigravityUsage({ timeoutMs = 60_000, ...options }) {
  const run = (slash) => runCommand({ ...options, timeoutMs }, slash);
  const [usage, credits] = await Promise.all([run('/usage'), run('/credits').catch(() => null)]);
  return normalizeUsage(usage, credits);
}
