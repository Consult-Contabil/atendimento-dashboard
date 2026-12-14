import path from 'node:path';
import {fileURLToPath} from 'node:url';

const rootDir = fileURLToPath(new URL('../', import.meta.url));

function parsePositiveInt(raw, fallback, {min = 1, name} = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`Variável ${name || 'numérica'} inválida: deve ser inteiro positivo.`);
  }
  return Math.max(min, parsed);
}

function normalizeTeamDomain(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
}

function normalizeBaseUrl(raw, fallback) {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
  return value.replace(/\/+$/, '');
}

const VALID_AUTH_MODES = new Set(['auto', 'three-hop', 'two-hop']);

export function loadConfig(env = process.env) {
  const devDisableAuth = String(env.DEV_DISABLE_AUTH || '').trim() === 'true';
  const cfAccessTeamDomain = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN);
  const cfAccessAud = typeof env.CF_ACCESS_AUD === 'string' ? env.CF_ACCESS_AUD.trim() : '';

  if (!devDisableAuth && (!cfAccessTeamDomain || !cfAccessAud)) {
    throw new Error(
      'CF_ACCESS_TEAM_DOMAIN e CF_ACCESS_AUD são obrigatórios (use DEV_DISABLE_AUTH=true apenas para desenvolvimento local).'
    );
  }

  const authModeRaw = String(env.ONVIO_MESSENGER_AUTH_MODE || 'auto').trim().toLowerCase();
  if (!VALID_AUTH_MODES.has(authModeRaw)) {
    throw new Error('ONVIO_MESSENGER_AUTH_MODE inválido: use auto, three-hop ou two-hop.');
  }

  const port = parsePositiveInt(env.PORT, 4318, {min: 1, name: 'PORT'});
  const healthPort = parsePositiveInt(env.HEALTH_PORT, 4319, {min: 1, name: 'HEALTH_PORT'});
  if (port > 65535 || healthPort > 65535) {
    throw new Error('PORT e HEALTH_PORT devem estar entre 1 e 65535.');
  }

  const pollBusinessSec = parsePositiveInt(env.POLL_BUSINESS_SECONDS, 120, {
    min: 60,
    name: 'POLL_BUSINESS_SECONDS'
  });
  const pollOffhoursSec = parsePositiveInt(env.POLL_OFFHOURS_SECONDS, 900, {
    min: 60,
    name: 'POLL_OFFHOURS_SECONDS'
  });
  const directoryTtlSec = parsePositiveInt(env.DIRECTORY_TTL_SECONDS, 3600, {
    min: 300,
    name: 'DIRECTORY_TTL_SECONDS'
  });
  const requestTimeoutMs = parsePositiveInt(env.UPSTREAM_TIMEOUT_MS, 30_000, {
    min: 1000,
    name: 'UPSTREAM_TIMEOUT_MS'
  });

  const uiDirRaw = typeof env.UI_DIR === 'string' && env.UI_DIR.trim() ? env.UI_DIR.trim() : '';
  const uiDir = uiDirRaw ? path.resolve(uiDirRaw) : path.join(rootDir, 'dist', 'ui');

  const udsTokenFile =
    typeof env.ONVIO_UDS_TOKEN_FILE === 'string' && env.ONVIO_UDS_TOKEN_FILE.trim()
      ? env.ONVIO_UDS_TOKEN_FILE.trim()
      : '/run/onvio/uds.token';

  return {
    host: typeof env.HOST === 'string' && env.HOST.trim() ? env.HOST.trim() : '0.0.0.0',
    port,
    healthHost:
      typeof env.HEALTH_HOST === 'string' && env.HEALTH_HOST.trim()
        ? env.HEALTH_HOST.trim()
        : '127.0.0.1',
    healthPort,
    udsTokenFile,
    onvioBaseUrl: normalizeBaseUrl(env.ONVIO_BASE_URL, 'https://onvio.com.br'),
    gesttaApiUrl: normalizeBaseUrl(env.GESTTA_API_URL, 'https://api.gestta.com.br'),
    authMode: authModeRaw,
    cfAccessTeamDomain,
    cfAccessAud,
    devDisableAuth,
    pollBusinessMs: pollBusinessSec * 1000,
    pollOffhoursMs: pollOffhoursSec * 1000,
    directoryTtlMs: directoryTtlSec * 1000,
    requestTimeoutMs,
    uiDir
  };
}
