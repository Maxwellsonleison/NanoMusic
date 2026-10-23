import { SCENE_RUNTIME_DIAGNOSTIC_HOOKS } from "../lib/scene/sceneDiagnosticHooks";
// Explicit packaged QA entry: complete, unchanged main/App in production mode,
// real Tauri IPC, asset protocol, web sessions, video streams and Scene runtime.
// This entry is absent from the ordinary product build.
import { installNativeCoexistenceProbe } from "./nativeCoexistenceProbe";
import { nativeIdentitySnapshot } from "./nativeIdentitySnapshot";
import { invoke } from "@tauri-apps/api/core";
import { getIdentifier } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo } from "@tauri-apps/api/event";
import { writePreference, readPreference } from "../lib/preferences";
import { themeManager as manager } from "../extensions/manager/themeManager";
import {
  emptyPluginSelection,
  type PluginSelectionV2,
} from "../extensions/manager/selection";
import { visualSchedulerDiagnostics } from "../lib/macVisualPolicy";
import type { ExternalVisualResource } from "../lib/visualLibrary";
declare const __NATIVE_COEXISTENCE_CONFIG__: {
  identifier: string;
  fixtureRoot: string;
  boundaryMode?: boolean;
  finishAfterNatural?: boolean;
  soakPlan: null | {
    durationMs: number;
    sampleEveryMs: number;
    roleEveryMs: number;
    roles: string[][];
    rotations: { atMs: number; background: string }[];
    recoveryMs: number;
    diagnosticHoldMaximumMs: number;
  };
};
const config = __NATIVE_COEXISTENCE_CONFIG__;
if (
  !import.meta.env.PROD ||
  import.meta.env.DEV ||
  !config.identifier.startsWith("com.nanomusic.p4matrix.")
)
  throw Error("Explicit production QA configuration required");
const report: {
  [key: string]: unknown;
  results: Record<string, unknown>[];
  cases: Record<string, unknown>[];
} = {
  schemaVersion: 1,
  startedAt: Date.now(),
  scope:
    "Complete packaged App, production React, real native backend, explicit QA observation/fault probes; not uninstrumented performance or all Scene material corpus",
  thresholdsChanged: false,
  windows: "pending",
  p5Started: false,
  results: [],
  cases: [],
};
const save = (fileName: string, value: unknown) =>
  invoke("write_acceptance_artifact", {
    sceneId: "native-coexistence",
    fileName,
    contents: Array.from(
      new TextEncoder().encode(JSON.stringify(value, null, 2)),
    ),
  });
const probe = (() => {
  try {
    return installNativeCoexistenceProbe();
  } catch (error) {
    void save("result.json", {
      status: "failed",
      scope: "probe initialization",
      error: String(error),
    });
    throw error;
  }
})();
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

const wait = async (
  condition: () => unknown | Promise<unknown>,
  name: string,
  timeout = 10000,
) => {
  const start = performance.now();
  while (!(await condition())) {
    if (performance.now() - start > timeout) throw Error("Timeout: " + name);
    await probe.delay(25);
  }
};
const stage = async (name: string) => {
  document.title = "Native coexistence · " + name;
  await save("phase.json", {
    name,
    at: Date.now(),
    groups: report.results.length,
  });
};
const settle = async () => {
  await manager.run(async () => undefined);
  await probe.delay(300);
  await manager.run(async () => undefined);
};
const refs = (roles: string[]): PluginSelectionV2 => ({
  ...emptyPluginSelection(),
  skin: roles.includes("skin")
    ? { packageId: packageId, kind: "skin", id: "controls" }
    : null,
  effect: roles.includes("effect")
    ? { packageId: packageId, kind: "effect", id: "glow" }
    : null,
  lyrics: roles.includes("lyrics")
    ? { packageId: packageId, kind: "lyrics", id: "fade" }
    : null,
});
const packageId = "dev.nanomusic.examples.coexistence-minimal";
let oldDigest = "",
  newDigest = "";
const current = () =>
  manager.snapshot.state.packages.find((p) => p.id === packageId)!;
