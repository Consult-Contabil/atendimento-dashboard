import fs from 'node:fs/promises';

const GESTTA_HOST_SUFFIX = 'gestta.com.br';
const FALLBACK_TTL_MS = 15 * 60_000;
const REFRESH_SLACK_MS = 5 * 60_000;

export function isAllowedMessengerPath(path) {
  if (typeof path !== 'string' || !path) return false;
  if (
    path === '/messenger-admin/auth/me' ||
    path === '/attendance-core/conversation/attendance/all' ||
    path === '/messenger-admin/company/department' ||
    path === '/messenger-admin/company/department?limit=200' ||
    path === '/messenger-admin/company/user' ||
    path === '/messenger-admin/company/user?active=true&limit=200'
  ) {
    return true;
  }

  const prefix = '/attendance-core/conversation/';
  const marker = '/message?page=';
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  const idx = rest.indexOf(marker);
  if (idx <= 0) return false;

  const id = rest.slice(0, idx);
  const pagePart = rest.slice(idx + marker.length);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return false;
  if (!pagePart.endsWith('&limit=30')) return false;

  const pageNumRaw = pagePart.slice(0, -'&limit=30'.length);
  if (!/^\d+$/.test(pageNumRaw)) return false;
  return Number(pageNumRaw) > 0;
}

function normalizeJwt(raw) {
  const trimmed = String(raw || '').trim();
  if (/^jwt\s+/i.test(trimmed)) {
    return 'JWT ' + trimmed.slice(4).trim();
  }
  return 'JWT ' + trimmed;
}

function parseGesttaRedirect(location) {
  let url;
  try {
    url = new URL(location);
  } catch {
    throw createUpstreamError(502, 'Redirect de autenticação inválido.', 'invalid_redirect');
  }
  const host = url.hostname.toLowerCase();
  const trusted = host === GESTTA_HOST_SUFFIX || host.endsWith('.' + GESTTA_HOST_SUFFIX);
  if (url.protocol !== 'https:' || !trusted) {
    throw createUpstreamError(502, 'Redirect de autenticação inválido.', 'untrusted_redirect');
  }
  return url;
}

function findRedirectParam(url, name) {
  if (url.searchParams.has(name)) {
    return url.searchParams.get(name);
  }
  const hash = url.hash ? url.hash.replace(/^#/, '') : '';
  if (!hash) return null;

  const direct = new URLSearchParams(hash);
  if (direct.has(name)) return direct.get(name);

  const qIdx = hash.indexOf('?');
  if (qIdx >= 0) {
    const nested = new URLSearchParams(hash.slice(qIdx + 1));
    if (nested.has(name)) return nested.get(name);
  }
  return null;
}

export function extractGesttaJwtFromLocation(location) {
  const url = parseGesttaRedirect(location);
  const token = findRedirectParam(url, 'token');
  if (typeof token === 'string' && token.trim()) {
    return normalizeJwt(token);
  }
  throw createUpstreamError(502, 'JWT Gestta não encontrado no redirect.', 'missing_gestta_jwt');
}

export function extractMessengerAuthFromLocation(location) {
  const url = parseGesttaRedirect(location);
  const fragment = url.hash || '';
  const path = url.pathname || '';

  if (fragment.includes('/auth/error') || path.includes('/auth/error')) {
    const code = (findRedirectParam(url, 'code') || '').trim();
    const message = (findRedirectParam(url, 'message') || '').trim();
    const parsedCode = /^\d+$/.test(code) ? Number(code) : 502;
    const status = parsedCode >= 400 && parsedCode <= 599 ? parsedCode : 502;
    const detail = [code, message].filter(Boolean).join(': ') || 'erro não especificado';
    throw createUpstreamError(
      status,
      `O Messenger recusou a autenticação (${detail}).`,
      'messenger_auth_error'
    );
  }

  const token = findRedirectParam(url, 'token');
  if (typeof token === 'string' && token.trim()) {
    const envRaw = findRedirectParam(url, 'env');
    const onvioEnv = typeof envRaw === 'string' && envRaw.trim() ? envRaw.trim() : null;
    return {
      jwt: normalizeJwt(token),
      onvioEnv
    };
  }

  if (fragment.includes('/auth/onboarding/pending')) {
    throw createUpstreamError(
      403,
      'O Messenger ainda está com o onboarding pendente para esta conta.',
      'onboarding_pending'
    );
  }

  throw createUpstreamError(502, 'JWT do Messenger não encontrado no redirect.', 'missing_messenger_jwt');
}

function readJwtExpiryMs(authorizationHeader, nowMs) {
  try {
    const bare = authorizationHeader.replace(/^JWT\s+/i, '').trim();
    const parts = bare.split('.');
    if (parts.length >= 2) {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
        return payload.exp * 1000;
      }
    }
  } catch {
    // Non-JWT or unreadable exp falls back to short lifetime.
  }
  return nowMs + FALLBACK_TTL_MS;
}

