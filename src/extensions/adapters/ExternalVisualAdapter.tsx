import ExternalVisualTheme from "../../themes/ExternalVisualTheme";
import type { ExternalVisualDescriptor, VisualAdapterFrame } from "../contracts/visuals";

export default function ExternalVisualAdapter({ visual, frame }: { visual: ExternalVisualDescriptor; frame: VisualAdapterFrame }) {
  return <ExternalVisualTheme resource={visual.resource} {...frame} />;
}
