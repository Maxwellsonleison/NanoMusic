import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { themeManager } from "./themeManager";
import { pluginSourceScope, type PluginQuery } from "./pluginSnapshot";

export function queryHasCurrentScope(query: PluginQuery) {
  return pluginSourceScope(themeManager.snapshot, query.packageId) === query.scope;
}

// Each mounted page owns its query and cancellation barrier. A late answer
// must match both the local operation and the current native authority.
export function usePluginQuery(op: "sourceCancel" | "audioCancel", onExpire: () => void) {
  const query = useRef<PluginQuery | undefined>(undefined);
  const sequence = useRef(0);
  const cancellation = useRef<Promise<void>>(Promise.resolve());
  const expire = useRef(onExpire);
  expire.current = onExpire;

  function cancel() {
    sequence.current++;
    const token = query.current?.id;
    query.current = undefined;
    if (token) cancellation.current = themeManager.plugins.request(op, { query: token }).catch(() => undefined);
    return cancellation.current;
  }

  useEffect(() => {
    let listening = true;
    const subscription = listen<string>("plugin-query-expired", ({ payload }) => {
      if (!listening || query.current?.id !== payload) return;
      query.current = undefined;
      expire.current();
    });
    return () => {
      listening = false;
      void cancel();
      void subscription.then(unlisten => unlisten()).catch(() => undefined);
    };
  }, [op]);

  function begin(active?: PluginQuery) {
    const id = ++sequence.current;
    const latest = () => sequence.current === id;
    const current = () => latest() && (!active || queryHasCurrentScope(active));
    return { current, latest };
  }

  return { query, cancel, begin };
}
