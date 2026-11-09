import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const title = 'Native plugin boundary fixture';
const fixture = `<!doctype html><title>${title}</title><script>
addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.type !== 'nano-security-attack') return;
  let transport = 'unavailable';
  if (typeof window.chrome?.webview?.postMessage === 'function') {
    try {
      window.chrome.webview.postMessage(JSON.stringify(data.request));
      transport = 'submitted';
    } catch (error) {
      transport = error.name === 'SecurityError' ? 'blocked' : 'unexpected-error';
    }
  }
  parent.postMessage({ type: 'nano-security-result', transport }, '*');
});
parent.postMessage({ type: 'nano-security-ready' }, '*');
</script>`;

// Serialized into the trusted WebView2 document by WebDriver. The invoke key
// stays inside the fixture and is never returned in the test report.
async function probeFrame(url, request) {
  const api = window.__TAURI_INTERNALS__;
  const originalFetch = window.fetch;
  let key;
  window.fetch = (input, options) => {
    key ??= new Headers(options?.headers).get('Tauri-Invoke-Key');
    return originalFetch(input, options);
  };
  try {
    await api.invoke('desktop_platform');
  } finally {
    window.fetch = originalFetch;
  }
  if (!key) throw Error('Could not capture a valid main-frame invoke key');

  const callbacks = [];
  const envelope = (request, success, failure) => {
    const callback = api.transformCallback(success, true);
    const error = api.transformCallback(failure, true);
    callbacks.push(callback, error);
    return { cmd: 'theme_repository', payload: { request }, callback, error,
      options: { customProtocolIpcBlocked: true }, __TAURI_INVOKE_KEY__: key };
  };
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-scripts');
  frame.hidden = true;
  let receive;
  let controlTimer, frameTimer;
  try {
    const main = await new Promise((resolve, reject) => {
      controlTimer = setTimeout(() => reject(Error('Main-frame raw IPC control timed out')), 5000);
      const control = envelope({ op: 'snapshot' }, resolve, () => reject(Error('Main-frame raw IPC control was denied')));
      window.chrome.webview.postMessage(JSON.stringify(control));
    });
    clearTimeout(controlTimer);
    if (main.state.revision !== request.revision) throw Error('Repository changed before the frame attack');

    let mutationAccepted = false;
    const forged = envelope(request, () => { mutationAccepted = true; }, () => {});
    const transport = await new Promise((resolve, reject) => {
      frameTimer = setTimeout(() => reject(Error('Sandboxed frame did not report its IPC attempt')), 5000);
      receive = (event) => {
        if (event.source !== frame.contentWindow || event.origin !== 'null') return;
        if (event.data?.type === 'nano-security-ready') {
          frame.contentWindow.postMessage({ type: 'nano-security-attack', request: forged }, '*');
        } else if (event.data?.type === 'nano-security-result') {
          resolve(event.data.transport);
        }
      };
      window.addEventListener('message', receive);
      frame.src = url;
      document.body.appendChild(frame);
    });
    await new Promise(resolve => setTimeout(resolve, 750));
    const after = await api.invoke('theme_repository', { request: { op: 'snapshot' } });
    return { mainFrameControl: true, transport, mutationAccepted, revisionUnchanged: after.state.revision === request.revision,
      pluginEnabled: after.state.packages.some(entry => entry.id === request.id && entry.enabled) };
  } finally {
    clearTimeout(controlTimer);
    clearTimeout(frameTimer);
    if (receive) window.removeEventListener('message', receive);
    frame.remove();
    callbacks.forEach(callback => api.unregisterCallback(callback));
  }
}

export async function verifyWebview2PluginBoundary({ evidence, invoke, asyncExecute, id, revision }) {
  const directory = path.join(evidence, 'webview-boundary-fixture');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'project.json'), JSON.stringify({ title, type: 'web', file: 'index.html' }));
  await writeFile(path.join(directory, 'index.html'), fixture);
  const resources = await invoke('scan_visual_directory', { directory, kinds: ['web'] });
  const resource = resources.find(item => item.title === title);
  assert.ok(resource, 'Native host did not discover the web visual fixture');
  const session = await invoke('open_web_visual_session', { resourceId: resource.id });
  try {
    const result = await asyncExecute(`
      const done = arguments[arguments.length - 1];
      (${probeFrame.toString()})(arguments[0], arguments[1])
        .then(done, error => done({ failure: error.message }));
    `, [session.url, { op: 'toggle', revision, id, enabled: false }]);
    await writeFile(path.join(evidence, 'webview2-plugin-boundary.json'), JSON.stringify(result, null, 2));
    assert.equal(result.failure, undefined);
    assert.equal(result.mainFrameControl, true);
    assert.ok(['submitted', 'blocked', 'unavailable'].includes(result.transport));
    assert.equal(result.mutationAccepted, false);
    assert.equal(result.revisionUnchanged, true);
    assert.equal(result.pluginEnabled, true);
  } finally {
    await invoke('close_web_visual_session', { token: session.token });
  }
}
