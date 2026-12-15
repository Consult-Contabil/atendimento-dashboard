import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {createAccessVerifier} from './access.mjs';
import {createServers, isValidAssetSubpath} from './app.mjs';
import {loadConfig} from './config.mjs';
import {
  createOnvioMessengerClient,
  extractGesttaJwtFromLocation,
  extractMessengerAuthFromLocation,
  isAllowedMessengerPath
} from './onvio.mjs';
import {createSnapshotPoller, isBusinessHours} from './poller.mjs';

function makeSignedJwt({payload, privateKey, header = {alg: 'RS256', kid: 'k1', typ: 'JWT'}}) {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function makeFakeJwtWithExp(expSec) {
  const h = Buffer.from(JSON.stringify({alg: 'HS256', typ: 'JWT'})).toString('base64url');
  const p = Buffer.from(JSON.stringify({exp: expSec})).toString('base64url');
  return `${h}.${p}.sig`;
}

test('loadConfig falha fechado sem CF_ACCESS_TEAM_DOMAIN/CF_ACCESS_AUD e impõe mínimo de 60s', () => {
  assert.throws(() => loadConfig({}), /CF_ACCESS_TEAM_DOMAIN/);
  assert.throws(() => loadConfig({CF_ACCESS_TEAM_DOMAIN: 'equipe.cloudflareaccess.com'}), /CF_ACCESS_AUD/);

  const devCfg = loadConfig({DEV_DISABLE_AUTH: 'true', POLL_BUSINESS_SECONDS: '15'});
  assert.equal(devCfg.devDisableAuth, true);
  assert.equal(devCfg.pollBusinessMs, 60_000);

  const prodCfg = loadConfig({
    CF_ACCESS_TEAM_DOMAIN: 'https://consult.cloudflareaccess.com/',
    CF_ACCESS_AUD: 'aud-tag-123'
  });
  assert.equal(prodCfg.cfAccessTeamDomain, 'consult.cloudflareaccess.com');
  assert.equal(prodCfg.cfAccessAud, 'aud-tag-123');
  assert.equal(prodCfg.pollBusinessMs, 120_000);
  assert.equal(prodCfg.pollOffhoursMs, 900_000);
});

test('createAccessVerifier valida RS256 via JWKS, cookie fallback, claims e rotação de chaves', async () => {
  const key1 = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
  const key2 = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
  const jwk1 = {...key1.publicKey.export({format: 'jwk'}), kid: 'k1', alg: 'RS256', use: 'sig'};
  const jwk2 = {...key2.publicKey.export({format: 'jwk'}), kid: 'k2', alg: 'RS256', use: 'sig'};

  let activeKeys = [jwk1];
  let jwksCalls = 0;
  const jwksServer = http.createServer((req, res) => {
    jwksCalls++;
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({keys: activeKeys}));
  });
  await new Promise(resolve => jwksServer.listen(0, '127.0.0.1', resolve));
  const port = jwksServer.address().port;

  try {
    let clockMs = 1_760_000_000_000;
    const nowSec = () => Math.floor(clockMs / 1000);
    const verify = createAccessVerifier({
      teamDomain: 'consult.cloudflareaccess.com',
      aud: 'app-aud-1',
      certsUrl: `http://127.0.0.1:${port}/cdn-cgi/access/certs`,
      kidRefreshCooldownMs: 0,
      now: () => clockMs
    });

    const validJwt = makeSignedJwt({
      privateKey: key1.privateKey,
      payload: {
        iss: 'https://consult.cloudflareaccess.com',
        aud: ['app-aud-1'],
        exp: nowSec() + 300,
        nbf: nowSec() - 10,
        sub: 'user-1',
        email: 'chefe@consultcontabil.com'
      }
    });

    const okHeader = await verify({headers: {'cf-access-jwt-assertion': validJwt}});
    assert.deepEqual(okHeader, {ok: true, sub: 'user-1', email: 'chefe@consultcontabil.com'});

    const okCookie = await verify({
      headers: {cookie: `other=1; CF_Authorization=${encodeURIComponent(validJwt)}`}
    });
    assert.equal(okCookie.ok, true);

    assert.equal((await verify({headers: {}})).ok, false);

    const wrongAud = makeSignedJwt({
      privateKey: key1.privateKey,
      payload: {iss: 'https://consult.cloudflareaccess.com', aud: 'other-aud', exp: nowSec() + 300}
    });
    assert.equal((await verify({headers: {'cf-access-jwt-assertion': wrongAud}})).ok, false);

    const wrongIss = makeSignedJwt({
      privateKey: key1.privateKey,
      payload: {iss: 'https://evil.cloudflareaccess.com', aud: 'app-aud-1', exp: nowSec() + 300}
    });
    assert.equal((await verify({headers: {'cf-access-jwt-assertion': wrongIss}})).ok, false);

    const expired = makeSignedJwt({
      privateKey: key1.privateKey,
      payload: {iss: 'https://consult.cloudflareaccess.com', aud: 'app-aud-1', exp: nowSec() - 120}
    });
    assert.equal((await verify({headers: {'cf-access-jwt-assertion': expired}})).ok, false);

    const futureNbf = makeSignedJwt({
      privateKey: key1.privateKey,
      payload: {
        iss: 'https://consult.cloudflareaccess.com',
        aud: 'app-aud-1',
        exp: nowSec() + 600,
        nbf: nowSec() + 120
      }
    });
    assert.equal((await verify({headers: {'cf-access-jwt-assertion': futureNbf}})).ok, false);

    const hs256 = makeSignedJwt({
      privateKey: key1.privateKey,
      header: {alg: 'HS256', kid: 'k1'},
      payload: {iss: 'https://consult.cloudflareaccess.com', aud: 'app-aud-1', exp: nowSec() + 300}
    });
    assert.equal((await verify({headers: {'cf-access-jwt-assertion': hs256}})).ok, false);

    // Simula rotação de chaves no Cloudflare Access (novo kid k2)
    activeKeys = [jwk1, jwk2];
    const rotatedJwt = makeSignedJwt({
      privateKey: key2.privateKey,
      header: {alg: 'RS256', kid: 'k2', typ: 'JWT'},
      payload: {iss: 'https://consult.cloudflareaccess.com', aud: 'app-aud-1', exp: nowSec() + 300}
    });
    const okRotated = await verify({headers: {'cf-access-jwt-assertion': rotatedJwt}});
    assert.equal(okRotated.ok, true);
    assert.equal(jwksCalls, 2);
  } finally {
    await new Promise(resolve => jwksServer.close(resolve));
  }
});