const select = (roles: string[]) => manager.select(refs(roles));
const install = async (version: string) => {
  const inspected = await manager.inspect(
    config.fixtureRoot + "/packages/" + version,
  );
  await manager.install(inspected.ticket);
  await manager.configure(
    packageId,
    inspected.package.digest,
    config.boundaryMode
      ? [...inspected.package.manifest.capabilities.required,...inspected.package.manifest.capabilities.optional]
      : ["lyrics.current", "media.current"],
    config.boundaryMode ? inspected.package.defaults : {},
  );
  await manager.activate(packageId, inspected.package.digest);
  return inspected.package.digest;
};
const queue = () =>
  Array.from(document.querySelectorAll(".queue-item")).map((node) => ({
    text: node.textContent,
    className: node.className,
  }));
const controls = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      ".play-button,.player-control-button,.progress-wrap",
    ),
  ).map((node) => ({
    tag: node.tagName,
    label: node.getAttribute("aria-label"),
    role: node.getAttribute("role"),
    width: node.offsetWidth,
    height: node.offsetHeight,
    disabled: node.hasAttribute("disabled"),
  }));
const ensureQueue = () => {
  if (!document.querySelector(".queue-drawer"))
    document
      .querySelector<HTMLButtonElement>('.top-actions button[title*="("]')
      ?.click();
};
const nativeIdentityCalls = () =>
  Object.fromEntries(
    Object.entries(probe.ipc)
      .filter(([name]) => name !== "renew_web_visual_session")
      .map(([name, value]) => [name, { ...value }]),
  );
