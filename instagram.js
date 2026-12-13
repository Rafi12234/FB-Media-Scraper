// Collect only media advertised in the rendered Instagram profile grid.
(function () {
  const reserved = new Set(["accounts","about","api","challenge","developer","direct","emails","explore","legal","p","privacy","reel","reels","stories","web","login","tv"]);
  const defaults = { maxScrolls: 0, idleLimit: 5, delayMs: 1200, includeImages: true, autoDownloadImages: true, imageFrom: 1, imageTo: 0, excludeThumbs: true, excludeSmall: true };
  const isIG = h => ["instagram.com","www.instagram.com","m.instagram.com"].includes(h);
  function profileName(raw) {
    try {
      const u = new URL(raw), parts = u.pathname.split("/").filter(Boolean), name = parts[0] || "";
      return u.protocol === "https:" && isIG(u.hostname) && parts.length === 1 && /^[a-z0-9._]{1,30}$/i.test(name) && !reserved.has(name.toLowerCase()) ? name.toLowerCase() : "";
    } catch (_) { return ""; }
  }
  function postKey(raw, base, profile, excludeThumbs = true) {
    try {
      const u = new URL(raw, base), parts = u.pathname.split("/").filter(Boolean);
      if (u.protocol !== "https:" || !isIG(u.hostname)) return "";
      if (parts.length === 3 && parts.shift().toLowerCase() !== profile) return "";
      if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return "";
      if (parts[0] !== "p" && (excludeThumbs || parts[0] !== "reel")) return "";
      return parts[0] + "/" + parts[1];
    } catch (_) { return ""; }
  }
  function imageUrl(raw, base) {
    try {
      const u = new URL(raw, base), h = u.hostname;
      return u.protocol === "https:" && !u.username && !u.password && (h.endsWith(".cdninstagram.com") || h.endsWith(".fbcdn.net")) && /\.(jpe?g|png|webp|avif|gif)$/i.test(u.pathname) ? u.href : "";
    } catch (_) { return ""; }
  }
  function bestImage(img, base, excludeSmall = true) {
    if (excludeSmall && img.naturalWidth && img.naturalHeight && Math.min(img.naturalWidth,img.naturalHeight) < 120) return null;
    let best = null;
    const add = (raw, score) => {
      const url = imageUrl(raw, base);
      if (url && (!best || score > best.score)) best = { url, score };
    };
    const width = img.naturalWidth || img.width || 1;
    add(img.currentSrc || img.getAttribute("src"), width);
    for (const entry of (img.getAttribute("srcset") || "").split(",")) {
      const [raw, desc = "1x"] = entry.trim().split(/\s+/);
      if (!raw) continue;
      const score = desc.endsWith("w") ? parseFloat(desc) : desc.endsWith("x") ? parseFloat(desc) * (img.width || width) : 1;
      if (Number.isFinite(score) && score > 0) add(raw, score);
    }
    return best;
  }
  function collectGrid(root, base, profile, options, seen) {
    if (!root || !options.includeImages) return;
    for (const anchor of root.querySelectorAll("a[href]")) {
      const key = postKey(anchor.getAttribute("href"), base, profile, options.excludeThumbs);
      if (!key || (options.excludeThumbs && anchor.querySelector('[aria-label="Reel" i], [aria-label="Video" i]'))) continue;
      for (const img of anchor.querySelectorAll("img")) {
        const candidate = bestImage(img, base, options.excludeSmall), previous = seen.get(key);
        if (candidate && (!previous || candidate.score > previous.score)) seen.set(key, candidate);
      }
    }
  }
  // Count eligible grid tiles, extract URLs only for selected ordinals.
  function rangeTracker(from, to) {
    const ordinals = new Map(), selected = new Map();
    return {
      get count() { return ordinals.size; },
      get limitReached() { return to > 0 && ordinals.size >= to; },
      get complete() { return to > 0 && ordinals.size >= to && selected.size === to - from + 1; },
      get selectedCount() { return selected.size; },
      observe(key, readImage) {
        let index = ordinals.get(key);
        if (index === undefined) {
          if (to > 0 && ordinals.size >= to) return;
          index = ordinals.size + 1; ordinals.set(key, index);
        }
        if (index < from || (to && index > to)) return;
        const candidate = readImage(), previous = selected.get(index);
        if (candidate && (!previous || candidate.score > previous.score)) selected.set(index, candidate);
      },
      items() { return [...selected.entries()].sort((a,b)=>a[0]-b[0]).map(([index,item])=>({index,url:item.url})); }
    };
  }
  function collectSelected(root, base, profile, options, tracker) {
    if (!root || !options.includeImages) return;
    for (const anchor of root.querySelectorAll("a[href]")) {
      const key = postKey(anchor.getAttribute("href"), base, profile, options.excludeThumbs);
      if (!key || (options.excludeThumbs && anchor.querySelector('[aria-label="Reel" i], [aria-label="Video" i]'))) continue;
      const imgs = [...anchor.querySelectorAll("img")].filter(img => !options.excludeSmall || !img.naturalWidth || !img.naturalHeight || Math.min(img.naturalWidth,img.naturalHeight) >= 120);
      if (!imgs.length) continue;
      tracker.observe(key, () => {
        let best = null;
        for (const img of imgs) {
          const candidate = bestImage(img, base, options.excludeSmall);
          if (candidate && (!best || candidate.score > best.score)) best = candidate;
        }
        return best;
      });
      if (tracker.complete) break;
    }
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = { profileName, postKey, imageUrl, bestImage, collectGrid, rangeTracker, collectSelected }; return; }
  if (globalThis.__instagramMediaScraper) return;
  globalThis.__instagramMediaScraper = true;
  let current = null;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const send = message => new Promise((resolve,reject) => {
    chrome.runtime.sendMessage(message, response => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message)); else resolve(response || {});
    });
  });
  const sameProfile = job => profileName(location.href) === job.profile;
  const images = job => job.tracker.items().map(item => item.url);
  function status(job = current) {
    return { platform: "instagram", running: !!job?.running, resolvingImages: !!job?.preparing, images: job?.tracker.selectedCount || 0, videos: 0, imageCandidates: job?.tracker.count || 0, rangeTo: job?.options.imageTo || 0, completion: job?.completion || "", error: job?.error || "", epoch:job?.epoch };
  }
  function progress(job) { if (current === job) send({ type: "SCRAPE_PROGRESS", ...status(job) }).catch(() => {}); }
  function scan(job) { if (sameProfile(job)) collectSelected(document.querySelector("main"), location.href, job.profile, job.options, job.tracker); }
  function prepare(job) {
    if (current!==job || job.aborted) return Promise.resolve({ok:false,message:"Collection reset."});
    if (job.prepared) return Promise.resolve({ ok: true });
    if (job.promise) return job.promise;
    const selected = job.tracker.items();
    if (!selected.length) { job.error = "No visible post images in the selected range."; progress(job); return Promise.resolve({ ok: false, message: job.error }); }
    job.preparing = true; job.error = ""; progress(job);
    job.promise = send({ type: "PREPARE_INSTAGRAM_IMAGES", sessionId: job.id, epoch:job.epoch, pageTitle: job.profile, images: selected, autoDownload: job.options.autoDownloadImages })
      .then(response => { if (!response.ok) throw new Error(response.message || "Unable to prepare image batches."); job.prepared = true; return response; })
      .catch(err => { job.error = err.message; return { ok: false, message: err.message }; })
      .finally(() => { job.preparing = false; job.promise = null; progress(job); });
    return job.promise;
  }
  function scrollInfo() {
    const el = document.scrollingElement || document.documentElement;
    return {top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight || window.innerHeight};
  }
  async function run(job) {
    let idle=0, step=0, lastHeight=-1;
    try {
      if (current !== job || job.aborted) return;
      const lease = await send({type:"IG_TAB_BEGIN",sessionId:job.id,epoch:job.epoch});
      job.lease = lease.ok;
      for (;current === job && job.running;step++) {
        if (!sameProfile(job)) { job.error="Profile changed. Start again on the intended profile."; job.aborted=true; break; }
        const before=job.tracker.count, previousSelected=job.tracker.selectedCount;
        scan(job); progress(job);
        if (job.tracker.complete) { job.completion="Selected range complete"; break; }
        const s=scrollInfo(), atBottom=s.top+s.viewport>=s.height-8;
        const stable=job.tracker.count===before && job.tracker.selectedCount===previousSelected && s.height===lastHeight;
        idle=(atBottom || job.tracker.limitReached) && stable ? idle+1 : 0;
        lastHeight=s.height;
        if (idle>=job.options.idleLimit) { job.completion=job.tracker.limitReached?"Range reached; some images unavailable":"End of profile reached"; break; }
        if (job.options.maxScrolls>0 && step>=job.options.maxScrolls) { job.completion="Maximum scroll limit reached"; break; }
        if (!job.tracker.limitReached) window.scrollBy(0,Math.max(100,Math.floor(s.viewport*0.8)));
        await sleep(job.options.delayMs);
      }
      if (current!==job || job.aborted) return;
      if (!sameProfile(job)) { job.error="Profile changed; no new batch was saved."; return; }
      if (!job.tracker.complete) scan(job);
      job.running=false;
      if (!job.completion) job.completion="Collection stopped";
      if (!job.tracker.selectedCount) job.error="No available images in the selected range.";
      else await prepare(job);
    } catch(err) { job.error=err.message || "Instagram collection failed."; }
    finally {
      job.running=false; job.finishing=false; progress(job);
      if (job.lease) await send({type:"IG_TAB_END",sessionId:job.id}).catch(()=>{});
    }
  }
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!message || !message.type) return;
    if (message.type === "PING") { reply({ ok: true }); return; }
    if (message.type === "GET_STATUS") { reply(status()); return; }
    if (message.type === "START") {
      const profile = profileName(location.href);
      if (!profile) { reply({ ok: false, message: "Open an Instagram public profile grid first." }); return; }
      if (current?.running || current?.preparing || current?.finishing) { reply({ ok: false, message: "Collection already running." }); return; }
      const options = { ...defaults, ...message.options };
      if (!options.includeImages) { reply({ ok: false, message: "Enable Include images. Instagram video downloading is not supported." }); return; }
      try { const range=ImageRange.bounds(options.imageFrom, options.imageTo); options.imageFrom=range.from; options.imageTo=range.to; } catch (err) { reply({ ok: false, message: err.message }); return; }
      options.delayMs = Math.max(1200, Math.min(60000, Number(options.delayMs) || 1200));
      options.maxScrolls = Math.max(0, Math.floor(Number(options.maxScrolls) || 0));
      options.idleLimit = Math.max(1, Math.min(100, Math.floor(Number(options.idleLimit) || 5)));
      current = { epoch:message.epoch, profile, url: location.origin + "/" + profile + "/", id: "ig_" + Date.now() + "_" + Math.random().toString(36).slice(2), options, tracker: rangeTracker(options.imageFrom,options.imageTo), running: true };
      window.scrollTo(0, 0);
      const job = current;
      reply({ ok: true });
      sleep(options.delayMs).then(() => run(job)).finally(() => { job.finishing = false; });
      return;
    }
    if (message.type === "STOP") { if (current?.running) { current.finishing = true; current.running = false; } reply({ ok: true }); return; }
    if (message.type === "RESET") { if (current) { current.running = false; current.aborted = true; } current = null; reply({ ok: true }); return; }
    if (message.type === "GET_RESULTS") {
      if (current && !sameProfile(current)) { reply({ ok: false, message: "Profile changed. Start again." }); return; }
      reply({ ok: true, platform: "instagram", pageUrl: current?.url || location.href, pageTitle: current?.profile || profileName(location.href), extractedAt: new Date().toISOString(), images: current ? images(current) : [], videos: [] }); return;
    }
    if (message.type === "DOWNLOAD_INSTAGRAM_IMAGES") {
      const job = current;
      if (!job || !sameProfile(job) || job.running || job.finishing || job.aborted) { reply({ ok: false, message: "Finish collection on the intended profile first." }); return; }
      prepare(job).then(result => result.ok ? send({ type: "START_INSTAGRAM_BATCHES", sessionId: job.id, epoch:job.epoch }) : result).then(reply).catch(err => reply({ ok: false, message: err.message }));
      return true;
    }
  });
})();
