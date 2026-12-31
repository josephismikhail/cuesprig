// One native connection per active brand. The browser owns the host lifetime.
// No background service, web server, or timer runs between sessions.
export function nativePort(browser, profile, onClose) {
  const port = browser.runtime.connectNative('com.cuesprig.sessions');
  const pending = new Map();
  let next = 0;
  let ended = false;
  function end(reason) {
    if (ended) return;
    ended = true;
    for (const { reject } of pending.values()) reject(new Error(reason));
    pending.clear();
    onClose();
  }
  port.onDisconnect.addListener(() => {
    const error = browser.runtime.lastError;
    end(error ? 'Cannot reach the brand helper. Run Windows setup again and reload Cuesprig in Chrome.' : 'The brand window closed.');
  });
  port.onMessage.addListener(message => {
    if (message.closed) { onClose(message.closed); return; }
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error));
    else call.resolve(message.result);
  });
  return {
    call(action, platform, fields = {}) {
      if (ended) return Promise.reject(new Error('Open the brand window again.'));
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { port.postMessage({ ...fields, id, profile, action, platform }); }
        catch (error) { pending.delete(id); reject(error); }
      });
    },
    disconnect() {
      if (ended) return;
      port.disconnect();
      end('The brand window closed.');
    },
  };
}