const takeBaseline = async (name: string) => {
  await select([]);
  await settle();
  ensureQueue();
  await probe.delay(1500);
  await manager.mutate("snapshot");
  const visualMode = await readPreference("visualMode");
  // Capture DOM only after the last await; persist numeric identity, never DOM.
  const identity = probe.identity(),
    main = identity.main;
  assert(identity.root && main, "Missing active background/media: " + name);
  assert(
    !main.paused && main.currentTime > 0,
    "Positive playback control failed: " + name,
  );
  const backgroundVideo = document.querySelector<HTMLVideoElement>(
    ".visual-layer video",
  );
  const baseline = {
    name,
    identity: nativeIdentitySnapshot<object>(identity, probe.id),
    main: probe.id(main),
    mainInfo: probe.mediaInfo(main),
    backgroundVideo: backgroundVideo ? probe.id(backgroundVideo) : null,
    backgroundInfo: backgroundVideo ? probe.mediaInfo(backgroundVideo) : null,
    queue: queue(),
    controls: controls(),
    visualMode,
    native: nativeIdentityCalls(),
    resources: probe.resources(),
    scheduler: visualSchedulerDiagnostics(),
    contexts: probe.contextRequestsFor(identity.nodes),
    frames: probe.frameStatistics(),
    receipts: probe.receiptStatistics(),
  };
  assert(
    manager.snapshot.runtime?.instances === 0,
    "Native instances at baseline",
  );
  return baseline;
};
type Baseline = Awaited<ReturnType<typeof takeBaseline>>;
const invariant = async (base: Baseline, label: string) => {
  const visualMode = await readPreference("visualMode");
  const identity = probe.identity();
  assert(identity.main, "Missing active media: " + label);
  const backgroundVideo = document.querySelector<HTMLVideoElement>(
    ".visual-layer video",
  );
  const main = probe.mediaInfo(identity.main),
    background = backgroundVideo
      ? probe.mediaInfo(backgroundVideo)
      : null;
  const value = {
    sameRoot: !!identity.root && probe.id(identity.root) === base.identity.root,
    sameWebFrameLifecycle:
      JSON.stringify(probe.frameStatistics()) === JSON.stringify(base.frames),
    webDeliveryContinuous: base.receipts.every((before) =>
      probe
        .receiptStatistics()
        .some(
          (after) =>
            after.id === before.id &&
            after.audio >= before.audio &&
            after.media >= before.media &&
            after.position >= before.position &&
            after.validAudio &&
            after.playing &&
            after.properties,
        ),
    ),
    sameBackgroundContexts:
      JSON.stringify(probe.contextRequestsFor(identity.nodes)) ===
      JSON.stringify(base.contexts),
    originalNodesConnected:
      base.identity.ids.every((id) => identity.ids.includes(id)) &&
      identity.nodes.every((node) => node.isConnected),
    sameNodes:
      JSON.stringify(identity.ids) === JSON.stringify(base.identity.ids),
    sameMedia:
      probe.id(identity.main) === base.main &&
      main.source === base.mainInfo.source,
    sameVolume:
      main.volume === base.mainInfo.volume &&
      main.muted === base.mainInfo.muted,
    playing: !main.paused,
    forward: main.time >= base.mainInfo.time,
    sameMediaLifecycle: [
      "explicitLoad",
      "loadstart",
      "loadedmetadata",
      "emptied",
      "seeking",
      "seeked",
      "pause",
      "play",
      "ended",
      "error",
    ].every((k) => (main.events[k] ?? 0) === (base.mainInfo.events[k] ?? 0)),
    sameQueue: JSON.stringify(queue()) === JSON.stringify(base.queue),
    sameControls: JSON.stringify(controls()) === JSON.stringify(base.controls),
    sameVisualPreference: visualMode === base.visualMode,
    sameNativeBackgroundCalls:
      JSON.stringify(nativeIdentityCalls()) === JSON.stringify(base.native),
    externalVideoContinuous:
      base.backgroundVideo === null
        ? background === null
        : !!background &&
          !!base.backgroundInfo &&
          background.id === base.backgroundVideo &&
          background.id === base.backgroundInfo.id &&
          background.source === base.backgroundInfo.source &&
          !background.paused &&
          background.time >= base.backgroundInfo.time &&
          [
            "explicitLoad",
            "loadstart",
            "emptied",
            "seeking",
            "seeked",
            "pause",
            "play",
            "ended",
            "error",
          ].every(
            (k) =>
              (background.events[k] ?? 0) ===
              (base.backgroundInfo!.events[k] ?? 0),
          ),
    visible: !document.hidden,
  };
  assert(
    Object.values(value).every(Boolean),
    label + ": " + JSON.stringify(value),
  );
  return { checks: value, main, background };
};
const release = async (base: Baseline, label: string) => {
  await select([]);
  await settle();
  await manager.mutate("snapshot");
  const resources = probe.resources(),
    scheduler = visualSchedulerDiagnostics();
  const value = {
    nativeInstances: manager.snapshot.runtime?.instances === 0,
    legacyPorts:
      resources.activeLegacyPorts === base.resources.activeLegacyPorts,
    staging: manager.snapshot.runtime?.staging === 0,
    sessions: resources.activeSessions === 0,
    pending: resources.pending === 0,
    assetBytes: resources.assetBytes === 0,
    sessionUrls: resources.sessionObjectUrls === 0,
    urls: resources.objectUrls <= base.resources.objectUrls,
    timers: resources.timers <= base.resources.timers,
    intervals: resources.intervals <= base.resources.intervals,
    raf: resources.raf <= base.resources.raf,
    scheduler: scheduler.subscribers === base.scheduler.subscribers,
    detachedPlayingVideos: resources.detachedPlayingVideos === 0,
    retiredEffectsCleared: resources.retiredEffectCanvases.every(
      (c) => c.width === 0 && c.height === 0,
    ),
    videoSources:
      resources.sourcedVideos.every((video) =>
        base.resources.sourcedVideos.some(
          (original) =>
            original.id === video.id && original.source === video.source,
        ),
      ) &&
      resources.sourcedVideos.filter((v) => v.connected).length ===
        base.resources.sourcedVideos.filter((v) => v.connected).length,
  };
  assert(
    Object.values(value).every(Boolean),
    label +
      " resource release: " +
      JSON.stringify({ value, resources, baseline: base.resources }),
  );
  return { checks: value, resources, scheduler };
};
const operation = async (
  base: Baseline,
  name: string,
  work: () => Promise<unknown>,
  expect?: () => void | Promise<void>,
) => {
  await stage(base.name + ":" + name);
  await work();
  await settle();
  if (expect) await expect();
  const result = await invariant(base, name);
  report.results.push({ case: base.name, name, at: Date.now(), ...result });
};
const runCase = async (name: string, lyricsAllowed: boolean) => {
  await manager.mutate("toggle", { id: packageId, enabled: true });
  if (current().current !== oldDigest)
    await manager.activate(packageId, oldDigest);
  const base = await takeBaseline(name);
  report.cases.push({
    name,
    lyricsAllowed,
    baseline: {
      ids: base.identity.ids,
      main: base.mainInfo,
      background: base.backgroundInfo,
      resources: base.resources,
      scheduler: base.scheduler,
      native: base.native,
    },
  });
  for (const roles of [
    ["skin"],
    ["effect"],
    ["lyrics"],
    ["skin", "effect", "lyrics"],
  ]) {
    await operation(
      base,
      "select-" + roles.join("+"),
      () => select(roles),
      async () => {
        if (roles.includes("effect"))
          assert(
            document.querySelector("[data-plugin-effect]"),
            "Missing effect",
          );
        if (roles.includes("skin"))
          assert(
            document.querySelector('.play-button[data-theme-control="pause"]'),
            "Missing control skin",
          );
        assert(
          document.querySelectorAll("[data-plugin-lyrics]").length ===
            (roles.includes("lyrics") && lyricsAllowed ? 1 : 0),
          "Lyric ownership mismatch",
        );
        if (roles.includes("lyrics") && lyricsAllowed)
          assert(
            !document.querySelector(".lyric-gather"),
            "Duplicate host lyrics",
          );
      },
    );
  }
  for (const kind of ["skin", "effect", "lyrics"] as const) {
    await operation(
      base,
      "disable-" + kind,
      () =>
        manager.select({
          ...manager.selection,
          enabled: { ...manager.selection.enabled, [kind]: false },
        }),
      () => {
        assert(manager.selection[kind], "Disabled choice lost");
      },
    );
    await operation(base, "enable-" + kind, () =>
      manager.select({
        ...manager.selection,
        enabled: { ...manager.selection.enabled, [kind]: true },
      }),
    );
  }
  await operation(
    base,
    "disable-package",
    () => manager.mutate("toggle", { id: packageId, enabled: false }),
    () =>
      assert(
        !document.querySelector(
          "[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]",
        ),
        "Disabled package rendered",
      ),
  );
  await operation(base, "enable-package", () =>
    manager.mutate("toggle", { id: packageId, enabled: true }),
  );
  await operation(
    base,
    "revoke-lyrics",
    () =>
      manager.configure(packageId, current().current!, ["media.current"], {}),
    () =>
      assert(
        !document.querySelector("[data-plugin-lyrics]"),
        "Revoked lyrics rendered",
      ),
  );
  await operation(base, "restore-grants", () =>
    manager.configure(
      packageId,
      current().current!,
      ["lyrics.current", "media.current"],
      {},
    ),
  );
  await operation(
    base,
    "enter-safe",
    () => manager.mutate("safe", { enabled: true }),
    () =>
      assert(
        !document.querySelector(
          "[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]",
        ),
        "Safe plugin rendered",
      ),
  );
  await operation(base, "leave-safe", () =>
    manager.mutate("safe", { enabled: false }),
  );
  await operation(
    base,
    "upgrade",
    async () => {
      if (!newDigest) newDigest = await install("2.1.0");
      else await manager.activate(packageId, newDigest);
    },
    () => assert(current().current === newDigest, "Upgrade pointer"),
  );
  await operation(
    base,
    "rollback",
    () => manager.activate(packageId, oldDigest),
    () => assert(current().current === oldDigest, "Rollback pointer"),
  );
  await operation(
    base,
    "single-effect-context-fault",
    async () => {
      await manager.select({
        ...manager.selection,
        enabled: { ...manager.selection.enabled, effect: false },
      });
      await settle();
      probe.injectEffectContextFailure(
        name === "song-video" ? "throw" : "null",
      );
      await manager.select({
        ...manager.selection,
        enabled: { ...manager.selection.enabled, effect: true },
      });
    },
    async () => {
      await wait(() => current().failures === 1, "native fault recorded");
      const cleared = probe.faultCanvasStatistics();
      assert(
        cleared && cleared.width === 0 && cleared.height === 0,
        "Fault canvas not explicitly released: " + JSON.stringify(cleared),
      );
      const observations = (report.faultCanvasCleanup ??= []) as Record<
        string,
        unknown
      >[];
      observations.push({
        case: name,
        mode: name === "song-video" ? "throw" : "null",
        ...cleared,
      });
      probe.releaseFaultObservation();
      assert(
        !document.querySelector("[data-plugin-effect]"),
        "Failed effect retained",
      );
      if (lyricsAllowed)
        assert(
          document.querySelector("[data-plugin-lyrics]"),
          "Fault removed unrelated lyrics",
        );
    },
  );
  await operation(
    base,
    "manual-retry",
    () => manager.mutate("toggle", { id: packageId, enabled: true }),
    () =>
      assert(
        document.querySelector("[data-plugin-effect]"),
        "Manual retry missing",
      ),
  );
  await operation(
    base,
    "uninstall-retain-settings",
    () => manager.mutate("remove", { id: packageId, keepSettings: true }),
    () =>
      assert(
        !document.querySelector(
          "[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]",
        ),
        "Uninstall left plugin",
      ),
  );
  const released = await release(base, "case " + name);
  await invariant(base, "after release");
  report.results.push({
    case: name,
    name: "release-to-background-baseline",
    at: Date.now(),
    ...released,
  });
  oldDigest = await install("2.0.0");
  newDigest = "";
  await save("checkpoint.json", report);
};
async function runNativeSoak(external: ExternalVisualResource[]) {
  const plan = config.soakPlan!;
  // End the last quiet resource round before any soak setup or activation.
  await stage("soak-preparing");
  let base = await takeBaseline("soak-wave"),
    background = "wave",
    roles = plan.roles[0];
  const soak: any = {
    plan,
    startedAt: Date.now(),
    samples: [],
    rotations: [],
    recovery: [],
    errors: [],
    inspectorConnectedDuringNaturalRun: false,
  };
  const start = performance.now();
  const compact = () => {
    const {
      retiredCanvases,
      retiredEffectCanvases,
      removedEffects,
      ...values
    } = probe.resources();
    return {
      ...values,
      retiredCanvasCount: retiredCanvases.length,
      retiredEffectCanvasCount: retiredEffectCanvases.length,
      nonzeroRetiredEffectCanvases: retiredEffectCanvases.filter(
        (c) => c.width || c.height,
      ).length,
      removedEffectObservations: removedEffects.length,
    };
  };
  const checkpoint = async (label: string) => {
    if (config.boundaryMode) window.dispatchEvent(new Event("nano-p4-boundary-checkpoint"));
    const observed = await invariant(base, label);
    assert(
      !!document.querySelector("[data-plugin-effect]") ===
        roles.includes("effect"),
      "Soak effect role mismatch",
    );
    assert(
      !!document.querySelector("[data-theme-control]") ===
        roles.includes("skin"),
      "Soak skin role mismatch",
    );
    assert(
      performance.getEntriesByType("measure").length === 0,
      "Production measure entries grew",
    );
    return {
      label,
      at: Date.now(),
      elapsedMs: performance.now() - start,
      background,
      roles,
      checks: observed.checks,
      media: observed.main,
      resources: compact(),
      scheduler: visualSchedulerDiagnostics(),
      frames: probe.frameStatistics(),
      ...(config.boundaryMode ? { boundary: (() => {
        const digest = current().current;
        assert(digest, "Boundary package must retain an active version");
        const contributions = manager.package(digest).coexistence!;
        const definition = manager.selection.effect ? contributions.effects.get(manager.selection.effect.id) : undefined;
        return { contributions: Object.values(contributions.manifest.contributions).reduce((n, entries) => n + entries.length, 0),
          effectLayers: roles.includes("effect") ? definition?.layers.length ?? 0 : 0,
          particles: roles.includes("effect") ? definition?.layers.reduce((n, layer) => n + (layer.type === "particles" ? layer.count : 0), 0) ?? 0 : 0 };
      })() } : {}),
      receipts: probe.receiptStatistics(),
      measureEntries: 0,
    };
  };
  try {
    await select(roles);
    await settle();
    soak.samples.push(await checkpoint("soak-start"));
    await stage("soak-active-0");
    await save("soak.json", soak);
    for (
      let minute = 1;
      minute <= plan.durationMs / plan.sampleEveryMs;
      minute++
    ) {
      await probe.delay(
        Math.max(0, minute * plan.sampleEveryMs - (performance.now() - start)),
      );
      const elapsed = performance.now() - start;
      const due = plan.rotations[soak.rotations.length];
      if (due && elapsed >= due.atMs) {
        const released = await release(base, "soak before background rotation");
        const mode =
          due.background === "external-web"
            ? "external:" + external.find((v) => v.kind === "web")!.id
            : due.background;
        await emitTo("main", "nanomusic://settings-command", {
          action: "preference",
          key: "visualMode",
          value: mode,
        });
        await wait(
          async () => (await readPreference("visualMode")) === mode,
          "soak explicit host background",
        );
        await probe.delay(500);
        if (due.background === "external-web")
          await wait(
            () =>
              probe
                .receiptStatistics()
                .some(
                  (r) =>
                    r.validAudio &&
                    r.properties &&
                    r.playing &&
                    r.media > 0 &&
                    r.audio > 0,
                ),
            "soak real web receipt",
            20000,
          );
        background = due.background;
        base = await takeBaseline("soak-" + background);
        soak.rotations.push({
          at: Date.now(),
          elapsedMs: performance.now() - start,
          scheduledAtMs: due.atMs,
          background,
          released,
        });
        await select(roles);
        await settle();
      }
      if (
        minute * plan.sampleEveryMs < plan.durationMs &&
        (minute * plan.sampleEveryMs) % plan.roleEveryMs === 0
      ) {
        roles =
          plan.roles[
            ((minute * plan.sampleEveryMs) / plan.roleEveryMs) %
              plan.roles.length
          ];
        await select(roles);
        await settle();
      }
      soak.samples.push(await checkpoint("soak-minute-" + minute));
      await stage("soak-active-" + minute);
      await save("soak.json", soak);
    }
    soak.elapsedMs = performance.now() - start;
    soak.wallElapsedMs = Date.now() - soak.startedAt;
    soak.endedAt = Date.now();
    const released = await release(base, "soak final plugin release");
    soak.afterRelease = { at: Date.now(), ...released };
    await stage("soak-recovery-0");
    const recoveryStart = performance.now();
    for (let second = 0; second <= plan.recoveryMs / 1000; second += 60) {
      await probe.delay(
        Math.max(0, second * 1000 - (performance.now() - recoveryStart)),
      );
      const observed = await invariant(base, "soak recovery " + second);
      if (config.boundaryMode) window.dispatchEvent(new Event("nano-p4-boundary-checkpoint"));
      soak.recovery.push({
        at: Date.now(),
        elapsedMs: performance.now() - recoveryStart,
        checks: observed.checks,
        resources: compact(),
        measureEntries: performance.getEntriesByType("measure").length,
      });
      await stage("soak-recovery-" + second);
      await save("soak.json", soak);
    }
    await stage("soak-diagnostic-hold");
    await save("soak.json", soak);
    if (config.finishAfterNatural) {
      soak.diagnosticStartedAt = Date.now();
      soak.diagnosticFinishReason = "explicit natural-only run; no post-natural diagnostics";
      soak.diagnosticEndedAt = Date.now();
      await save("soak.json", soak);
      return soak;
    }
    // This button exists only after the natural run/recovery, never in App.tsx.
    // Inspector/GC investigations are explicitly outside the natural curve.
    const finish = document.createElement("button");
    finish.textContent = "Finish QA memory diagnostics";
    finish.style.cssText =
      "position:fixed;right:8px;top:8px;z-index:99999;padding:8px";
    document.body.append(finish);
    soak.diagnosticStartedAt = Date.now();
    await new Promise<void>((resolve) => {
      let done = false;
      const complete = (reason: string) => {
        if (done) return;
        done = true;
        soak.diagnosticFinishReason = reason;
        resolve();
      };
      finish.onclick = () => complete("explicit QA button");
      void probe
        .delay(plan.diagnosticHoldMaximumMs)
        .then(() => complete("diagnostic hold timeout"));
    });
    finish.remove();
    soak.diagnosticEndedAt = Date.now();
    await save("soak.json", soak);
    return soak;
  } catch (error) {
    soak.errors.push(String(error));
    soak.failedAt = Date.now();
    await save("soak.json", soak);
    throw error;
  }
}

