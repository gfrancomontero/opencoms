import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { OLLAMA_URL, HF_MIRRORS, getSettings, updateSettings, type Settings } from './config.ts';
import { log } from './logger.ts';
import { progress } from './events.ts';

// The copy inside OpenComs.app comes first; the others are for development builds.
const OLLAMA_CANDIDATES = [
  process.env.OPENCOMS_OLLAMA,
  '/opt/homebrew/bin/ollama',
  '/usr/local/bin/ollama',
  '/Applications/Ollama.app/Contents/Resources/ollama',
].filter((p): p is string => !!p);

let child: ChildProcess | null = null;

export function ollamaBinary(): string | undefined {
  return OLLAMA_CANDIDATES.find((p) => fs.existsSync(p));
}

/** True when OpenComs started its own built-in copy (rather than using an Ollama already running on this Mac). */
export function usingBuiltInOllama(): boolean {
  return !!child && !!process.env.OPENCOMS_OLLAMA;
}

export async function ollamaVersion(): Promise<string | null> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/version`, { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return null;
    return ((await r.json()) as { version: string }).version;
  } catch {
    return null;
  }
}

/** Start `ollama serve` if nothing is listening. The process is stopped when OpenComs exits. */
export async function ensureOllama(): Promise<string> {
  const running = await ollamaVersion();
  if (running) return running;
  const bin = ollamaBinary();
  if (!bin) throw new Error('The AI engine is missing from this copy of OpenComs. Download OpenComs again.');
  log.info('Starting the local AI engine (Ollama)…');
  child = spawn(bin, ['serve'], {
    stdio: 'ignore',
    env: { ...process.env, OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: 'q8_0' },
  });
  child.on('exit', () => (child = null));
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const v = await ollamaVersion();
    if (v) {
      log.info(`Local AI engine ready (Ollama ${v})`);
      return v;
    }
  }
  throw new Error('Ollama did not start within 20 seconds.');
}

export function stopOwnedOllama(): void {
  child?.kill('SIGTERM');
}

export async function installedModels(): Promise<string[]> {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`);
    const data = (await r.json()) as { models: Array<{ name: string }> };
    return data.models.map((m) => m.name);
  } catch {
    return [];
  }
}

export function hasModel(installed: string[], model: string): boolean {
  const want = model.includes(':') ? model : `${model}:latest`;
  return installed.includes(want);
}

/** Download (or refresh to the newest digest) a model, streaming progress to the UI. */
export async function pullModel(model: string, onTick?: (completed: number, total: number) => void): Promise<void> {
  const r = await fetch(`${OLLAMA_URL}/api/pull`, {
    method: 'POST',
    body: JSON.stringify({ model, stream: true }),
  });
  if (!r.ok || !r.body) throw new Error(`Could not download ${model}: ${r.statusText}`);
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const m = JSON.parse(line) as { status: string; total?: number; completed?: number; error?: string };
      if (m.error) throw new Error(m.error);
      if (m.total) onTick?.(m.completed ?? 0, m.total);
      progress({
        job: 'pull',
        phase: 'tick',
        current: m.completed ?? 0,
        total: m.total ?? 0,
        message: `${model}: ${m.status}`,
      });
    }
  }
  progress({ job: 'pull', phase: 'done', current: 1, total: 1, message: `${model} is ready`, done: true });
}

/** True when a pull failed because a download host could not be reached (blocked or offline). */
export function isNetworkBlock(err: unknown): boolean {
  return /cloudflarestorage|i\/o timeout|dial tcp|TLS handshake|connection refused|no such host|context deadline/i.test(
    String((err as Error)?.message ?? err),
  );
}

/** Newest Ollama release on GitHub. Only called when the user asks to check for updates. */
export async function ollamaLatestRelease(): Promise<string | null> {
  try {
    const r = await fetch('https://api.github.com/repos/ollama/ollama/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OpenComs' },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return null;
    return ((await r.json()) as { tag_name: string }).tag_name.replace(/^v/, '');
  } catch {
    return null;
  }
}

