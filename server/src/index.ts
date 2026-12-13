import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDirs, getSettings, DEFAULT_PORT, DATA_DIR } from './config.ts';
import { getDb, closeDb } from './db.ts';
import { log, setVerbose } from './logger.ts';
import { buildRouter } from './server.ts';
import { recoverJournal } from './executor.ts';
import { ensureOllama, stopOwnedOllama, adoptInstalledMirrors } from './ollama.ts';
import { startWatching, stopWatching } from './watcher.ts';

async function freePort(start: number): Promise<number> {
  for (let p = start; p < start + 50; p++) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)));
    });
    if (ok) return p;
  }
  throw new Error('No free port found');
}

async function main(): Promise<void> {
  if (process.argv.includes('--verbose')) setVerbose(true);
  ensureDirs();
  getDb();
  recoverJournal();

  const port = await freePort(Number(process.env.OPENCOMS_PORT) || DEFAULT_PORT);
  const router = buildRouter();
  const server = http.createServer(router.handle);
  server.listen(port, '127.0.0.1', () => {
    fs.writeFileSync(path.join(DATA_DIR, 'port'), String(port));
    log.server(`OpenComs is running at http://127.0.0.1:${port}`);
    // The Mac app reads this line to know where to point its window.
    console.log(`OPENCOMS_READY port=${port}`);
  });

  ensureOllama()
    .then(adoptInstalledMirrors)
    .catch((e) => log.warn(e.message));
  if (getSettings().watchEnabled) startWatching();

  const shutdown = () => {
    stopWatching();
    stopOwnedOllama();
    server.close();
    closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  log.error(e.message);
  process.exit(1);
});
