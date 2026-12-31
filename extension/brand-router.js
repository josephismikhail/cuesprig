import { connectionKey } from './app/connections.js';
import { linkedAccount, sessionKey } from './app/brand-sessions.js';
import { readRecord, readPostBrand } from './app/storage.js';
import { platforms, initializeVideoTransfer, receiveVideoChunk, finishVideoTransfer, fillTextFields } from './platforms.js';
import { transferVideo } from './transfer-video.js';
import { nativePort } from './native-port.js';

const get = async (area, key) => (await area.get(key))[key];

// Keep the profile token out of backups, the calendar and phone sync. Even
// installations whose first brand is called "default" get independent profiles.
export function brandRouter(browser, { connect = nativePort, record = readRecord, brandOf = readPostBrand } = {}) {
  const { local, session } = browser.storage;
  const sessions = new Map();
  const busy = new Set();
  const ready = session.get(null).then(rows => session.remove(Object.keys(rows).filter(key => key.startsWith('brand-window:'))));

  function acquire(brandId) {
    if (sessions.has(brandId)) return sessions.get(brandId);
    const opening = (async () => {
      const key = 'profile:' + brandId;
      let profile = await get(local, key);
      if (!profile) {
        profile = crypto.randomUUID();
        await local.set({ [key]: profile });
      }
      const active = new Map();
      const port = connect(browser, profile, platform => {
        if (sessions.get(brandId) !== opening) return;
        if (platform) {
          active.delete(platform);
          session.remove(sessionKey(brandId, platform));
        } else {
          sessions.delete(brandId);
          session.remove([...active.keys()].map(p => sessionKey(brandId, p)));
          active.clear();
        }
      });
      return { active, port, profile };
    })();
    sessions.set(brandId, opening);
    opening.catch(() => sessions.delete(brandId));
    return opening;
  }

  return async function route({ action, brandId, platform, id }) {
    await ready;
    if (!Object.hasOwn(platforms, platform) || typeof brandId !== 'string' || !brandId ||
        !await record('brands', brandId)) throw new Error('Select a valid brand and platform.');
    const key = connectionKey(brandId, platform);
    const stateKey = sessionKey(brandId, platform);
    if (busy.has(key)) throw new Error('Wait for this account to finish its current step.');
    busy.add(key);
    try {
      const saved = await get(local, key);
      const account = linkedAccount(saved);
      if (action === 'disconnect') {
        const existing = await sessions.get(brandId);
        if (existing?.active.has(platform)) throw new Error('Close this platform in the brand window before disconnecting.');
        await local.remove(key);
        return;
      }
      const linking = ['connect', 'check', 'confirm'].includes(action);
      if (linking && account) throw new Error('This platform is already connected.');
      if (!linking && !account) throw new Error('Connect this account in Edit brand first.');
      if (!['connect','check','confirm','prepare','send','fill','focus'].includes(action)) throw new Error('Unknown brand action.');
      const storedProfile = await get(local, 'profile:' + brandId);
      if (!linking && (!storedProfile || saved.profile !== storedProfile)) throw new Error('Brand profile changed. Reconnect this account.');
      const post = linking ? null : await record('posts', id);
      if (!linking && (!post || post.brandId !== brandId)) throw new Error('This post changed brands. Reopen it.');
      if (action === 'send' && !post.video?.size) throw new Error('Attach a video first.');
      const instance = await (['connect','send','prepare'].includes(action) ? acquire(brandId) : sessions.get(brandId));
      if (!instance) throw new Error('Open the brand window again.');
      const { port, active, profile } = instance;
      if (storedProfile && profile !== storedProfile) throw new Error('Close the previous brand window and reconnect.');
      const call = (method, fields) => port.call(method, platform, fields);
      let state = active.get(platform);
      const update = async changes => {
        if (!active.has(platform)) throw new Error('The brand window closed.');
        state = { ...state, ...changes };
        active.set(platform, state);
        await session.set({ [stateKey]: state });
      };
      if (state && (state.linking !== linking || (!linking && state.id !== id))) {
        throw new Error('Close the previous ' + platforms[platform].name + ' tab for this brand first.');
      }
      if (!state) {
        if (!['connect','send','prepare'].includes(action)) throw new Error('Open the brand window again.');
        state = linking ? { linking: true } : { linking: false, id };
        active.set(platform, state);
        try {
          await call('open', { upload: !linking, minimized: action === 'send' });
          await update({});
        } catch (error) {
          active.delete(platform);
          await session.remove(stateKey);
          if (!active.size) port.disconnect();
          throw error;
        }
      }
      if (action === 'focus' || action === 'prepare' || action === 'connect') return await call('focus');
      if (linking) {
        const candidate = await call('check');
        if (!candidate?.id || !candidate.name) {
          await update({ candidate: null });
          throw new Error('Sign in and open your own profile or channel in the brand window, then check again.');
        }
        if (action === 'check' || candidate.id !== state.candidate?.id) {
          await update({ candidate });
          if (action === 'confirm') throw new Error('The active account changed. Review it before linking.');
          return;
        }
        if (await get(local, 'profile:' + brandId) !== profile) throw new Error('Brand profile changed. Reconnect this account.');
        await call('close').catch(() => {});
        active.delete(platform);
        if (!active.size && await sessions.get(brandId) === instance) sessions.delete(brandId);
        await local.set({ [key]: { state: 'connected', account: candidate, isolated: true, profile, verifiedAt: Date.now() } });
        await session.remove(stateKey);
        return;
      }

      const verify = async () => {
        const current = await get(local, key);
        if (await get(local, 'profile:' + brandId) !== profile || current?.profile !== profile || linkedAccount(current)?.id !== account.id ||
            current.verifiedAt !== saved.verifiedAt || await brandOf(id) !== brandId) {
          throw new Error('The post or account changed. Reopen it before sending.');
        }
        return { accountId: account.id, platform };
      };
      const inject = async (fn, data) => {
        const identity = { accountId: account.id };
        if (fn === initializeVideoTransfer) return call('begin', identity);
        if (fn === receiveVideoChunk) return call('chunk', { ...identity, chunk: data });
        if (fn === finishVideoTransfer) return call('finish', data);
        if (fn === fillTextFields) return call('fill', data);
        return call('cancel', identity);
      };
      try {
        if (action === 'send') {
          if (state.transferred) throw new Error('This video is already in the editor.');
          await update({ running: true, message: 'Checking ' + account.name + '…' });
          let ready = false;
          for (let attempt = 0; attempt < 12; attempt++) {
            const detected = await call('check').catch(() => null);
            if (detected?.id && detected.id !== account.id) throw new Error('Wrong account. Expected ' + account.name + '. Nothing was attached.');
            if (detected?.id === account.id) { ready = true; break; }
            await new Promise(resolve => setTimeout(resolve, 400));
          }
          if (!ready) throw new Error('Could not verify ' + account.name + '. Open the brand window to sign in or check the account.');
          let last = -1;
          await transferVideo({ verify, inject }, post.video, percent => {
            if (last === percent) return;
            last = percent;
            return update({ message: 'Preparing video for ' + account.name + ' · ' + percent + '%' });
          });
          await update({ transferred: true, message: 'Video attached. Review it in the brand window.' });
        }
        const fields = await inject(fillTextFields, { ...await verify(), title: post.title, description: post.description || '' });
        await update({ running: false, message: (state.transferred ? 'Video attached. ' : '') +
          (fields?.length ? 'Review ' + account.name + ' and finish scheduling there.' : 'Open the editor, then choose Fill text.') });
      } catch (error) {
        if (active.has(platform)) await update({ running: false, message: (state.transferred ? 'Video attached. ' : '') + error.message });
        throw error;
      }
    } finally { busy.delete(key); }
  };
}
