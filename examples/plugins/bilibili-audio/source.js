(() => {
  const bvidPattern = /^BV[0-9A-Za-z]{10}$/;
  const avPattern = /^av([1-9][0-9]{0,18})$/i;
  const videoLink = /^https?:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\/([a-z0-9]+)(?:\/p([1-9][0-9]{0,8}))?\/?(?:\?([^#\s]*))?(?:#[^\s]*)?$/i;
  const shortLink = /^https?:\/\/b23\.tv\/([a-z0-9]{1,32})(?:\/p([1-9][0-9]{0,8}))?\/?(?:\?([^#\s]*))?(?:#[^\s]*)?$/i;
  const format = "m4a";
  const pageSize = 4;

  function identifier(input) {
    const bv = input.replace(/^bv/i, "BV");
    if (bvidPattern.test(bv)) return { bvid: bv };
    const av = avPattern.exec(input);
    return av ? { aid: av[1] } : null;
  }

  function partNumber(link) {
    const query = /(?:^|&)p=([1-9][0-9]{0,8})(?:&|$)/.exec(link[3] ?? "");
    const value = query?.[1] ?? link[2];
    return value === undefined ? undefined : Number(value);
  }

  function parseVideoLink(input) {
    const link = videoLink.exec(input);
    const video = link && identifier(link[1]);
    return video ? { ...video, part: partNumber(link) } : null;
  }

  async function parseInput(input, network) {
    const direct = identifier(input);
    if (direct) return direct;
    // Share text can contain a title followed by the link. Only recognized hosts
    // are eligible and tracking parameters are not sent to the shortener.
    for (const match of input.matchAll(/https?:\/\/[^\s<>"，。]+/gi)) {
      const url = match[0].replace(/[),.!]+$/, "");
      const video = parseVideoLink(url);
      if (video) return video;
      const link = shortLink.exec(url);
      if (!link) continue;
      const partPath = link[2] ? "/p" + link[2] : "";
      const target = await network.redirect("https://b23.tv/" + link[1] + partPath);
      const resolved = parseVideoLink(target);
      if (!resolved) throw "SOURCE_UNAVAILABLE";
      return { ...resolved, part: partNumber(link) ?? resolved.part };
    }
    // Older clipboard flows also accept an identifier in plain share text.
    if (input.includes("://")) return null;
    const token = /(?:^|[^a-z0-9])(BV[0-9A-Za-z]{10}|av[1-9][0-9]{0,18})(?![a-z0-9])/i.exec(input);
    return token ? identifier(token[1]) : null;
  }

  function plain(value) {
    return Array.from(String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim())
      .slice(0, 120).join("");
  }

  async function api(network, path) {
    const envelope = JSON.parse(await network.get("https://api.bilibili.com" + path));
    if (envelope.code === -101) throw "AUTH_REQUIRED";
    if (envelope.code !== 0 || !envelope.data) throw "SOURCE_UNAVAILABLE";
    return envelope.data;
  }

  function deliveryUrl(track) {
    const backups = track.backupUrl ?? track.backup_url;
    const urls = [track.baseUrl ?? track.base_url, ...(Array.isArray(backups) ? backups : [])];
    return urls.find(url => {
      if (typeof url !== "string") return false;
      const host = /^https:\/\/([a-z0-9.-]+)\//.exec(url)?.[1];
      return host === "bilivideo.com" || host?.endsWith(".bilivideo.com");
    });
  }

  async function audioTracks(network, bvid, cid) {
    const data = await api(network,
      "/x/player/playurl?bvid=" + bvid + "&cid=" + cid + "&qn=80&fnval=16&fnver=0&fourk=1");
    const audio = data.dash?.audio;
    if (!Array.isArray(audio)) return [];
    const tracks = new Map();
    for (const track of audio) {
      if (!Number.isSafeInteger(track?.id) || track.id < 1 ||
          (track.mimeType ?? track.mime_type) !== "audio/mp4" ||
          typeof track.codecs !== "string" || !track.codecs.startsWith("mp4a.")) continue;
      const url = deliveryUrl(track);
      if (!url || tracks.has(track.id)) continue;
      const bitrate = Number.isFinite(track.bandwidth) ? Math.round(track.bandwidth / 1000) : 0;
      const quality = {
        id: "aac-" + track.id,
        label: bitrate > 0 ? "AAC · ~" + bitrate + " kbps" : "AAC · " + track.id,
        format,
      };
      tracks.set(track.id, { quality, bitrate, url });
    }
    return [...tracks.values()].sort((a, b) => b.bitrate - a.bitrate).slice(0, 8);
  }

  async function resolve({ input, cursor }, { network }) {
    const request = await parseInput(input.trim(), network);
    if (!request) return { items: [], nextCursor: null };
    const { part } = request;
    const key = request.bvid ? "bvid=" + request.bvid : "aid=" + request.aid;
    const video = await api(network, "/x/web-interface/view?" + key);
    const { bvid } = video;
    if (!bvidPattern.test(bvid) || (request.bvid && request.bvid !== bvid) ||
        !Array.isArray(video.pages)) throw "SOURCE_UNAVAILABLE";
    const pages = part === undefined ? video.pages : video.pages.filter(page => page.page === part);
    const start = cursor === null ? 0 : Number(cursor);
    if (!Number.isSafeInteger(start) || start < 0) throw "SOURCE_UNAVAILABLE";
    const items = [];
    for (const page of pages.slice(start, start + pageSize)) {
      if (!Number.isSafeInteger(page.cid) || page.cid < 1) continue;
      const tracks = await audioTracks(network, bvid, page.cid);
      if (tracks.length === 0) continue;
      const title = plain(video.title) || bvid;
      const pageTitle = plain(page.part);
      items.push({
        mediaId: bvid + ":" + page.cid,
        title: video.pages.length > 1 && pageTitle ? plain(title + " · " + pageTitle) : title,
        artist: plain(video.owner?.name),
        sourceData: { bvid, cid: page.cid },
        qualities: tracks.map(track => track.quality),
      });
    }
    const next = start + pageSize;
    return { items, nextCursor: next < pages.length ? String(next) : null };
  }

  async function prepare({ mediaId, qualityId, format: selected, sourceData, sourceDataVersion }, { network }) {
    const { bvid, cid } = sourceData ?? {};
    if (sourceDataVersion !== 1 || selected !== format || !bvidPattern.test(bvid) ||
        !Number.isSafeInteger(cid) || cid < 1 || mediaId !== bvid + ":" + cid) {
      throw "SOURCE_UNAVAILABLE";
    }
    const tracks = await audioTracks(network, bvid, cid);
    const track = tracks.find(candidate => candidate.quality.id === qualityId);
    if (!track) throw "SOURCE_UNAVAILABLE";
    return { mediaId, qualityId, format, streamKey: mediaId + ":" + qualityId, url: track.url };
  }

  return {
    activate() { return true; },
    "download.resolve": resolve,
    "download.prepare": prepare,
    "download.refresh": prepare,
  };
})()