function createUpstreamError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function createOnvioMessengerClient({
  udsTokenFile,
  onvioBaseUrl = 'https://onvio.com.br',
  gesttaApiUrl = 'https://api.gestta.com.br',
  authMode = 'auto',
  fetchImpl = fetch,
  timeoutMs = 30_000,
  now = () => Date.now()
}) {
  const cleanOnvioBase = onvioBaseUrl.replace(/\/+$/, '');
  const cleanGesttaBase = gesttaApiUrl.replace(/\/+$/, '');

  let cachedAuth = null; // { jwt, onvioEnv, expiresAtMs }
  let renewPromise = null;
  let lastFailedUdsMtimeMs = null;
  let lastReadUdsMtimeMs = null;

  async function readUdsFromFile() {
    let stat;
    try {
      stat = await fs.stat(udsTokenFile);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw createUpstreamError(
          503,
          'Arquivo uds.token ainda não encontrado no servidor.',
          'uds_missing'
        );
      }
      throw createUpstreamError(503, 'Não foi possível acessar o arquivo uds.token.', 'uds_unreadable');
    }

    let raw;
    try {
      raw = await fs.readFile(udsTokenFile, 'utf8');
    } catch {
      throw createUpstreamError(503, 'Não foi possível ler o arquivo uds.token.', 'uds_unreadable');
    }

    const token = raw.trim();
    if (!token) {
      throw createUpstreamError(503, 'Arquivo uds.token está vazio.', 'uds_empty');
    }
    return {token, mtimeMs: stat.mtimeMs};
  }

  async function fetchNoRedirect(url, init = {}) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: 'manual',
        signal: timeoutSignal
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw createUpstreamError(504, 'Tempo esgotado ao consultar o serviço Onvio/Gestta.', 'upstream_timeout');
      }
      throw createUpstreamError(503, 'Falha de rede ao acessar o serviço Onvio/Gestta.', 'upstream_network');
    }
  }

  async function exchangeTwoHop(ssoToken) {
    const redirectUrl = new URL(`${cleanGesttaBase}/messenger-dominio/auth/redirect`);
    redirectUrl.searchParams.set('token', ssoToken);
    const resp = await fetchNoRedirect(redirectUrl.toString());
    const location = resp.headers.get('location');
    if (!location) {
      throw createUpstreamError(
        resp.status >= 400 ? resp.status : 502,
        `O Messenger não confirmou o redirecionamento de login (HTTP ${resp.status}).`,
        'messenger_redirect_missing'
      );
    }
    return extractMessengerAuthFromLocation(location);
  }

  async function exchangeThreeHop(ssoToken) {
    const coreRedirectUrl = new URL(`${cleanGesttaBase}/dominio/auth/redirect`);
    coreRedirectUrl.searchParams.set('token', ssoToken);
    const coreResp = await fetchNoRedirect(coreRedirectUrl.toString());
    const coreLocation = coreResp.headers.get('location');
    if (!coreLocation) {
      throw createUpstreamError(
        coreResp.status >= 400 ? coreResp.status : 502,
        `O Gestta não confirmou o redirecionamento de login (HTTP ${coreResp.status}).`,
        'gestta_redirect_missing'
      );
    }
    const coreJwt = extractGesttaJwtFromLocation(coreLocation);
    const coreBare = coreJwt.replace(/^JWT\s+/i, '').trim();

    const msgRedirectUrl = new URL(`${cleanGesttaBase}/messenger-admin/auth/redirect`);
    msgRedirectUrl.searchParams.set('token', coreBare);
    const msgResp = await fetchNoRedirect(msgRedirectUrl.toString());
    const msgLocation = msgResp.headers.get('location');
    if (!msgLocation) {
      throw createUpstreamError(
        msgResp.status >= 400 ? msgResp.status : 502,
        `O Messenger não confirmou o redirecionamento de login (HTTP ${msgResp.status}).`,
        'messenger_redirect_missing'
      );
    }
    return extractMessengerAuthFromLocation(msgLocation);
  }

  async function exchangeUdsForMessengerAuth() {
    const {token: uds, mtimeMs} = await readUdsFromFile();
    lastReadUdsMtimeMs = mtimeMs;

    const ssoResp = await fetchNoRedirect(`${cleanOnvioBase}/api/security/v1/jwt/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `UDSLongToken ${uds}`,
        Accept: 'application/json'
      }
    });

    if (ssoResp.status !== 201) {
      if (ssoResp.status === 401 || ssoResp.status === 403) {
        lastFailedUdsMtimeMs = mtimeMs;
      }
      throw createUpstreamError(
        ssoResp.status,
        `O Onvio recusou a sessão ao emitir SSO (HTTP ${ssoResp.status}).`,
        'onvio_sso_rejected'
      );
    }

    let ssoJson;
    try {
      ssoJson = await ssoResp.json();
    } catch {
      throw createUpstreamError(502, 'Resposta de autenticação do Onvio incompleta.', 'onvio_sso_invalid');
    }

    const ssoToken = typeof ssoJson?.token === 'string' ? ssoJson.token.trim() : '';
    if (!ssoToken) {
      throw createUpstreamError(502, 'Resposta de autenticação do Onvio sem token SSO.', 'onvio_sso_empty');
    }

    let authResult;
    if (authMode === 'two-hop') {
      authResult = await exchangeTwoHop(ssoToken);
    } else if (authMode === 'three-hop') {
      authResult = await exchangeThreeHop(ssoToken);
    } else {
      try {
        authResult = await exchangeThreeHop(ssoToken);
      } catch (err) {
        if (err?.status === 401 || err?.status === 403) throw err;
        authResult = await exchangeTwoHop(ssoToken);
      }
    }

    lastFailedUdsMtimeMs = null;
    return {
      jwt: authResult.jwt,
      onvioEnv: authResult.onvioEnv,
      expiresAtMs: readJwtExpiryMs(authResult.jwt, now())
    };
  }

  function isTokenFresh(auth) {
    return auth !== null && now() < auth.expiresAtMs - REFRESH_SLACK_MS;
  }

  async function ensureAuth(rejectedJwt = null) {
    if (cachedAuth && (rejectedJwt ? cachedAuth.jwt !== rejectedJwt : isTokenFresh(cachedAuth))) {
      return cachedAuth;
    }

    if (renewPromise) {
      const next = await renewPromise;
      if (rejectedJwt && next.jwt === rejectedJwt) {
        // Another refresh finished without replacing the rejected token; fall through to re-exchange.
      } else {
        return next;
      }
    }

    renewPromise = (async () => {
      if (cachedAuth && (rejectedJwt ? cachedAuth.jwt !== rejectedJwt : isTokenFresh(cachedAuth))) {
        return cachedAuth;
      }
      const nextAuth = await exchangeUdsForMessengerAuth();
      cachedAuth = nextAuth;
      return nextAuth;
    })().finally(() => {
      renewPromise = null;
    });

    return renewPromise;
  }

  async function get(path) {
    if (!isAllowedMessengerPath(path)) {
      throw createUpstreamError(400, 'Consulta Messenger fora da lista permitida.', 'disallowed_path');
    }

    let rejectedJwt = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = await ensureAuth(rejectedJwt);
      const headers = {
        Authorization: auth.jwt,
        Accept: 'application/json'
      };
      if (auth.onvioEnv) {
        headers['X-Onvio-Env'] = auth.onvioEnv;
      }

      const resp = await fetchNoRedirect(`${cleanGesttaBase}${path}`, {
        method: 'GET',
        headers
      });

      if (resp.status === 401 && attempt === 0) {
        rejectedJwt = auth.jwt;
        if (cachedAuth?.jwt === auth.jwt) cachedAuth = null;
        continue;
      }

      if (resp.status === 401) {
        throw createUpstreamError(401, 'Sessão Messenger recusada após renovação.', 'messenger_unauthorized');
      }

      if (!resp.ok) {
        throw createUpstreamError(
          resp.status,
          `O Messenger não concluiu a consulta (HTTP ${resp.status}).`,
          resp.status === 429 ? 'rate_limited' : 'messenger_http_error'
        );
      }

      try {
        return await resp.json();
      } catch {
        throw createUpstreamError(502, 'O Messenger retornou dados em formato inválido.', 'messenger_invalid_json');
      }
    }

    throw createUpstreamError(401, 'Sessão Messenger expirada.', 'messenger_unauthorized');
  }

  async function hasTokenFileChangedSinceFailure() {
    if (lastFailedUdsMtimeMs === null) return false;
    try {
      const stat = await fs.stat(udsTokenFile);
      return stat.mtimeMs !== lastFailedUdsMtimeMs && stat.size > 0;
    } catch {
      return false;
    }
  }

  return {
    get,
    hasTokenFileChangedSinceFailure,
    getState: () => ({
      hasAuth: cachedAuth !== null,
      lastReadUdsMtimeMs,
      lastFailedUdsMtimeMs
    })
  };
}
