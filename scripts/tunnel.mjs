import {existsSync} from 'node:fs';
import {execFileSync, spawn} from 'node:child_process';
import path from 'node:path';

const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) {
  console.error('Variável LOCALAPPDATA não encontrada. Este script requer Windows.');
  process.exit(1);
}

const dpapiFile = path.join(localAppData, 'ContabilPulse', 'tunnel-token.dpapi');
if (!existsSync(dpapiFile)) {
  console.error('Token do túnel não encontrado em: ' + dpapiFile);
  console.error('Gere e proteja o token com DPAPI antes de iniciar o túnel.');
  process.exit(1);
}

const psScript = [
  '$enc = (Get-Content -Raw -LiteralPath $env:CONTABILPULSE_DPAPI_FILE).Trim()',
  '$sec = ConvertTo-SecureString -String $enc',
  '$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)',
  'try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }'
].join('; ');

let token;
try {
  token = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
    env: {...process.env, CONTABILPULSE_DPAPI_FILE: dpapiFile},
    encoding: 'utf8',
    windowsHide: true
  }).trim();
} catch (error) {
  console.error('Não foi possível descriptografar o token do túnel via DPAPI:', error.message);
  process.exit(1);
}

if (!token) {
  console.error('O arquivo de token DPAPI está vazio.');
  process.exit(1);
}

const defaultBin = path.join(localAppData, 'Programs', 'cloudflared', 'cloudflared.exe');
const cloudflaredBin = existsSync(defaultBin) ? defaultBin : 'cloudflared';
const webPort = process.env.CONTABILPULSE_WEB_PORT || '4318';

console.log('Iniciando túnel seguro ContábilPulse -> https://onvio.consultcontabil.com (origem local 127.0.0.1:' + webPort + ')');
console.log('Mantenha o aplicativo ContábilPulse aberto e autenticado no Onvio para alimentar o painel web.');

const child = spawn(cloudflaredBin, ['tunnel', '--no-autoupdate', 'run'], {
  stdio: 'inherit',
  env: {...process.env, TUNNEL_TOKEN: token}
});

token = '';

const forward = signal => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));

child.on('error', error => {
  console.error('Falha ao iniciar o cloudflared (' + cloudflaredBin + '):', error.message);
  process.exit(1);
});

child.on('exit', code => {
  process.exit(code ?? 0);
});