function l2normalize(v: number[]): Float32Array {
  const out = Float32Array.from(v);
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

export async function embed(texts: string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const model = getSettings().embedModel;
  const r = await fetch(`${OLLAMA_URL}/api/embed`, {
    method: 'POST',
    body: JSON.stringify({ model, input: texts, truncate: true, keep_alive: '15m', options: { num_ctx: 2048 } }),
  });
  if (!r.ok) throw new Error(`Embedding failed (${model}): ${await r.text()}`);
  const data = (await r.json()) as { embeddings: number[][] };
  return data.embeddings.map(l2normalize);
}

/** Ask the chat model for a JSON answer that must match `schema`. */
export async function chatJson<T>(system: string, user: string, schema: object, numCtx = 8192, maxTokens?: number, timeoutMs = 180000): Promise<T> {
  const model = getSettings().chatModel;
  const r = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: schema,
      keep_alive: '15m',
      options: { temperature: 0.1, num_ctx: numCtx, ...(maxTokens ? { num_predict: maxTokens } : {}) },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!r.ok) throw new Error(`The local model failed (${model}): ${await r.text()}`);
  const data = (await r.json()) as { message: { content: string }; prompt_eval_count?: number; prompt_eval_duration?: number; eval_count?: number; eval_duration?: number };
  log.verbose(
    `${model}: read ${data.prompt_eval_count ?? '?'} tokens in ${((data.prompt_eval_duration ?? 0) / 1e9).toFixed(1)}s, ` +
      `wrote ${data.eval_count ?? '?'} in ${((data.eval_duration ?? 0) / 1e9).toFixed(1)}s`,
  );
  return JSON.parse(data.message.content) as T;
}

/** Plain-text answer (used for the filing-rules write-up). */
export async function chatText(system: string, user: string, numCtx = 16384, maxTokens = 900, timeoutMs = 300000): Promise<string> {
  const model = getSettings().chatModel;
  const r = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      keep_alive: '15m',
      options: { temperature: 0.2, num_ctx: numCtx, num_predict: maxTokens },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!r.ok) throw new Error(`The local model failed (${model}): ${await r.text()}`);
  return ((await r.json()) as { message: { content: string } }).message.content.trim();
}

/**
 * If a configured model isn't installed but its Hugging Face copy is (pulled earlier because Ollama's servers were
 * blocked), use the copy instead of asking the user to download it again.
 */
export async function adoptInstalledMirrors(): Promise<void> {
  const s = getSettings();
  const installed = await installedModels();
  const changes: Partial<Settings> = {};
  for (const key of ['chatModel', 'embedModel'] as const) {
    const mirror = HF_MIRRORS[s[key]];
    if (mirror && !hasModel(installed, s[key]) && hasModel(installed, mirror)) {
      changes[key] = mirror;
      log.info(`Using ${mirror} (the same model, downloaded from Hugging Face).`);
    }
  }
  if (Object.keys(changes).length) updateSettings(changes);
}

/**
 * Make sure the engine is running and both models are on this Mac, downloading what's missing
 * (from Hugging Face if Ollama's own servers are blocked). Reports in plain words.
 */
export async function ensureModels(say: (text: string) => void, onPct: (pct: number | null) => void): Promise<void> {
  await ensureOllama();
  await adoptInstalledMirrors();
  const installed = await installedModels();
  const s = getSettings();
  const need = (['embedModel', 'chatModel'] as const).filter((k) => !hasModel(installed, s[k]));
  if (!need.length) return;
  say('Getting the AI ready. This happens only once and downloads about 8 GB, so it can take a while.');
  for (const key of need) {
    const model = getSettings()[key];
    const what = key === 'chatModel' ? 'the model that decides where things go' : 'the model that reads your files';
    say(`Downloading ${what}…`);
    const tick = (c: number, t: number) => onPct(t ? Math.round((c / t) * 100) : null);
    try {
      await pullModel(model, tick);
    } catch (err) {
      const mirror = HF_MIRRORS[model];
      if (!mirror || !isNetworkBlock(err)) throw err;
      say("Ollama's download servers can't be reached from this network, so I'm getting the same model from Hugging Face instead.");
      await pullModel(mirror, tick);
      updateSettings({ [key]: mirror } as Partial<Settings>);
    }
    onPct(null);
  }
  say('The AI is ready, and from now on it works without the internet.');
}
