import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

test('Windows calendar links each brand once and routes subsequent actions outside the calendar profile', { timeout: 40000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brand-browser-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, 'extension');
  await cp(new URL('../dist/cuesprig/', import.meta.url), bundle, { recursive: true });
  const manifest = JSON.parse(await readFile(join(bundle,'manifest.json')));
  manifest.permissions = ['storage', 'nativeMessaging'];
  await writeFile(join(bundle,'manifest.json'), JSON.stringify(manifest));
  // Only the native transport is stubbed. No platform navigation or upload.
  await writeFile(join(bundle,'fixture.js'), `
    const accounts = new Map();
    globalThis.calls = [];
    chrome.runtime.connectNative = () => {
      let respond, close;
      return {
        onDisconnect: {addListener(fn) {close = fn;}},
        onMessage: {addListener(fn) {respond = fn;}},
        disconnect() {close();},
        postMessage(message) {
          const { id, action, profile } = message;
          if (!accounts.has(profile)) accounts.set(profile, 'test' + accounts.size);
          const name = accounts.get(profile);
          calls.push({ action, profile, account: message.accountId });
          respond({id, result: action === 'check' ? {id:name,name:'@' + name}
            : action === 'fill' ? ['description'] : true});
          if (action === 'close') close();
        }
      };
    };
  `);
  const background = join(bundle,'background.js');
  await writeFile(background, "import './fixture.js';\n" + await readFile(background,'utf8'));
  const context = await chromium.launchPersistentContext('', {channel:'chromium',
    args:[`--disable-extensions-except=${bundle}`,`--load-extension=${bundle}`]});
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('app/index.html', worker.url()).href);
  await page.evaluate(() => chrome.storage.local.set({
    'connection:default:instagram': {state:'connected',account:{id:'before',name:'@before'}}
  }));
  const click = name => page.getByRole('button', {name,exact:true}).click();
  const choose = () => page.getByRole('button', {name:/^Switch brand,/}).click();
  const link = async index => {
    await click('Connect Instagram');
    await page.locator('[data-check="instagram"]').waitFor();
    await page.reload();
    await page.locator('[data-check="instagram"]').click();
    await page.locator('[data-confirm="instagram"]').click();
    await page.getByText('@test' + index + ' · Linked').waitFor();
    await click('Close brand editor');
  };
  await choose();
  await click('Edit brand');
  await page.getByText('@before · Sign in again').waitFor();
  await link(0);
  await choose();
  await click('+ Add brand');
  await page.locator('#brand-name').fill('Second');
  await link(1);
  await click('Add a video post');
  await page.locator('#video-file').setInputFiles({name:'fixture.mp4',mimeType:'video/mp4',buffer:Buffer.from('fake video')});
  await page.getByLabel('YouTube Title').fill('Test video');
  await page.locator('#add-collaborator').waitFor();
  await click('Schedule Post');
  await page.getByRole('button',{name:/^Test video,/}).click();
  await click('Send to Instagram');
  await page.getByText(/Review @test1/).waitFor();
  const calls = await worker.evaluate(() => globalThis.calls);
  const opened = calls.filter(item => item.action === 'open');
  assert.notEqual(opened[0].profile, opened[1].profile);
  assert.equal(opened[1].profile, opened[2].profile);
  assert.equal(calls.find(item => item.action === 'finish').account,'test1');
  assert.equal(context.pages().some(tab => tab.url().includes('instagram.com')), false);
  assert.deepEqual(errors, []);
});
