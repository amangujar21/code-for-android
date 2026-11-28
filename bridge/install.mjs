#!/usr/bin/env node
// Runs inside the app's Debian rootfs during setup, where there is Node but no npm.
//
//   node install.mjs deps <app dir>                 installs package-lock.json's packages into <app dir>/node_modules
//   node install.mjs claude <version> <target dir>  installs that Claude Code linux-arm64 binary as <target dir>/claude
//
// Every download is checked against the sha512 the npm registry publishes for it. Prints
// "@@progress claude <percent>" lines, which the app turns into its progress bar.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { finished } from 'node:stream/promises';
import path from 'node:path';

const REGISTRY = 'https://registry.npmjs.org';

async function fetchWithRetry(url, attempts = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      if (i >= attempts) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

/** Downloads [url] into memory, checking it against an npm integrity string ("sha512-<base64>"). */
async function download(url, integrity, onProgress) {
  const res = await fetchWithRetry(url);
  const total = Number(res.headers.get('content-length')) || 0;
  const chunks = [];
  let received = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    received += chunk.length;
    onProgress?.(received, total);
  }
  const data = Buffer.concat(chunks);
  const [algorithm, expected] = integrity.split('-', 2);
  const actual = createHash(algorithm).update(data).digest('base64');
  if (actual !== expected) throw new Error(`${url} does not match the checksum the registry publishes for it`);
  return data;
}

/** Like [download], but streams to [file] so a large package is never held in memory. */
async function downloadToFile(url, integrity, file, onProgress) {
  const res = await fetchWithRetry(url);
  const total = Number(res.headers.get('content-length')) || 0;
  const [algorithm, expected] = integrity.split('-', 2);
  const hash = createHash(algorithm);
  const out = createWriteStream(file);
  let received = 0;
  for await (const chunk of res.body) {
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    received += chunk.length;
    onProgress?.(received, total);
  }
  out.end();
  await finished(out);
  if (hash.digest('base64') !== expected) {
    rmSync(file, { force: true });
    throw new Error(`${url} does not match the checksum the registry publishes for it`);
  }
}

/**
 * Unpacks a package tarball ([source]: the bytes, or a file path) into [dir], dropping its top-level
 * folder (usually "package/").
 */
function untar(source, dir) {
  mkdirSync(dir, { recursive: true });
  const fromFile = typeof source === 'string';
  return new Promise((resolve, reject) => {
    const tar = spawn('tar', ['-xzf', fromFile ? source : '-', '--strip-components=1', '--no-same-owner', '-C', dir], {
      stdio: [fromFile ? 'ignore' : 'pipe', 'inherit', 'inherit'],
    });
    tar.on('error', reject);
    tar.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with ${code} for ${dir}`))));
    if (!fromFile) tar.stdin.end(source);
  });
}

async function installDeps(appDir) {
  const lock = JSON.parse(readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
  if (lock.lockfileVersion < 2) throw new Error('package-lock.json must be lockfileVersion 2 or later');
  const wanted = Object.entries(lock.packages)
    .filter(([key, pkg]) => key.startsWith('node_modules/') && !pkg.optional && !pkg.dev && !pkg.link);
  for (const [key, pkg] of wanted) {
    if (pkg.hasInstallScript) throw new Error(`${key} needs an install script, which this installer cannot run`);
    if (!pkg.resolved?.startsWith(`${REGISTRY}/`) || !pkg.integrity) throw new Error(`${key} has no registry tarball in the lockfile`);
  }
  console.log(`Installing ${wanted.length} packages`);
  rmSync(path.join(appDir, 'node_modules'), { recursive: true, force: true });
  let done = 0;
  const queue = [...wanted];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [key, pkg] = item;
      const data = await download(pkg.resolved, pkg.integrity);
      await untar(data, path.join(appDir, key));
      done++;
      if (done % 20 === 0 || done === wanted.length) console.log(`  ${done}/${wanted.length}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

async function installClaude(version, targetDir) {
  const name = '@anthropic-ai/claude-code-linux-arm64';
  const meta = await (await fetchWithRetry(`${REGISTRY}/${name.replace('/', '%2f')}/${version}`)).json();
  const { tarball, integrity } = meta.dist ?? {};
  if (!tarball || !integrity) throw new Error(`The registry has no tarball for ${name}@${version}`);

  console.log(`Downloading Claude Code ${version}`);
  mkdirSync(targetDir, { recursive: true });
  const archive = `${targetDir}.tgz`;
  let last = -1;
  await downloadToFile(tarball, integrity, archive, (received, total) => {
    if (!total) return;
    const pct = Math.floor((received * 100) / total);
    if (pct !== last) {
      last = pct;
      console.log(`@@progress claude ${pct}`);
    }
  });

  console.log('@@progress unpack');
  const work = `${targetDir}.unpack`;
  rmSync(work, { recursive: true, force: true });
  await untar(archive, work);
  rmSync(archive, { force: true });
  const binary = path.join(work, 'claude');
  if (!existsSync(binary)) throw new Error('The Claude Code package has no claude binary');
  chmodSync(binary, 0o755);
  const reported = execFileSync(binary, ['--version'], { encoding: 'utf8', env: { ...process.env, DISABLE_AUTOUPDATER: '1' } }).trim();
  console.log(`Claude Code works: ${reported}`);

  // A running bridge keeps its open copy of the old file; it picks up the new one when it restarts.
  renameSync(binary, path.join(targetDir, 'claude'));
  writeFileSync(path.join(targetDir, 'version'), version);
  rmSync(work, { recursive: true, force: true });
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'deps' && args.length === 1) await installDeps(path.resolve(args[0]));
  else if (command === 'claude' && args.length === 2) await installClaude(args[0], path.resolve(args[1]));
  else throw new Error('usage: install.mjs deps <app dir> | claude <version> <target dir>');
} catch (err) {
  console.error(`install.mjs: ${err.message}`);
  process.exit(1);
}
