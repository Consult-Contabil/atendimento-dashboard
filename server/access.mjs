import crypto from 'node:crypto';

function decodeBase64UrlJson(segment) {
  if (typeof segment !== 'string' || !segment) return null;
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function readCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      const value = part.slice(eq + 1).trim();
      if (!value) return '';
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return '';
}

function extractAccessToken(req) {
  const header = req?.headers?.['cf-access-jwt-assertion'];
  if (typeof header === 'string' && header.trim()) {
    return header.trim();
  }
  if (Array.isArray(header)) {
    const first = header.find(v => typeof v === 'string' && v.trim());
    if (first) return first.trim();
  }
  return readCookieValue(req?.headers?.cookie, 'CF_Authorization');
}

function matchesAudience(claimAud, expectedAud) {
  if (typeof claimAud === 'string') return claimAud === expectedAud;
  if (Array.isArray(claimAud)) return claimAud.includes(expectedAud);
  return false;
}

export function createAccessVerifier({
  teamDomain,
  aud,
  fetchImpl = fetch,
  certsUrl,
  clockSkewSec = 60,
  jwksCacheTtlMs = 15 * 60_000,
  kidRefreshCooldownMs = 10_000,
  now = () => Date.now()
}) {
  const normalizedDomain = String(teamDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  const expectedIssuer = `https://${normalizedDomain}`;
  const jwksEndpoint = certsUrl || `${expectedIssuer}/cdn-cgi/access/certs`;

  let keyMap = new Map();
  let jwksFetchedAt = 0;
  let lastForcedRefreshAt = 0;
  let inFlightJwks = null;

  async function refreshJwks(force = false) {
    const current = now();
    if (!force && keyMap.size > 0 && current - jwksFetchedAt < jwksCacheTtlMs) {
      return keyMap;
    }
    if (force && current - lastForcedRefreshAt < kidRefreshCooldownMs && keyMap.size > 0) {
      return keyMap;
    }
    if (inFlightJwks) return inFlightJwks;

    if (force) lastForcedRefreshAt = current;

    inFlightJwks = (async () => {
      const response = await fetchImpl(jwksEndpoint, {
        headers: {Accept: 'application/json'},
        signal: AbortSignal.timeout(10_000)
      });
      if (!response.ok) {
        throw new Error(`JWKS HTTP ${response.status}`);
      }
      const body = await response.json();
      const keys = Array.isArray(body?.keys) ? body.keys : [];
      const next = new Map();
      for (const jwk of keys) {
        if (typeof jwk?.kid !== 'string' || !jwk.kid || jwk.kty !== 'RSA') continue;
        try {
          const publicKey = crypto.createPublicKey({key: jwk, format: 'jwk'});
          next.set(jwk.kid, publicKey);
        } catch {
          // Ignore malformed JWK entries.
        }
      }
      if (next.size > 0) {
        keyMap = next;
        jwksFetchedAt = now();
      }
      return keyMap;
    })().finally(() => {
      inFlightJwks = null;
    });

    return inFlightJwks;
  }

  async function resolveKey(kid) {
    const currentKeys = await refreshJwks(false);
    if (currentKeys.has(kid)) return currentKeys.get(kid);
    const refreshed = await refreshJwks(true);
    return refreshed.get(kid) ?? null;
  }

  return async function verifyAccess(req) {
    const token = extractAccessToken(req);
    if (!token) return {ok: false};

    const parts = token.split('.');
    if (parts.length !== 3) return {ok: false};
    const [rawHeader, rawPayload, rawSignature] = parts;
    if (!rawHeader || !rawPayload || !rawSignature) return {ok: false};

    const header = decodeBase64UrlJson(rawHeader);
    const payload = decodeBase64UrlJson(rawPayload);
    if (!header || !payload) return {ok: false};

    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      return {ok: false};
    }

    const issuer = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
    if (issuer !== expectedIssuer) return {ok: false};
    if (!matchesAudience(payload.aud, aud)) return {ok: false};

    const nowSec = Math.floor(now() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return {ok: false};
    if (nowSec - clockSkewSec >= payload.exp) return {ok: false};
    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return {ok: false};
      if (nowSec + clockSkewSec < payload.nbf) return {ok: false};
    }

    let publicKey;
    try {
      publicKey = await resolveKey(header.kid);
    } catch {
      return {ok: false};
    }
    if (!publicKey) return {ok: false};

    let sigBuf;
    try {
      sigBuf = Buffer.from(rawSignature, 'base64url');
    } catch {
      return {ok: false};
    }
    if (!sigBuf.length) return {ok: false};

    const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8');
    const verified = crypto.verify('RSA-SHA256', signingInput, publicKey, sigBuf);
    if (!verified) return {ok: false};

    return {
      ok: true,
      sub: typeof payload.sub === 'string' ? payload.sub : null,
      email: typeof payload.email === 'string' ? payload.email : null
    };
  };
}
