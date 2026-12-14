import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

const CSP_HEADER =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const MIME_TYPES = {
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  html: 'text/html; charset=utf-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  json: 'application/json; charset=utf-8'
};

export function isValidAssetSubpath(rest) {
  if (typeof rest !== 'string' || !rest || rest.startsWith('/') || rest.endsWith('/')) {
    return false;
  }
  if (rest === 'messenger.mjs') return false;
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (!/^[A-Za-z0-9._-]+$/.test(segment)) return false;
  }
  return true;
}

function mimeTypeFor(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function writeResponse(res, {status, contentType, cacheControl = 'no-store', allow, body, headOnly = false}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body || '', 'utf8');
  const headers = {
    'Content-Type': contentType,
    'Content-Length': String(buf.length),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CSP_HEADER
  };
  if (allow) headers.Allow = allow;
  res.writeHead(status, headers);
  if (headOnly) {
    res.end();
  } else {
    res.end(buf);
  }
}

export async function createServers({config, poller, verifyAccess}) {
  const uiRoot = path.resolve(config.uiDir);

  async function readStaticFile(relativePath) {
    const resolved = path.resolve(uiRoot, relativePath);
    if (resolved !== uiRoot && !resolved.startsWith(uiRoot + path.sep)) {
      return null;
    }
    try {
      const stat = await fs.stat(resolved);
      if (!stat.isFile()) return null;
      return await fs.readFile(resolved);
    } catch {
      return null;
    }
  }

  const mainServer = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      return writeResponse(res, {
        status: 405,
        contentType: 'text/plain; charset=utf-8',
        allow: 'GET, HEAD',
        body: 'Método não permitido.'
      });
    }
    const headOnly = method === 'HEAD';

    if (!config.devDisableAuth) {
      const auth = await verifyAccess(req);
      if (!auth?.ok) {
        return writeResponse(res, {
          status: 403,
          contentType: 'text/plain; charset=utf-8',
          body: 'Acesso negado.',
          headOnly
        });
      }
    }

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return writeResponse(res, {
        status: 400,
        contentType: 'text/plain; charset=utf-8',
        body: 'Requisição inválida.',
        headOnly
      });
    }

    if (pathname === '/api/snapshot') {
      return writeResponse(res, {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store',
        body: JSON.stringify(poller.getSnapshotPayload()),
        headOnly
      });
    }

    if (pathname === '/' || pathname === '/index.html') {
      const html = await readStaticFile('index.html');
      if (!html) {
        return writeResponse(res, {
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: 'Página não encontrada.',
          headOnly
        });
      }
      return writeResponse(res, {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-store',
        body: html,
        headOnly
      });
    }

    if (pathname.startsWith('/assets/')) {
      const rest = pathname.slice('/assets/'.length);
      if (!isValidAssetSubpath(rest)) {
        return writeResponse(res, {
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: 'Recurso não encontrado.',
          headOnly
        });
      }
      const asset = await readStaticFile(path.join('assets', rest));
      if (!asset) {
        return writeResponse(res, {
          status: 404,
          contentType: 'text/plain; charset=utf-8',
          body: 'Recurso não encontrado.',
          headOnly
        });
      }
      return writeResponse(res, {
        status: 200,
        contentType: mimeTypeFor(rest),
        cacheControl: 'public, max-age=300',
        body: asset,
        headOnly
      });
    }

    return writeResponse(res, {
      status: 404,
      contentType: 'text/plain; charset=utf-8',
      body: 'Recurso não encontrado.',
      headOnly
    });
  });

  const healthServer = http.createServer((req, res) => {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      return writeResponse(res, {
        status: 405,
        contentType: 'text/plain; charset=utf-8',
        allow: 'GET, HEAD',
        body: 'Método não permitido.'
      });
    }
    const headOnly = method === 'HEAD';
    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = '';
    }
    if (pathname === '/health') {
      return writeResponse(res, {
        status: 200,
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store',
        body: JSON.stringify(poller.getHealthPayload()),
        headOnly
      });
    }
    return writeResponse(res, {
      status: 404,
      contentType: 'text/plain; charset=utf-8',
      body: 'Recurso não encontrado.',
      headOnly
    });
  });

  async function listen() {
    await new Promise((resolve, reject) => {
      mainServer.once('error', reject);
      mainServer.listen(config.port, config.host, () => {
        mainServer.off('error', reject);
        resolve();
      });
    });
    try {
      await new Promise((resolve, reject) => {
        healthServer.once('error', reject);
        healthServer.listen(config.healthPort, config.healthHost, () => {
          healthServer.off('error', reject);
          resolve();
        });
      });
    } catch (err) {
      await new Promise(resolve => mainServer.close(resolve));
      throw err;
    }
  }

  async function close() {
    await Promise.all([
      new Promise(resolve => mainServer.close(resolve)),
      new Promise(resolve => healthServer.close(resolve))
    ]);
  }

  return {mainServer, healthServer, listen, close};
}
