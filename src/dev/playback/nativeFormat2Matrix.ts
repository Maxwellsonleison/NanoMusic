// Dedicated historical management cases. Only --format2 and --boundary load this module.
import { themeManager as manager } from "../../extensions/manager/themeManager";
import {
  emptyPluginSelection,
  type PluginSelectionV2,
} from "../../extensions/manager/selection";

declare const __NATIVE_COEXISTENCE_CONFIG__: { fixtureRoot: string; boundaryMode?: boolean };
const { fixtureRoot, boundaryMode } = __NATIVE_COEXISTENCE_CONFIG__;
function assert(condition: unknown, message: string) {
  if (!condition) throw Error(message);
}
const refs = (roles: string[]): PluginSelectionV2 => ({
  ...emptyPluginSelection(),
  skin: roles.includes("skin")
    ? { packageId, kind: "skin", id: "controls" }
    : null,
  effect: roles.includes("effect")
    ? { packageId, kind: "effect", id: "glow" }
    : null,
  lyrics: roles.includes("lyrics")
    ? { packageId, kind: "lyrics", id: "fade" }
    : null,
});
const packageId = "dev.nanomusic.examples.coexistence-minimal";
let oldDigest: string;
const current = () =>
  manager.snapshot.state.packages.find((p) => p.id === packageId)!;
export const select = (roles: string[]) => manager.playback.select(refs(roles));
const install = async (version: string) => {
  const inspected = await manager.inspect(
    fixtureRoot + "/packages/" + version,
  );
  await manager.install(inspected.ticket);
  await manager.playback.configure(
    packageId,
    inspected.package.digest,
    boundaryMode
      ? [...inspected.package.manifest.capabilities.required, ...inspected.package.manifest.capabilities.optional]
      : ["lyrics.current", "media.current"],
    boundaryMode ? inspected.package.defaults : {},
  );
  await manager.playback.activate(packageId, inspected.package.digest);
  return inspected.package.digest;
};

export async function reset() {
  oldDigest = await install("2.0.0");
}
export const enable = () => manager.mutate("toggle", { id: packageId, enabled: true });
export async function prepare() {
  await enable();
  if (current().current !== oldDigest) await manager.playback.activate(packageId, oldDigest);
}
export const remove = () => manager.mutate("remove", { id: packageId, keepSettings: true });
export const faultRecorded = () => current().failures === 1;
export const setEnabled = (kind: "skin" | "effect" | "lyrics", enabled: boolean) =>
  manager.playback.select({
    ...manager.selection,
    enabled: { ...manager.selection.enabled, [kind]: enabled },
  });

type Step = (name: string, work: () => Promise<unknown>, expect?: () => void) => Promise<void>;
export async function exerciseManagement(step: Step) {
  await step(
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
  await step("enable-package", () =>
    manager.mutate("toggle", { id: packageId, enabled: true }),
  );
  await step(
    "revoke-lyrics",
    () =>
      manager.playback.configure(packageId, current().current!, ["media.current"], {}),
    () =>
      assert(
        !document.querySelector("[data-plugin-lyrics]"),
        "Revoked lyrics rendered",
      ),
  );
  await step("restore-grants", () =>
    manager.playback.configure(
      packageId,
      current().current!,
      ["lyrics.current", "media.current"],
      {},
    ),
  );
  await step(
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
  await step("leave-safe", () =>
    manager.mutate("safe", { enabled: false }),
  );
  let newDigest: string;
  await step(
    "upgrade",
    async () => {
      newDigest = await install("2.1.0");
    },
    () => assert(current().current === newDigest, "Upgrade pointer"),
  );
  await step(
    "rollback",
    () => manager.playback.activate(packageId, oldDigest),
    () => assert(current().current === oldDigest, "Rollback pointer"),
  );
}
