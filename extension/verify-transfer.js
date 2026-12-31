import { connectionKey, detectAccount } from './app/connections.js';
import { readHandoff } from './app/handoffs.js';
import { readPostBrand } from './app/storage.js';
import { fillTextFields, isTransferTab, platforms } from './platforms.js';

export async function linkedAccountId(browser, brandId, platform) {
  const key = connectionKey(brandId, platform);
  const connection = (await browser.storage.local.get(key))[key];
  const id = connection?.account?.id;
  if (!brandId || connection?.state !== 'connected' || typeof id !== 'string' || !id.trim()) {
    throw new Error(`Connect ${platforms[platform].name} to this brand before sending.`);
  }
  if (connection.isolated === true) throw new Error('Use this brand’s separate browser session from Cuesprig.');
  return id;
}

// Pin the post, brand, linked account and document for one action. A matching
// tab and hostname alone say nothing about which account is active there.
export function verifiedTransfer(browser, post, platform, tabId, { documentId, accountId } = {}) {
  const target = () => documentId ? { tabId, documentIds: [documentId] } : { tabId };
  async function verify() {
    const [brandId, linkedId, pending, tab] = await Promise.all([
      readPostBrand(post.id), linkedAccountId(browser, post.brandId, platform),
      readHandoff(browser, tabId), browser.tabs.get(tabId),
    ]);
    if (!brandId || brandId !== post.brandId || pending?.brandId !== brandId ||
        pending.id !== post.id || pending.platform !== platform || !isTransferTab(pending, tab)) {
      throw new Error('The post or destination changed. Start again from the calendar.');
    }
    if (accountId && accountId !== linkedId) throw new Error('The linked account changed. Start again from the calendar.');
    accountId = linkedId;
    const [detected] = await browser.scripting.executeScript({ target: target(), func: detectAccount, args: [platform, true] });
    if (!detected?.documentId || !detected.result?.id) {
      throw new Error(`Could not verify the active ${platforms[platform].name} account. Check the account and try again.`);
    }
    if (detected.result.id !== accountId) throw new Error(`Switch to this brand’s linked ${platforms[platform].name} account and try again.`);
    documentId = detected.documentId;
    return { platform, accountId };
  }
  async function inject(func, ...args) {
    if (!documentId) throw new Error('Check the upload tab and try again.');
    const [result] = await browser.scripting.executeScript({ target: target(), func, args });
    if (result?.documentId !== documentId) throw new Error('The upload tab changed. Start again from the calendar.');
    return result.result;
  }
  async function fillText() {
    const identity = await verify();
    const fields = await inject(fillTextFields, { ...identity, title: post.title, description: post.description });
    if (!Array.isArray(fields)) throw new Error('Could not verify the account while filling the editor. Check the account and try again.');
    return fields;
  }
  return { verify, inject, fillText };
}
