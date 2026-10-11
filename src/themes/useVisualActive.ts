import { useSyncExternalStore } from "react";
import { getMacVisualPolicy, subscribeMacVisualPolicy } from "../lib/macVisualPolicy";
export function useVisualActive() {
  return useSyncExternalStore(subscribeMacVisualPolicy, () => getMacVisualPolicy()?.active ?? true, () => true);
}
