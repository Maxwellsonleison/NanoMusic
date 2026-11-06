import { useEffect, useState } from "react";
import { themeManager } from "./themeManager";

type ImageLease = {
  listeners: Set<(url: string) => void>;
  controller?: AbortController;
  url?: string;
};

const imageLeases = new Map<string, ImageLease>();

export function useInterfaceImage(id?: string, digest?: string, themeId?: string) {
  const key = id && digest ? JSON.stringify([id, digest, themeId]) : undefined;
  const [loaded, setLoaded] = useState<{ key: string; url: string }>();
  useEffect(() => {
    setLoaded(undefined);
    if (!key || !id || !digest) return;
    const lease: ImageLease = imageLeases.get(key) ?? { listeners: new Set() };
    const show = (url: string) => setLoaded({ key, url });
    imageLeases.set(key, lease);
    lease.listeners.add(show);

    if (lease.url) {
      show(lease.url);
    } else if (!lease.controller) {
      const controller = new AbortController();
      lease.controller = controller;
      void themeManager.interfaceImage(id, digest, themeId, controller.signal).then(image => {
        if (controller.signal.aborted || !image) return;
        const url = URL.createObjectURL(image);
        lease.url = url;
        lease.listeners.forEach(listener => listener(url));
      }).catch(() => undefined).finally(() => {
        lease.controller = undefined;
      });
    }
    return () => {
      lease.listeners.delete(show);
      if (lease.listeners.size > 0) return;
      imageLeases.delete(key);
      lease.controller?.abort();
      if (lease.url) URL.revokeObjectURL(lease.url);
    };
  }, [key, id, digest, themeId]);
  return loaded && loaded.key === key ? loaded.url : undefined;
}
