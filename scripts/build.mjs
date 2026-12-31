import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectAccount } from '../public/connections.js';
import { control } from './controls.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = path.join(root, 'dist', 'cuesprig');
await mkdir(destination, { recursive: true });
await cp(path.join(root, 'public'), path.join(destination, 'app'), { recursive: true });
await cp(path.join(root, 'extension'), destination, { recursive: true });
const htmlPath = path.join(destination, 'app', 'index.html');
const html = await readFile(htmlPath, 'utf8');
await writeFile(htmlPath, html.replaceAll('href="/', 'href="./').replaceAll('src="/', 'src="./'));
// Bundle the exact same account checks in the Windows helper's isolated world.
const { initializeVideoTransfer, receiveVideoChunk, finishVideoTransfer, fillTextFields } = await import('../dist/cuesprig/platforms.js');
const helpers = [detectAccount, initializeVideoTransfer, receiveVideoChunk, finishVideoTransfer, fillTextFields, control];
await mkdir(path.join(destination, 'native'), { recursive: true });
await writeFile(path.join(destination, 'native', 'controls.js'),
  '(args => {\n' + helpers.join('\n') + '\nreturn control(args);\n})');
console.log('Built dist/cuesprig. Load this folder in chrome://extensions.');