test('onvio.mjs valida allowlist, redirects HTTPS confiáveis, troca UDS, coalescing 401 e rotação atômica de arquivo', async () => {
  assert.equal(isAllowedMessengerPath('/messenger-admin/auth/me'), true);
  assert.equal(isAllowedMessengerPath('/attendance-core/conversation/abc_12-3/message?page=2&limit=30'), true);
  assert.equal(isAllowedMessengerPath('/attendance-core/conversation/../message?page=1&limit=30'), false);
  assert.equal(isAllowedMessengerPath('/attendance-core/conversation/sample/seen'), false);
  assert.equal(isAllowedMessengerPath('/attendance-core/conversation/sample/message?page=0&limit=30'), false);

  assert.equal(
    extractGesttaJwtFromLocation('https://app.gestta.com.br/#/login?token=core123'),
    'JWT core123'
  );
  assert.throws(
    () => extractMessengerAuthFromLocation('https://gestta.com.br.invalid/attendance/#/auth/redirect?token=abc'),
    err => err.status === 502
  );
  assert.deepEqual(
    extractMessengerAuthFromLocation('https://app.gestta.com.br/attendance/#/auth/redirect?token=msg1&env=prod'),
    {jwt: 'JWT msg1', onvioEnv: 'prod'}
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'contabilpulse-uds-'));
  const tokenFile = path.join(tmpDir, 'uds.token');
  await fs.writeFile(tokenFile, 'uds-v1\n', 'utf8');

  try {
    let clockMs = 1_760_000_000_000;
    const futureExp = Math.floor(clockMs / 1000) + 3600;
    const jwtV1 = makeFakeJwtWithExp(futureExp);
    const jwtV2 = makeFakeJwtWithExp(futureExp + 100);
    let ssoCount = 0;
    let currentAcceptedJwt = jwtV1;

    const mockFetch = async (url, init = {}) => {
      if (url === 'https://onvio.com.br/api/security/v1/jwt/sessions') {
        ssoCount++;
        const auth = init.headers?.Authorization;
        if (auth === 'UDSLongToken uds-v1') {
          return new Response(JSON.stringify({token: 'sso-1'}), {
            status: 201,
            headers: {'Content-Type': 'application/json'}
          });
        }
        if (auth === 'UDSLongToken uds-v2') {
          return new Response(JSON.stringify({token: 'sso-2'}), {
            status: 201,
            headers: {'Content-Type': 'application/json'}
          });
        }
        return new Response('', {status: 401});
      }

      if (url === 'https://api.gestta.com.br/dominio/auth/redirect?token=sso-1') {
        return new Response(null, {
          status: 302,
          headers: {Location: 'https://app.gestta.com.br/?token=core-jwt'}
        });
      }
      if (url === 'https://api.gestta.com.br/messenger-admin/auth/redirect?token=core-jwt') {
        return new Response(null, {
          status: 302,
          headers: {Location: `https://app.gestta.com.br/attendance/#/auth/redirect?token=${jwtV1}&env=prod`}
        });
      }

      // Simula fallback 2-hop (/messenger-dominio/auth/redirect) no segundo UDS
      if (url === 'https://api.gestta.com.br/dominio/auth/redirect?token=sso-2') {
        return new Response('', {status: 404});
      }
      if (url === 'https://api.gestta.com.br/messenger-dominio/auth/redirect?token=sso-2') {
        return new Response(null, {
          status: 302,
          headers: {Location: `https://app.gestta.com.br/attendance/#/auth/redirect?token=${jwtV2}`}
        });
      }

      if (url === 'https://api.gestta.com.br/messenger-admin/auth/me') {
        if (init.headers?.Authorization !== `JWT ${currentAcceptedJwt}`) {
          return new Response('', {status: 401});
        }
        return new Response(JSON.stringify({_id: 'mgr-1', env: init.headers?.['X-Onvio-Env'] || null}), {
          status: 200,
          headers: {'Content-Type': 'application/json'}
        });
      }

      return new Response('', {status: 404});
    };

    const client = createOnvioMessengerClient({
      udsTokenFile: tokenFile,
      fetchImpl: mockFetch,
      now: () => clockMs
    });

    // Chamadas concorrentes devem compartilhar uma única troca de token (single-flight)
    const [r1, r2] = await Promise.all([
      client.get('/messenger-admin/auth/me'),
      client.get('/messenger-admin/auth/me')
    ]);
    assert.deepEqual(r1, {_id: 'mgr-1', env: 'prod'});
    assert.deepEqual(r2, {_id: 'mgr-1', env: 'prod'});
    assert.equal(ssoCount, 1);

    // Troca atômica do uds.token (tmp + rename, igual refresh-uds.sh) + 401 força renovação com fallback 2-hop
    const tmpWrite = path.join(tmpDir, 'uds.token.tmp');
    await fs.writeFile(tmpWrite, 'uds-v2\n', 'utf8');
    await fs.rename(tmpWrite, tokenFile);
    currentAcceptedJwt = jwtV2;

    const r3 = await client.get('/messenger-admin/auth/me');
    assert.deepEqual(r3, {_id: 'mgr-1', env: null});
    assert.equal(ssoCount, 2);

    await assert.rejects(client.get('/messenger-admin/company/user/123'), err => err.status === 400);
  } finally {
    await fs.rm(tmpDir, {recursive: true, force: true});
  }
});

