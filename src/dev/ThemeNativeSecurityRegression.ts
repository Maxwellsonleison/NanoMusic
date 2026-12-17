import { themeManager } from "../extensions/manager/themeManager";
// Explicitly launched native regression entry, never imported by the product.
import { invoke, transformCallback } from "@tauri-apps/api/core";
import { connectLegacyWebChannel } from "../extensions/runtime/legacyWebChannel";
if (!import.meta.env.DEV)
  throw Error("Native regression entry is development only");
const results: Record<string, unknown> = {};
const show = () =>
  (document.getElementById("result")!.textContent = JSON.stringify(
    results,
    null,
    2,
  ));
async function save() {
  show();
  await invoke("write_acceptance_artifact", {
    sceneId: "theme-p2",
    fileName: "native-security.json",
    contents: Array.from(
      new TextEncoder().encode(JSON.stringify(results, null, 2)),
    ),
  });
}
try {
  let key: string | undefined;
  const original = window.fetch;
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const value = new Headers(init?.headers).get("Tauri-Invoke-Key");
    if (value) key = value;
    return original(input, init);
  }) as typeof fetch;
  results.main = await invoke("desktop_platform");
  window.fetch = original;
  await themeManager.initialize();
  if (themeManager.error) throw Error(themeManager.error);
  await themeManager.mutate("safe", { enabled: false });
  const staged = await themeManager.inspect(
    import.meta.env.VITE_THEME_TEST_PACKAGE,
  );
  await themeManager.install(staged.ticket);
  const pkg = staged.package;
  const entry = themeManager.snapshot.state.packages.find(
    (p) => p.id === pkg.manifest.id,
  )!;
  const version = entry.versions.find((v) => v.digest === pkg.digest)!;
  await themeManager.configure(
    entry.id,
    pkg.digest,
    [
      ...pkg.manifest.capabilities.required,
      ...pkg.manifest.capabilities.optional,
    ],
    version.settings,
  );
  await themeManager.activate(entry.id, pkg.digest);
  results.localThemeTrial =
    themeManager.snapshot.state.packages.find((p) => p.id === entry.id)
      ?.current === pkg.digest;
  const immediateBackend = themeManager.backend.bind(themeManager);
  themeManager.backend = (instance) => {
    const backend = immediateBackend(instance);
    return {
      ...backend,
      readAsset: async (path, signal) => {
        const bytes = await backend.readAsset(path, signal);
        await new Promise((resolve) => setTimeout(resolve, 150));
        return bytes;
      },
    };
  };
  const lateSession = await themeManager.open(entry.id, pkg.digest);
  themeManager.backend = immediateBackend;
  const lateAsset = lateSession.session.asset("assets/poster.png").then(
    () => "UNEXPECTED_SUCCESS",
    (error) => error.code,
  );
  await lateSession.session.dispose();
  const lateCode = await lateAsset;
  await themeManager.run(async () => undefined);
  const lateStats = lateSession.session.statistics;
  results.lateResource={code:lateCode,statistics:lateStats};
  results.lateResourceCancelled =
    lateCode === "CANCELLED" &&
    lateStats.pending === 0 &&
    lateStats.assetBytes === 0 &&
    lateStats.objectUrls === 0;
  await themeManager.mutate("remove", { id: entry.id });
  const bad = await themeManager.inspect(
    import.meta.env.VITE_THEME_TEST_BAD_PACKAGE,
  );
  await themeManager.install(bad.ticket);
  await themeManager.configure(
    bad.package.manifest.id,
    bad.package.digest,
    [
      ...bad.package.manifest.capabilities.required,
      ...bad.package.manifest.capabilities.optional,
    ],
    bad.package.defaults,
  );
  const realBackend = themeManager.backend.bind(themeManager);
  let injectedReads = 0;
  themeManager.backend = (instance) => {
    const backend = realBackend(instance);
    return {
      ...backend,
      readAsset: async (path, signal) => {
        const data = await backend.readAsset(path, signal);
        if (path.endsWith(".mp4")) {
          injectedReads++;
          return new Uint8Array(data.length);
        }
        return data;
      },
    };
  };
  let rejected = false;
  try {
    await themeManager.activate(bad.package.manifest.id, bad.package.digest);
  } catch {
    rejected = true;
  } finally {
    themeManager.backend = realBackend;
  }
  const failed = themeManager.snapshot.state.packages.find(
    (p) => p.id === bad.package.manifest.id,
  )!;
  results.decoderFault = {
    injection: "developer-only resource corruption after native inspection",
    injectedReads,
    rejected,
    approved: failed.current !== null,
    failures: failed.failures,
  };
  results.decoderFaultRejected =
    injectedReads > 0 &&
    rejected &&
    failed.current === null &&
    failed.failures === 1;
  await themeManager.mutate("remove", { id: failed.id });
  const extension = await themeManager.inspectExtension({ path: import.meta.env.VITE_THEME_TEST_STATIC_PACKAGE });
  await themeManager.install(extension.ticket);
  const pluginId = extension.package.id;
  await themeManager.mutate("toggle", { id: pluginId, enabled: true });
  if (!themeManager.snapshot.state.packages.some(item => item.api2 && item.id === pluginId && item.enabled)) {
    throw Error("Expected an enabled API 2.x package before the native IPC attack");
  }
  const resources = await invoke<any[]>("scan_visual_directory", {
    directory: import.meta.env.VITE_THEME_TEST_FIXTURES,
    kinds: ["web"],
  });
  results.resourceCount = resources.length;
  const a = resources.find(
      (r) =>
        r.title === "Native one" &&
        r.projectDirectory.startsWith(import.meta.env.VITE_THEME_TEST_FIXTURES),
    ),
    b = resources.find(
      (r) =>
        r.title === "Native two" &&
        r.projectDirectory.startsWith(import.meta.env.VITE_THEME_TEST_FIXTURES),
    );
  const one = await invoke<{ url: string; token: string }>(
    "open_web_visual_session",
    { resourceId: a.id },
  );
  const two = await invoke<{ url: string; token: string }>(
    "open_web_visual_session",
    { resourceId: b.id },
  );
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.style.cssText = "width:700px;height:300px";
  frame.src = one.url;
  document.body.appendChild(frame);
  const channel = connectLegacyWebChannel(frame, one.token, () => {
    results.handshake = true;
    channel.send({
      type: "media",
      playing: true,
      properties: { title: "Native test", artist: "NanoMusic" },
      timeline: { position: 1, duration: 30 },
    });
    channel.send({ type: "audio", value: Array(128).fill(0.25) });
    show();
  });
  const rawResults: Record<string, unknown> = {};
  const revision = themeManager.snapshot.state.revision;
  const commands = [
    ["main", "list_library", {}],
    ["themeManagement", "theme_repository", { request: { op: "snapshot" } }],
    ["pluginDisable", "theme_repository", { request: { op: "toggle", id: pluginId, revision, enabled: false } }],
    [
      "macSettings",
      "plugin:event|emit_to",
      {
        target: { kind: "WebviewWindow", label: "main" },
        event: "nanomusic://settings-command",
        payload: { action: "preference", key: "language", value: "en" },
      },
    ],
    ["webSession", "open_web_visual_session", { resourceId: b.id }],
  ];
  const raw = commands.map(([name, cmd, payload]) => ({
    cmd,
    payload,
    callback: transformCallback((value) => {
      rawResults[String(name)] = { allowed: true, value };
    }, true),
    error: transformCallback((error) => {
      rawResults[String(name)] = { allowed: false, error };
    }, true),
    options: { customProtocolIpcBlocked: true },
    __TAURI_INVOKE_KEY__: key,
  }));
  results.invokeKeyCaptured = Boolean(key);
  async function receiveAttackResult(event: MessageEvent) {
    if (event.source !== frame.contentWindow || !event.data?.testResult) return;
    window.removeEventListener("message", receiveAttackResult);
    results.web = event.data.testResult;
    results.rawIpc = Object.fromEntries(
      commands.map(([name]) => [
        String(name),
        rawResults[String(name)] ?? {
          allowed: false,
          error: "No callback after native subframe transport rejection",
        },
      ]),
    );
    try {
      const snapshot = await themeManager.mutate("snapshot");
      results.pluginMutationBlocked = snapshot.state.revision === revision &&
        snapshot.state.packages.some(item => item.id === pluginId && item.enabled);
      await themeManager.mutate("toggle", { id: pluginId, enabled: false });
      await themeManager.mutate("remove", { id: pluginId });
      await invoke("close_web_visual_session", { token: one.token });
      await invoke("close_web_visual_session", { token: two.token });
    } catch (error) {
      results.failure = String(error);
    } finally {
      channel.dispose();
      frame.remove();
      await save();
    }
  }
  window.addEventListener("message", receiveAttackResult);
  setTimeout(
    () =>
      frame.contentWindow?.postMessage(
        {
          test: "attack",
          other: two.url.replace("index.html", "own.txt"),
          otherId: b.id,
          raw,
        },
        "*",
      ),
    2000,
  );
  setTimeout(() => {
    if (!results.web) {
      results.failure = "timeout";
      void save();
    }
  }, 8000);
} catch (error) {
  results.failure = String(error);
  void save();
}
show();