async function run() {
  assert((await getIdentifier()) === config.identifier, "Refuse non-QA app");
  const appWindow = getCurrentWindow();
  await appWindow.setAlwaysOnTop(true);
  await appWindow.show();
  await appWindow.setFocus();
  await stage("native-fixture-import");
  for (const [key, value] of Object.entries({
    theme: "wave",
    visualMode: "wave",
    reduceMotion: false,
    hideDelay: null,
    artistImageOnline: false,
    language: "en",
    volume: 0.08,
    muted: false,
    loopMode: "all",
    externalDisclaimerAccepted: true,
    macRenderMode: "quality",
  }))
    await writePreference(key, value);
  const imported = await invoke<{ importedCount: number }>(
    "import_macos_media_paths",
    {
      paths: [
        config.fixtureRoot + "/media/Coex Audio.wav",
        config.fixtureRoot + "/media/Coex Movie.mp4",
      ],
    },
  );
  assert(imported.importedCount === 2, "Native fixture import count");
  const external = await invoke<ExternalVisualResource[]>(
    "scan_visual_directory",
    {
      directory: config.fixtureRoot + "/visuals",
      kinds: ["video", "web", "scene"],
    },
  );
  assert(
    external.length === 3,
    "Native visual scan must find real three kinds",
  );
  await import("../main");
  await wait(
    () => manager.ready && document.querySelectorAll("button").length > 4,
    "full App startup",
  );
  await wait(
    () =>
      Array.from(document.querySelectorAll("button")).some((b) =>
        b.textContent?.includes("Coex Audio"),
      ),
    "restored native library",
  );
  Array.from(document.querySelectorAll("button"))
    .find((b) => b.textContent?.includes("Coex Audio"))!
    .click();
  await wait(
    () => document.querySelector(".mini-player"),
    "native audio selected",
  );
  document.querySelector<HTMLElement>(".mini-player")!.click();
  await wait(
    () =>
      !!probe.mainMedia() &&
      !probe.mainMedia()!.paused &&
      probe.mainMedia()!.currentTime > 0,
    "native audio playback",
  );
  await wait(
    () => document.querySelector(".visual-layer canvas"),
    "original background canvas",
  );
  report.runtime = {
    production: import.meta.env.PROD,
    development: import.meta.env.DEV,
    reactVersion: (await import("react")).version,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    measureEntries: performance.getEntriesByType("measure").length,
  };
  oldDigest = await install("2.0.0");
  for (const name of [
    "spatial",
    "ocean",
    "wave",
    "particles",
    "spectrum",
    "tunnel",
    "earth",
    "rain",
  ]) {
    await stage("prepare-" + name);
    await select([]);
    await emitTo("main", "nanomusic://settings-command", {
      action: "preference",
      key: "visualMode",
      value: name,
    });
    await wait(
      async () => (await readPreference("visualMode")) === name,
      "background preference " + name,
    );
    await probe.delay(500);
    await runCase(
      name,
      ["ocean", "wave", "particles", "tunnel"].includes(name),
    );
  }
  for (const kind of ["video", "web", "scene"]) {
    const resource = external.find((v) => v.kind === kind)!;
    await stage("prepare-external-" + kind);
    await select([]);
    await emitTo("main", "nanomusic://settings-command", {
      action: "preference",
      key: "visualMode",
      value: "external:" + resource.id,
    });
    await wait(
      async () =>
        (await readPreference("visualMode")) === "external:" + resource.id,
      "external selection",
    );
    if (kind === "video")
      await wait(
        () => {
          const v = document.querySelector<HTMLVideoElement>(
            ".visual-layer video",
          );
          return v && v.readyState >= 2 && !v.paused && v.currentTime > 0;
        },
        "real native external video",
        20000,
      );
    if (kind === "web")
      await wait(
        () =>
          probe.frameStatistics().some((f) => f.loads > 0 && f.ready > 0) &&
          probe
            .receiptStatistics()
            .some(
              (r) =>
                r.audio > 0 &&
                r.media > 0 &&
                r.validAudio &&
                r.playing &&
                r.properties &&
                r.position > 0,
            ) &&
          probe
            .portStatistics()
            .some((p) => !p.closed && p.audio > 0 && p.media > 0),
        "actual native iframe document and bridge",
        20000,
      );
    if (kind === "scene")
      await wait(
        () =>
          document.querySelector(
            ".static-scene-host.is-ready .static-scene-canvas",
          ),
        "actual native Scene rendered",
        20000,
      );
    if (kind !== "web")
      assert(
        !probe.portStatistics().some((p) => !p.closed && p.alive),
        "Retired native web channel not closed",
      );
    report.casesBeforeExternal ??= [];
    (report.casesBeforeExternal as unknown[]).push({
      kind,
      frames: probe.frameStatistics(),
      receipts: probe.receiptStatistics(),
      ports: probe.portStatistics(),
    });
    if (kind === "scene") {
      const published = SCENE_RUNTIME_DIAGNOSTIC_HOOKS.filter(
        (n) =>
          typeof (window as unknown as Record<string, unknown>)[n] ===
          "function",
      );
      assert(
        published.length === SCENE_RUNTIME_DIAGNOSTIC_HOOKS.length,
        "Active Scene lost diagnostic hooks",
      );
      report.sceneDiagnosticHooks = { published };
    }
    await runCase("external-" + kind, false);
  }
  await stage("prepare-song-video");
  await select([]);
  await emitTo("main", "nanomusic://settings-command", {
    action: "preference",
    key: "visualMode",
    value: "wave",
  });
  await probe.delay(300);
  const staleSceneHooks = SCENE_RUNTIME_DIAGNOSTIC_HOOKS.filter((n) =>
    Object.prototype.hasOwnProperty.call(window, n),
  );
  assert(
    staleSceneHooks.length === 0,
    "Unmounted Scene diagnostic hooks retain runtime: " +
      staleSceneHooks.join(","),
  );
  report.sceneDiagnosticHooks = {
    ...(report.sceneDiagnosticHooks as object),
    afterUnmount: staleSceneHooks,
  };
  ensureQueue();
  Array.from(document.querySelectorAll<HTMLButtonElement>(".queue-item"))
    .find((b) => b.textContent?.includes("Coex Movie"))!
    .click();
  await wait(
    () => {
      const v = document.querySelector<HTMLVideoElement>(
        ".video-player:not(.is-hidden)",
      );
      return v && v.readyState >= 2 && !v.paused && v.currentTime > 0;
    },
    "native song video playback",
    20000,
  );
  assert(
    !document.querySelector(".visual-layer"),
    "Song video mounted a replacement background",
  );
  await runCase("song-video", true);
  // Four rounds, exactly 25 measured selections each, last selection is empty.
  ensureQueue();
  Array.from(document.querySelectorAll<HTMLButtonElement>(".queue-item"))
    .find((b) => b.textContent?.includes("Coex Audio"))!
    .click();
  await wait(
    () =>
      document.querySelector(".visual-layer canvas") &&
      probe.mainMedia() instanceof HTMLAudioElement,
    "audio restored after video",
  );
  await select(["skin", "effect", "lyrics"]);
  await settle();
  const base = await takeBaseline("wave-resource-rounds");
  await stage("resource-warmup");
  await probe.delay(500);
  const rounds = [];
  const selections: Record<string, unknown>[] = [];
  for (let round = 0; round < 4; round++) {
    await stage("resource-running-round-" + (round + 1));
    for (let i = 0; i < 25; i++) {
      await select(
        i === 24
          ? []
          : [["skin", "effect", "lyrics"], ["effect"], ["lyrics"], []][i % 4],
      );
      await settle();
      const observed = await invariant(
        base,
        `resource round ${round + 1} switch ${i + 1}`,
      );
      selections.push({
        round: round + 1,
        index: i + 1,
        at: Date.now(),
        checks: observed.checks,
        mainTime: observed.main.time,
      });
    }
    const value = await release(base, "round " + (round + 1));
    rounds.push({ round: round + 1, ...value });
    await stage("resource-round-" + (round + 1));
    await save("resource-rounds.json", rounds);
    await probe.delay(500);
  }
  report.resourceRounds = rounds;
  report.resourceSelections = selections;
  report.finalNative = manager.snapshot.runtime;
  report.finalResources = probe.resources();
  report.nativeBackgroundCalls = probe.ipc;
  report.finalLegacyPorts = probe.portStatistics();
  report.injectedEffectContextFailures = probe.faults;
  assert(
    probe.errors.length === 0,
    "Global errors: " + JSON.stringify(probe.errors),
  );
  report.errors = probe.errors;
  if (config.soakPlan) report.soak = await runNativeSoak(external);
  report.status = "passed within packaged native full-App fixture matrix";
}
void run()
  .catch((error) => {
    report.status = "failed";
    // Native IPC rejects with structured fault objects, not always Error.
    // Preserve their code/field/message instead of losing the cause to toString.
    report.error = error instanceof Error ? error.message : JSON.stringify(error);
    report.failure = error instanceof Error
      ? { name: error.name, message: error.message, stack: error.stack }
      : error;
    report.stack = error instanceof Error ? error.stack : undefined;
    report.resourcesAtFailure = probe.resources();
    report.framesAtFailure = probe.frameStatistics();
    report.receiptsAtFailure = probe.receiptStatistics();
    report.nativeAtFailure = manager.snapshot.runtime;
    report.nativeBackgroundCalls = probe.ipc;
    report.finalLegacyPorts = probe.portStatistics();
    report.errors = probe.errors;
  })
  .finally(async () => {
    report.endedAt = Date.now();
    await save("result.json", report);
    await stage("complete:" + String(report.status));
  });
