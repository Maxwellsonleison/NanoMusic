// Sonic Topography's media card uses a falsy URL to show its cover placeholder.
(() => {
  const media = window.__mediaState;
  const notify = window.__notifyMediaChange;
  if (!Array.isArray(media?._callbacks) || typeof notify !== "function") return;
  window.__notifyMediaChange = () => {
    if (media.thumbnail === "data:image/png;base64,") {
      media.thumbnail = "";
      media.primaryColor = "";
      media.textColor = "";
    }
    notify();
  };
})();
