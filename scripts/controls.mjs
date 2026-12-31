// These helpers are bundled into one function at build time. Only the host can
// choose the origin, and it can call only the following editor operations.
export function control(args) {
  const { origin, platform, accountId, action } = args;
  const ok = value => ({ ok: true, value });
  if (location.origin !== origin) return { error: 'Return to the platform and check the account.' };
  if (action === 'cancel') { delete globalThis.cuesprigUpload; return ok(true); }
  if (action === 'chunk') { receiveVideoChunk(args.chunk); return ok(true); }
  const account = detectAccount(platform, true);
  if (action === 'check') return ok(account && { id: account.id, name: account.name, url: account.url });
  if (!accountId || account?.id !== accountId) {
    delete globalThis.cuesprigUpload;
    return { error: 'Could not verify the linked account. Check the account in the brand window.' };
  }
  if (action === 'begin') {
    globalThis.cuesprigControl = control;
    return ok(initializeVideoTransfer());
  }
  if (action === 'finish' && finishVideoTransfer(args)) return ok(true);
  if (action === 'fill') {
    const fields = fillTextFields(args);
    if (fields) return ok(fields);
  }
  return { error: 'The account or editor changed. Check the brand window.' };
}
