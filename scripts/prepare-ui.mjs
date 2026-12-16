import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const ui = path.join(root,'dist','ui');
await rm(ui, {recursive: true, force: true});
await mkdir(path.join(ui,'assets'),{recursive:true});
const html = (await readFile(path.join(root,'index.html'),'utf8'))
  .replace('src="assets/demo.js"','src="assets/bridge.js"')
  .replace("connect-src 'none'","connect-src 'self' ipc: http://ipc.localhost");
await writeFile(path.join(ui,'index.html'),html);
for (const file of ['dashboard.css','dashboard.js','metrics.js','theme.js','live.js','fonts','bridge.js']) {
  await cp(path.join(root,'assets',file),path.join(ui,'assets',file),{recursive:true});
}
await cp(path.join(root,'integration','messenger.mjs'),path.join(ui,'assets','messenger.mjs'));
