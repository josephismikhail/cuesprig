import { requiresHelper } from './session-config.js';
const nativePermission = Boolean(globalThis.chrome?.runtime?.getManifest?.().permissions?.includes('nativeMessaging'));
export const isolated = requiresHelper || nativePermission;
export const sessionKey = (brandId, platform) => 'brand-window:' + brandId + ':' + platform;
export const linkedAccount = connection => connection?.state === 'connected' &&
  Boolean(connection.isolated) === isolated && connection.account?.id ? connection.account : null;

export async function brandAction(action, brandId, platform, id) {
  if (!nativePermission) throw new Error('Open chrome://extensions, click Reload on Cuesprig, then reopen the calendar.');
  const reply = await chrome.runtime.sendMessage({ type: 'cuesprig:brand', action, brandId, platform, id });
  if (!reply?.ok) throw new Error(reply?.error || 'Reload Cuesprig in Chrome and try again.');
}
