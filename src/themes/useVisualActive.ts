import { useSyncExternalStore } from "react";
import { getVisualPolicy, subscribeVisualPolicy } from "../extensions/host/visualScheduling";
export function useVisualActive() {
  return useSyncExternalStore(subscribeVisualPolicy, () => getVisualPolicy()?.active ?? true, () => true);
}
