import assert from 'node:assert/strict';
import test from 'node:test';

// The Windows build opts into isolated sessions through its manifest.
globalThis.chrome = { runtime: { getManifest: () => ({ permissions: ['nativeMessaging'] }) } };
const { brandRouter } = await import('../dist/cuesprig/brand-router.js');
delete globalThis.chrome;

function area(rows) {
  return {
    async get(key) { return structuredClone(key === null ? rows : { [key]: rows[key] }); },
    async set(values) { Object.assign(rows, structuredClone(values)); },
    async remove(keys) { for (const key of [keys].flat()) delete rows[key]; },
  };
}

function fixture() {
  const local = {};
  const session = { 'brand-window:lost:youtube': { running: true }, unrelated: true };
  const records = { brands: {}, posts: {} };
  for (const brandId of ['first', 'second']) {
    records.brands[brandId] = { id: brandId };
    records.posts[brandId] = {
      id: brandId, brandId, title: brandId + ' title',
      video: new File([brandId], brandId + '.mp4', { type: 'video/mp4' }),
    };
  }
  const accounts = new Map();
  const ports = new Map();
  const calls = [];
  const events = {};
  function connect(browser, profile, onClose) {
    const tabs = new Set();
    function close(platform) {
      if (platform) {
        tabs.delete(platform);
        onClose(platform);
      }
      if (!platform || !tabs.size) {
        ports.delete(profile);
        onClose();
      }
    }
    ports.set(profile, { close });
    return {
      disconnect: () => close(),
      async call(action, platform, fields) {
        calls.push({ action, profile, platform, ...fields });
        await events[action]?.();
        if (action === 'open') tabs.add(platform);
        if (action === 'check') return structuredClone(accounts.get(profile));
        if (action === 'close') close(platform);
        if (action === 'fill') return ['title'];
        return true;
      },
    };
  }
  const route = brandRouter({ storage: { local: area(local), session: area(session) } }, {
    connect,
    // Node 22's structuredClone turns File into Blob and loses its filename.
    // Copy each record while keeping the immutable File, as in browser storage.
    record: async (store, id) => {
      const record = records[store][id];
      return record && { ...record };
    },
    brandOf: async id => records.posts[id]?.brandId,
  });
  const act = (action, brandId = 'first', id = brandId) => route({ action, brandId, id, platform: 'youtube' });
  async function link(brandId = 'first') {
    await act('connect', brandId);
    const profile = local['profile:' + brandId];
    accounts.set(profile, { id: 'UC' + brandId, name: brandId });
    await act('check', brandId);
    await act('confirm', brandId);
    return profile;
  }
  return { local, session, records, ports, accounts, calls, events, act, link };
}

test('two brands use independent profiles and reopen the right channel for each video', async () => {
  const { act, link, session, ports, calls } = fixture();
  const [first, second] = await Promise.all([link('first'), link('second')]);
  assert.notEqual(first, second);
  assert.deepEqual(session, { unrelated: true });
  await Promise.all([act('send', 'first'), act('send', 'second')]);
  for (const [brand, profile] of [['first', first], ['second', second]]) {
    const sent = calls.filter(call => call.profile === profile);
    const chunk = sent.find(call => call.action === 'chunk');
    assert.equal(Buffer.from(chunk.chunk, 'base64').toString(), brand);
    const finish = sent.find(call => call.action === 'finish');
    assert.equal(finish.accountId, 'UC' + brand);
    assert.equal(finish.name, brand + '.mp4');
    assert.equal(sent.find(call => call.action === 'fill').title, brand + ' title');
    assert.equal(session['brand-window:' + brand + ':youtube'].transferred, true);
  }
  await assert.rejects(act('send'), /already in the editor/);
  await assert.rejects(act('disconnect'), /Close/);
  ports.get(first).close();
  assert.equal(session['brand-window:first:youtube'], undefined);
  assert.equal(session['brand-window:second:youtube'].transferred, true);
  await act('disconnect');
  await assert.rejects(act('send'), /Connect/);
  assert.equal(calls.filter(call => call.action === 'finish').length, 2);
});

