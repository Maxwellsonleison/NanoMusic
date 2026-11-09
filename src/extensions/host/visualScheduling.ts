// P1 facade: platform policy and timing remain owned by the existing scheduler.
// Undefined policy intentionally preserves the existing non-Mac behavior.
export {
  getMacVisualPolicy as getVisualPolicy,
  subscribeMacVisualPolicy as subscribeVisualPolicy,
  startVisualAnimation,
} from "../../lib/macVisualPolicy";
