import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

/** A very small router: JSON in, JSON out, static files, server-sent events. No dependencies. */

export type Handler = (req: Request) => Promise<unknown> | unknown;
export interface Request {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: any;
  raw: http.IncomingMessage;
  res: http.ServerResponse;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Route {
  method: string;
  parts: string[];
  handler: Handler;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export class Router {
  private routes: Route[] = [];
  private staticDir: string;
  constructor(staticDir: string) {
    this.staticDir = staticDir;
  }

  on(method: string, pattern: string, handler: Handler): void {
    this.routes.push({ method, parts: pattern.split('/').filter(Boolean), handler });
  }
  get(p: string, h: Handler) { this.on('GET', p, h); }
  post(p: string, h: Handler) { this.on('POST', p, h); }

  private match(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
    const parts = pathname.split('/').filter(Boolean);
    // Literal segments win over parameters: /api/ops/bulk before /api/ops/:id.
    const ordered = [...this.routes].sort(
      (a, b) => a.parts.filter((p) => p.startsWith(':')).length - b.parts.filter((p) => p.startsWith(':')).length,
    );
    for (const route of ordered) {
      if (route.method !== method || route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const want = route.parts[i];
        if (want.startsWith(':')) params[want.slice(1)] = decodeURIComponent(parts[i]);
        else if (want !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { route, params };
    }
    return null;
  }

  handle = async (raw: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(raw.url || '/', 'http://localhost');
    // Only this Mac may talk to the server; refuse pages from other sites (DNS-rebinding, CSRF).
    const host = (raw.headers.host || '').split(':')[0];
    if (!['127.0.0.1', 'localhost'].includes(host)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const origin = raw.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      const m = this.match(raw.method || 'GET', url.pathname);
      if (!m) {
        send(res, 404, { error: 'Not found' });
        return;
      }
      try {
        const body = raw.method === 'POST' ? await readJson(raw) : undefined;
        const out = await m.route.handler({ method: raw.method!, path: url.pathname, params: m.params, query: url.searchParams, body, raw, res });
        if (!res.headersSent) send(res, 200, out ?? { ok: true });
      } catch (e: any) {
        if (!res.headersSent) send(res, e instanceof HttpError ? e.status : 500, { error: e?.message || String(e) });
      }
      return;
    }
    this.serveStatic(url.pathname, res);
  };

  private serveStatic(pathname: string, res: http.ServerResponse): void {
    const safe = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = path.join(this.staticDir, safe);
    if (!file.startsWith(this.staticDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(this.staticDir, 'index.html');
    }
    if (!fs.existsSync(file)) {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>The OpenComs UI is not built yet. Run <code>npm run build:web</code>.</p>');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'max-age=31536000, immutable',
    });
    // Read synchronously: the UI must load even while background threads wait on macOS permission prompts.
    res.end(fs.readFileSync(file));
  }
}

function send(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 2_000_000) throw new HttpError(413, 'Request too large');
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function sse(res: http.ServerResponse): (data: unknown) => void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(': connected\n\n');
  return (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
}
