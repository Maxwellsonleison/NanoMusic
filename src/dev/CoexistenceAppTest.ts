// Explicit Vite-only full-App test entry. Never imported by the product entry.
import { themeManager } from "../extensions/manager/themeManager";
import { emptyPluginSelection } from "../extensions/manager/selection";
import { visualSchedulerDiagnostics } from "../lib/macVisualPolicy";
if (!import.meta.env.DEV) throw Error("Coexistence test entry is disabled");
const testWindow = window as unknown as {
  __coexistenceTransport: (r: Record<string, unknown>) => Promise<unknown>;
  __coexistenceApp: unknown;
};
if (!testWindow.__coexistenceTransport)
  throw Error("Explicit loopback test transport required");
// The class's existing injectable transport is replaced only in this test entry.
(
  themeManager as unknown as {
    transport: typeof testWindow.__coexistenceTransport;
  }
).transport = testWindow.__coexistenceTransport;
await themeManager.request("snapshot");
testWindow.__coexistenceApp = {
  manager: themeManager,
  emptyPluginSelection,
  visualSchedulerDiagnostics,
};
await import("../main");
