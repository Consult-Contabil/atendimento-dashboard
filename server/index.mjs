import {createReader} from '../integration/messenger.mjs';
import {createAccessVerifier} from './access.mjs';
import {createServers} from './app.mjs';
import {loadConfig} from './config.mjs';
import {createOnvioMessengerClient} from './onvio.mjs';
import {createSnapshotPoller} from './poller.mjs';

const config = loadConfig();

const verifyAccess = config.devDisableAuth
  ? async () => ({ok: true})
  : createAccessVerifier({
      teamDomain: config.cfAccessTeamDomain,
      aud: config.cfAccessAud
    });

const client = createOnvioMessengerClient({
  udsTokenFile: config.udsTokenFile,
  onvioBaseUrl: config.onvioBaseUrl,
  gesttaApiUrl: config.gesttaApiUrl,
  authMode: config.authMode,
  timeoutMs: config.requestTimeoutMs
});

const reader = createReader({directoryTtlMs: config.directoryTtlMs});
const poller = createSnapshotPoller({
  client,
  reader,
  pollBusinessMs: config.pollBusinessMs,
  pollOffhoursMs: config.pollOffhoursMs
});

const servers = await createServers({config, poller, verifyAccess});
await servers.listen();
poller.start();

console.log(
  `ContábilPulse Web ouvindo em ${config.host}:${config.port} (healthcheck interno em ${config.healthHost}:${config.healthPort}, auth=${config.devDisableAuth ? 'disabled-dev' : 'cloudflare-access'})`
);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Encerrando ContábilPulse Web (${signal})...`);
  poller.stop();
  await servers.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
