import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Keep library dialogs outside the scrolling content's stacking context. */
export default function BrowseOverlay({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [previousFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const target = document.querySelector(".player-shell") ?? document.body;

  useEffect(() => {
    const host = hostRef.current!;
    const siblings = Array.from(target.children).filter((element): element is HTMLElement => element instanceof HTMLElement && element !== host);
    const previousInert = siblings.map(element => element.inert);
    siblings.forEach(element => { element.inert = true; });
    const focusable = () => Array.from(host.querySelectorAll<HTMLElement>("button, input, textarea, select, [tabindex]"))
      .filter(element => !element.matches(":disabled, [tabindex='-1']") && element.getClientRects().length > 0);
    if (!host.contains(document.activeElement)) {
      const input = target.matches(".is-android") ? null : host.querySelector<HTMLElement>('input:not([type="checkbox"]), textarea');
      (input ?? focusable()[0])?.focus({ preventScroll: true });
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); closeRef.current();
      } else if (event.key === "Tab") {
        const elements = focusable();
        const first = elements[0], last = elements.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || !host.contains(document.activeElement))) {
          event.preventDefault(); last?.focus({ preventScroll: true });
        } else if (!event.shiftKey && (document.activeElement === last || !host.contains(document.activeElement))) {
          event.preventDefault(); first.focus({ preventScroll: true });
        }
      }
    };
    const androidBack = (event: Event) => {
      if (event.defaultPrevented || Array.from(target.querySelectorAll(":scope > .browse-overlay-host")).at(-1) !== host) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener("nanomusic:android-back", androidBack);
    host.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("nanomusic:android-back", androidBack);
      host.removeEventListener("keydown", keydown);
      siblings.forEach((element, index) => { element.inert = previousInert[index]; });
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [target, previousFocus]);

  return createPortal(<div ref={hostRef} className="browse-overlay-host" onMouseDown={event => event.stopPropagation()}>{children}</div>, target);
}