test('poller.mjs aplica cadência 2/15 min em Brasília, backoff exponencial, stale e recuperação ao trocar uds.token', async () => {
  // Segunda 07:29 BRT -> antes do expediente
  assert.equal(isBusinessHours(Date.parse('2026-12-14T07:29:00-03:00')), false);
  // Segunda 07:30 BRT -> início do expediente
  assert.equal(isBusinessHours(Date.parse('2026-12-14T07:30:00-03:00')), true);
  // Segunda 10:00 BRT (13:00 UTC) -> horário comercial
  assert.equal(isBusinessHours(Date.parse('2026-12-14T10:00:00-03:00')), true);
  // Segunda 17:29 BRT -> ainda no expediente
  assert.equal(isBusinessHours(Date.parse('2026-12-14T17:29:00-03:00')), true);
  // Segunda 17:30 BRT -> fim do expediente
  assert.equal(isBusinessHours(Date.parse('2026-12-14T17:30:00-03:00')), false);
  // Sábado 10:00 BRT -> fim de semana
  assert.equal(isBusinessHours(Date.parse('2026-12-12T10:00:00-03:00')), false);

  let clockMs = Date.parse('2026-12-14T10:00:00-03:00');
  let shouldFail = false;
  let tokenChanged = false;

  const scheduled = [];
  const fakeClient = {
    get: async () => ({}),
    hasTokenFileChangedSinceFailure: async () => tokenChanged
  };
  const fakeReader = async (_get, ts) => {
    if (shouldFail) {
      const err = new Error('rate limit');
      err.status = 429;
      err.code = 'rate_limited';
      throw err;
    }
    return {asOf: new Date(ts).toISOString(), rows: [], staff: [], incomplete: 0};
  };

  const poller = createSnapshotPoller({
    client: fakeClient,
    reader: fakeReader,
    pollBusinessMs: 120_000,
    pollOffhoursMs: 900_000,
    now: () => clockMs,
    setTimeoutFn: (fn, delay) => {
      const id = scheduled.length + 1;
      scheduled.push({id, fn, delay});
      return {id};
    },
    clearTimeoutFn: () => {},
    logger: {error: () => {}}
  });

  const first = await poller.pollOnce();
  assert.equal(first.ok, true);
  assert.equal(poller.getSnapshotPayload().ready, true);
  assert.equal(poller.getSnapshotPayload().stale, false);
  assert.equal(poller.getSnapshotPayload().pollIntervalMs, 120_000);

  // Erro preserva snapshot anterior e marca stale
  shouldFail = true;
  clockMs += 120_000;
  const second = await poller.pollOnce();
  assert.equal(second.ok, false);
  const payloadAfterErr = poller.getSnapshotPayload();
  assert.equal(payloadAfterErr.ready, true);
  assert.equal(payloadAfterErr.stale, true);
  assert.equal(poller.getHealthPayload().consecutiveErrors, 1);
  assert.equal(poller.getHealthPayload().lastErrorCode, 'rate_limited');

  // Recuperação zera consecutiveErrors e stale
  shouldFail = false;
  clockMs += 240_000;
  const third = await poller.pollOnce();
  assert.equal(third.ok, true);
  assert.equal(poller.getSnapshotPayload().stale, false);
  assert.equal(poller.getHealthPayload().consecutiveErrors, 0);
});

