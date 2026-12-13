// Kinetic Lyrics (Workshop 3837239839) uses classic-script globals.
// Install after its renderer has initialized and before the bridge announces ready.
(() => {
  if (typeof window.nanoMusicRegisterLyricsListener !== "function" ||
      typeof S === "undefined" || typeof SY === "undefined" ||
      typeof prepLines !== "function" || typeof softReset !== "function" ||
      typeof fetchLyrics !== "function" || typeof window.regMedia !== "function" ||
      typeof softBg !== "function" || typeof accentFromImage !== "function" ||
      typeof setEcho !== "function" || typeof status !== "function" ||
      typeof rawPos !== "function" || typeof songHue !== "function" ||
      typeof moodAccent !== "function" || typeof setAccent !== "function") return;

  const cover = document.getElementById("art");
  const echoCover = document.getElementById("eart");
  const background = document.getElementById("bg");
  if (!cover || !echoCover || !background) return;

  // The host has already matched the LRC against its actual track identity.
  fetchLyrics = async () => {
    S.reqId++;
    S.lines = [];
    S.noneAt = 0;
    softReset("NanoMusic track change");
  };
  S.pauseMode = "dim";
  document.getElementById("sync")?.style.setProperty("display", "none");
  window.nanoMusicRegisterLyricsListener(({ lines, offset }) => {
    S.offset = offset * 1000;
    SY.nudge = SY.auto = 0;
    SY.enabled = false;
    S.lines = prepLines(lines.map(({ time, text }) => ({ t: time, text })));
    S.src = lines.length ? "NanoMusic" : "";
    S.noLyr = !lines.length;
    status(S.src);
    softReset("NanoMusic lyrics");
    setEcho();
  });

  function updateTimeline({ position, duration }) {
    if (!Number.isFinite(position) || position < 0) return;
    const now = performance.now();
    if (position < S.tlRaw || (!S.playing && position !== S.tlRaw) ||
        Math.abs(position - rawPos()) > 0.4) S.idx = -99;
    S.tlRaw = S.basePos = position;
    S.dur = Number.isFinite(duration) ? duration : 0;
    S.baseT = now;
    S.kLo = S.kHi = S.kCur = S.slew = 0;
    S.stall = false;
    S.mediaLast = now;
  }

  function updateCover({ thumbnail }) {
    const src = thumbnail.endsWith(",") ? "" : thumbnail;
    if (src === S.thumb) return;
    S.thumb = src;
    if (src) {
      cover.src = src;
      void cover.decode().then(() => {
        if (src !== S.thumb) return;
        softBg(src);
        accentFromImage(src);
        setEcho();
      }).catch(() => {});
    } else {
      cover.removeAttribute("src");
      echoCover.removeAttribute("src");
      background.classList.remove("show");
      background.style.removeProperty("background-image");
      S.artBg = S.pal = null;
      S.baseAccent = songHue();
      if (S.autoAccent) setAccent(moodAccent(S.baseAccent));
    }
  }

  // Keep the adaptation installed when the wallpaper refreshes its listeners.
  const registerMedia = window.regMedia;
  const registerTimeline = window.wallpaperRegisterMediaTimelineListener;
  const registerThumbnail = window.wallpaperRegisterMediaThumbnailListener;
  window.wallpaperRegisterMediaTimelineListener = () => registerTimeline(updateTimeline);
  window.wallpaperRegisterMediaThumbnailListener = () => registerThumbnail(updateCover);
  registerMedia();
})();