test('confirmation requires the same account and sending rejects a different channel', async () => {
  const { act, local, accounts, calls, session } = fixture();
  await act('connect');
  const profile = local['profile:first'];
  await assert.rejects(act('check'), /Sign in/);
  accounts.set(profile, { id: 'UCfirst', name: 'First' });
  await act('check');
  accounts.set(profile, { id: 'UCsecond', name: 'Second' });
  await assert.rejects(act('confirm'), /active account changed/);
  assert.equal(local['connection:first:youtube'], undefined);
  assert.equal(session['brand-window:first:youtube'].candidate.id, 'UCsecond');
  await act('confirm');
  accounts.set(profile, { id: 'UCfirst', name: 'First' });
  await assert.rejects(act('send'), /Wrong account/);
  assert.equal(calls.some(call => call.action === 'begin'), false);
  assert.equal(session['brand-window:first:youtube'].running, false);
});

test('legacy connections, stale profiles and cross-brand posts cannot open a send destination', async () => {
  const { act, link, local, calls } = fixture();
  local['connection:first:youtube'] = { state: 'connected', account: { id: 'UClegacy' } };
  await assert.rejects(act('send'), /Connect/);
  await link();
  await assert.rejects(act('send', 'first', 'second'), /changed brands/);
  local['profile:first'] = crypto.randomUUID();
  await assert.rejects(act('prepare'));
  assert.equal(calls.some(call => call.action === 'open' && call.upload), false);
});

for (const [reason, change] of [
  ['reassigned post', f => { f.records.posts.first.brandId = 'second'; }],
  ['relinked account', f => { f.local['connection:first:youtube'].verifiedAt++; }],
  ['disconnected account', f => { delete f.local['connection:first:youtube']; }],
  ['replaced profile', f => { f.local['profile:first'] = crypto.randomUUID(); }],
]) {
  test('staged video is discarded before assignment after a ' + reason, async () => {
    const f = fixture();
    await f.link();
    f.events.chunk = () => change(f);
    await assert.rejects(f.act('send'));
    assert.ok(f.calls.some(call => call.action === 'cancel'));
    assert.equal(f.calls.some(call => ['finish', 'fill'].includes(call.action)), false);
    assert.equal(f.session['brand-window:first:youtube'].running, false);
  });
}

test('a changed account after attachment blocks text and records the actual video state', async () => {
  const { act, link, local, events, calls, session } = fixture();
  await link();
  events.finish = () => { local['connection:first:youtube'].account.id = 'UCother'; };
  await assert.rejects(act('send'), /changed/);
  assert.equal(calls.some(call => call.action === 'fill'), false);
  assert.equal(session['brand-window:first:youtube'].transferred, true);
  assert.equal(session['brand-window:first:youtube'].running, false);
});

test('a helper launch failure clears the pending window and allows retry', async () => {
  const { act, link, session, events, ports } = fixture();
  events.open = () => { throw new Error('Helper unavailable'); };
  await assert.rejects(act('connect'), /Helper unavailable/);
  assert.deepEqual(session, { unrelated: true });
  assert.equal(ports.size, 0);
  delete events.open;
  await link();
  assert.deepEqual(session, { unrelated: true });
});

test('closing a brand window during transfer releases its session without attaching the video', async () => {
  const { act, link, events, ports, calls, session } = fixture();
  const profile = await link();
  events.chunk = () => ports.get(profile).close();
  await assert.rejects(act('send'), /closed/);
  assert.equal(calls.some(call => call.action === 'finish'), false);
  assert.deepEqual(session, { unrelated: true });
  delete events.chunk;
  await act('send');
  assert.equal(calls.filter(call => call.action === 'finish').length, 1);
});