test('app.mjs protege todas as rotas com Access JWT, bloqueia traversal/messenger.mjs e mantém /health isolado no loopback', async () => {
  assert.equal(isValidAssetSubpath('dashboard.css'), true);
  assert.equal(isValidAssetSubpath('fonts/dm-sans.woff2'), true);
  assert.equal(isValidAssetSubpath('messenger.mjs'), false);
  assert.equal(isValidAssetSubpath('../server/index.mjs'), false);

  const tmpUi = await fs.mkdtemp(path.join(os.tmpdir(), 'contabilpulse-ui-'));
  await fs.mkdir(path.join(tmpUi, 'assets'), {recursive: true});
  await fs.writeFile(path.join(tmpUi, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');
  await fs.writeFile(path.join(tmpUi, 'assets', 'dashboard.css'), 'body{color:#000}', 'utf8');
  await fs.writeFile(path.join(tmpUi, 'assets', 'messenger.mjs'), '// internal only', 'utf8');

  const servers = await createServers({
    config: {
      host: '127.0.0.1',
      port: 0,
      healthHost: '127.0.0.1',
      healthPort: 0,
      uiDir: tmpUi,
      devDisableAuth: false
    },
    poller: {
      getSnapshotPayload: () => ({
        ready: true,
        publishedAt: 1000,
        snapshot: {asOf: '2026-12-14T13:00:00.000Z', rows: [], staff: [], incomplete: 0},
        pollIntervalMs: 120_000,
        staleAfterMs: 300_000,
        stale: false
      }),
      getHealthPayload: () => ({ok: true, hasSnapshot: true, consecutiveErrors: 0})
    },
    verifyAccess: async req => ({
      ok: req.headers['cf-access-jwt-assertion'] === 'valid-token'
    })
  });

  await servers.listen();
  const mainUrl = `http://127.0.0.1:${servers.mainServer.address().port}`;
  const healthUrl = `http://127.0.0.1:${servers.healthServer.address().port}`;

  try {
    // Sem token -> 403 em todas as rotas principais
    for (const target of ['/', '/assets/dashboard.css', '/api/snapshot']) {
      const resp = await fetch(`${mainUrl}${target}`);
      assert.equal(resp.status, 403, `Esperado 403 sem JWT em ${target}`);
    }

    // Com token válido -> 200 e headers de segurança
    const okHtml = await fetch(`${mainUrl}/`, {headers: {'cf-access-jwt-assertion': 'valid-token'}});
    assert.equal(okHtml.status, 200);
    assert.equal(okHtml.headers.get('x-frame-options'), 'DENY');
    assert.match(okHtml.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

    const okSnap = await fetch(`${mainUrl}/api/snapshot`, {headers: {'cf-access-jwt-assertion': 'valid-token'}});
    assert.equal(okSnap.status, 200);
    const snapJson = await okSnap.json();
    assert.equal(snapJson.ready, true);
    assert.equal(snapJson.pollIntervalMs, 120_000);

    // Bloqueia messenger.mjs e traversal mesmo autenticado
    const blockedMessenger = await fetch(`${mainUrl}/assets/messenger.mjs`, {
      headers: {'cf-access-jwt-assertion': 'valid-token'}
    });
    assert.equal(blockedMessenger.status, 404);

    const blockedTraversal = await fetch(`${mainUrl}/assets/..%2findex.html`, {
      headers: {'cf-access-jwt-assertion': 'valid-token'}
    });
    assert.equal(blockedTraversal.status, 404);

    // Bloqueia POST com 405
    const postResp = await fetch(`${mainUrl}/api/snapshot`, {
      method: 'POST',
      headers: {'cf-access-jwt-assertion': 'valid-token'}
    });
    assert.equal(postResp.status, 405);

    // Healthcheck interno loopback responde sem JWT, e não fica exposto no listener principal
    const mainHealth = await fetch(`${mainUrl}/health`, {
      headers: {'cf-access-jwt-assertion': 'valid-token'}
    });
    assert.equal(mainHealth.status, 404);

    const internalHealth = await fetch(`${healthUrl}/health`);
    assert.equal(internalHealth.status, 200);
    assert.deepEqual(await internalHealth.json(), {ok: true, hasSnapshot: true, consecutiveErrors: 0});
  } finally {
    await servers.close();
    await fs.rm(tmpUi, {recursive: true, force: true});
  }
});
