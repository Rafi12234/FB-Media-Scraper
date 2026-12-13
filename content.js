const defaultOptions = {
  maxScrolls: 0,
  idleLimit: 5,
  delayMs: 1200,
  includeImages: true,
  includeVideos: true,
  autoDownloadImages: true,
  imageFrom: 1,
  imageTo: 0,
  excludeThumbs: true,
  excludeSmall: true
};

const IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".avif",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
  ".jfif",
  ".pjpeg",
  ".pjp"
];

const VIDEO_EXTENSIONS = [
  ".mp4",
  ".webm",
  ".ogg",
  ".ogv",
  ".mov",
  ".avi",
  ".mkv",
  ".m3u8",
  ".mpd",
  ".flv",
  ".wmv",
  ".3gp",
  ".ts",
  ".m4v",
  ".f4v"
];

const DOWNLOADABLE_VIDEO_EXTENSIONS = [
  ".mp4",
  ".m4v",
  ".webm",
  ".mov"
];

const SMALL_MARKERS = [
  "s24x24",
  "s32x32",
  "s40x40",
  "s50x50",
  "s60x60",
  "s64x64",
  "s80x80",
  "s100x100",
  "s120x120",
  "s128x128",
  "s160x160",
  "s200x200"
];

const state = {
  running: false,
  finishing: false,
  generation: 0,
  epoch: null,
  tracker: null,
  completion: "",
  error: "",
  resolvingImages: false,
  resolveRequestId: 0,
  resolveSessionId: "",
  scrollCount: 0,
  idleCount: 0,
  lastHeight: 0,
  options: Object.assign({}, defaultOptions),
  images: new Set(),
  imageCandidates: new Set(),
  videos: new Set(),
  videoResolved: new Map()
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim().replace(/^['"]|['"]$/g, "");
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:") || lower.startsWith("blob:") || lower.startsWith("javascript:")) {
    return "";
  }
  try {
    return new URL(trimmed, window.location.href).toString();
  } catch (err) {
    return "";
  }
}

function urlHasExtension(url, extensions) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return extensions.some((ext) => path.endsWith(ext));
  } catch (err) {
    return false;
  }
}

function isSmallImageUrl(url) {
  const lower = url.toLowerCase();
  return SMALL_MARKERS.some((marker) => lower.includes(marker));
}

function isVideoThumbnail(url) {
  const lower = url.toLowerCase();
  if (lower.includes("t15.5256")) return true;
  if (lower.includes("/v/t15.")) return true;
  if (lower.includes("_tt") && lower.includes("stp=dst-jpg")) return true;
  return false;
}

function isLikelyImage(url) {
  if (!state.options.includeImages) return false;
  if (!urlHasExtension(url, IMAGE_EXTENSIONS)) return false;
  const lower = url.toLowerCase();
  if (!lower.includes("fbcdn.net") && !lower.includes("scontent.")) return false;
  if (state.options.excludeThumbs && isVideoThumbnail(url)) return false;
  if (state.options.excludeSmall && isSmallImageUrl(url)) return false;
  if (lower.includes("static.xx.fbcdn.net") || lower.includes("rsrc.php")) return false;
  if (lower.includes("emoji")) return false;
  return true;
}

function isFacebookImagePageUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host !== "facebook.com" && !host.endsWith(".facebook.com")) return false;
    const path = parsed.pathname.toLowerCase();
    const params = parsed.searchParams;
    if (path.includes("photo.php") || path.includes("/photo/") || path.includes("/photos/")) return true;
    if (params.has("fbid") || params.has("photo_id")) return true;
    if ((path.includes("/permalink.php") || path.includes("/story.php") || path.includes("/posts/")) &&
      (params.has("story_fbid") || params.has("id"))) {
      return true;
    }
    return false;
  } catch (err) {
    return false;
  }
}

function isImageViewerPage() {
  try {
    const path = window.location.pathname.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    if (path.includes("photo.php") || path.includes("/photo/") || path.includes("/photos/")) return true;
    if (params.has("fbid") || params.has("photo_id")) return true;
    if ((path.includes("/permalink.php") || path.includes("/story.php")) && params.has("story_fbid")) return true;
    return false;
  } catch (err) {
    return false;
  }
}

function isLikelyVideo(url) {
  if (!state.options.includeVideos) return false;
  const lower = url.toLowerCase();
  if (urlHasExtension(url, VIDEO_EXTENSIONS)) return true;
  if (lower.includes("/videos/") || lower.includes("/reel/") || lower.includes("/reels/")) return true;
  if (lower.includes("video.php") || lower.includes("watch/?v=")) return true;
  if (lower.includes("fb.watch")) return true;
  return false;
}

function isDirectVideoFile(url) {
  return urlHasExtension(url, DOWNLOADABLE_VIDEO_EXTENSIONS);
}

function decodeEscapes(value) {
  return String(value || "")
    .replace(/\\u0025/g, "%")
    .replace(/\\u0026/g, "&")
    .replace(/\\u003D/g, "=")
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/");
}

function cleanPageTitle(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  text = text.replace(/^\(\d+\)\s*/, "");
  text = text.replace(/\s*[\-|•]\s*facebook.*$/i, "");
  text = text.replace(/\s*\(\d+\)\s*$/i, "");
  text = text.replace(/\s+messaged you.*$/i, "");
  text = text.replace(/\s+sent you.*$/i, "");
  text = text.replace(/\s+commented on.*$/i, "");
  text = text.replace(/\s+reacted to.*$/i, "");
  text = text.replace(/\s+liked.*$/i, "");
  text = text.replace(/\s+shared.*$/i, "");
  text = text.replace(/\s+posted.*$/i, "");
  return text.trim();
}

function getPageNameFromUrl() {
  try {
    const parsed = new URL(window.location.href);
    const params = parsed.searchParams;
    const path = parsed.pathname || "/";
    const segments = path.split("/").filter(Boolean).map((seg) => seg.trim()).filter(Boolean);
    const reserved = new Set([
      "photo.php",
      "photos",
      "photo",
      "permalink.php",
      "story.php",
      "posts",
      "reel",
      "reels",
      "videos",
      "watch",
      "watch.php",
      "login",
      "people",
      "marketplace",
      "events",
      "saved",
      "hashtag",
      "groups",
      "pages",
      "profile.php",
      "stories",
      "notifications",
      "messages",
      "messaging"
    ]);

    if (segments[0] === "groups" && segments[1]) {
      return `groups_${segments[1]}`;
    }

    if (segments[0] === "messages" && segments[1] === "t" && segments[2]) {
      return segments[2];
    }

    if (segments[0] === "pages" && segments[1]) {
      return segments[1];
    }

    if (segments[0] === "profile.php") {
      const id = params.get("id");
      if (id) return `profile_${id}`;
    }

    for (const segment of segments) {
      if (reserved.has(segment.toLowerCase())) {
        continue;
      }
      return segment;
    }

    const id = params.get("id") || params.get("story_fbid") || params.get("fbid");
    if (id) return `fb_${id}`;
  } catch (err) {
    return "";
  }
  return "";
}

function getStablePageTitle() {
  const fromUrl = getPageNameFromUrl();
  if (fromUrl) {
    return cleanPageTitle(fromUrl);
  }

  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle && ogTitle.content) {
    const cleaned = cleanPageTitle(ogTitle.content);
    if (cleaned) return cleaned;
  }

  const metaTitle = document.querySelector('meta[name="title"], meta[property="title"]');
  if (metaTitle && metaTitle.content) {
    const cleaned = cleanPageTitle(metaTitle.content);
    if (cleaned) return cleaned;
  }

  const h1 = document.querySelector("h1");
  if (h1 && h1.textContent) {
    const cleaned = cleanPageTitle(h1.textContent);
    if (cleaned) return cleaned;
  }

  const cleanedTitle = cleanPageTitle(document.title || "");
  if (cleanedTitle) return cleanedTitle;

  return "";
}

function extractVideoUrlsFromText(text) {
  const found = new Set();
  const patterns = [
    /"playable_url_quality_hd"\s*:\s*"(.*?)"/g,
    /"playable_url"\s*:\s*"(.*?)"/g,
    /"playable_url_dash"\s*:\s*"(.*?)"/g,
    /property=\\"og:video(?:\:url)?\\"\s+content=\\"(.*?)\\"/g,
    /property=\\"og:video(?:\:url)?\\"\s+content=\"(.*?)\"/g
  ];

  patterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(text))) {
      const decoded = decodeEscapes(match[1]);
      const url = normalizeUrl(decoded);
      if (url && isDirectVideoFile(url)) {
        found.add(url);
      }
    }
  });

  const rawMatches = text.match(/https?:\/\/[^"\s]+/g) || [];
  rawMatches.forEach((raw) => {
    const url = normalizeUrl(raw);
    if (url && isDirectVideoFile(url)) {
      found.add(url);
    }
  });

  const escapedMatches = text.match(/https?:\\\/\\\/[^"\s]+/g) || [];
  escapedMatches.forEach((raw) => {
    const decoded = decodeEscapes(raw);
    const url = normalizeUrl(decoded);
    if (url && isDirectVideoFile(url)) {
      found.add(url);
    }
  });

  return Array.from(found);
}

async function resolveVideoLink(url) {
  if (isDirectVideoFile(url)) {
    return [url];
  }
  try {
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) {
      return [];
    }
    const text = await response.text();
    return extractVideoUrlsFromText(text);
  } catch (err) {
    return [];
  }
}

async function resolveVideoLinks() {
  const directVideos = new Set();
  let skipped = 0;
  const links = Array.from(state.videos);
  for (const link of links) {
    if (!link) continue;
    if (state.videoResolved.has(link)) {
      const cached = state.videoResolved.get(link) || [];
      if (cached.length === 0 && !isDirectVideoFile(link)) {
        skipped += 1;
      }
      cached.forEach((item) => directVideos.add(item));
      continue;
    }

    if (isDirectVideoFile(link)) {
      state.videoResolved.set(link, [link]);
      directVideos.add(link);
      continue;
    }

    const resolved = await resolveVideoLink(link);
    state.videoResolved.set(link, resolved);
    if (resolved.length === 0) {
      skipped += 1;
    } else {
      resolved.forEach((item) => directVideos.add(item));
    }
  }

  return { directVideos: Array.from(directVideos), skipped };
}

function extractDirectVideosFromDom() {
  const chunks = [];
  if (document.documentElement && document.documentElement.innerHTML) {
    chunks.push(document.documentElement.innerHTML);
  }
  document.querySelectorAll("script").forEach((script) => {
    const text = script.textContent || "";
    if (text) {
      chunks.push(text);
    }
  });
  return extractVideoUrlsFromText(chunks.join("\n"));
}

function photoIdentity(url) {
  if (!isFacebookImagePageUrl(url)) return "";
  const u = new URL(url), id = u.searchParams.get("fbid") || u.searchParams.get("photo_id");
  if (id) return "photo:"+id;
  const parts=u.pathname.split("/").filter(Boolean);
  const last=parts.at(-1);
  if (last && /^\d+$/.test(last) && (parts.includes("photos") || parts.includes("photo"))) return "photo:"+last;
  return u.origin+u.pathname+(u.searchParams.has("story_fbid")?"?story_fbid="+u.searchParams.get("story_fbid"):"");
}
function addVideo(url) { if (url && isLikelyVideo(url)) state.videos.add(url); }
function collectPhoto(url, direct=false) {
  if (!state.options.includeImages || !state.tracker || !url) return;
  const key=direct ? "direct:"+new URL(url).pathname : photoIdentity(url);
  if (!key) return;
  state.tracker.observe(key,()=>({url,direct}));
}
function extractAll() {
  const tracker=state.tracker;
  if (!tracker) return;
  // Photo links in DOM order; do not store URLs outside the selected range.
  if (state.options.includeImages && !tracker.limitReached) {
    for (const anchor of document.querySelectorAll("a[href]")) {
      const url=normalizeUrl(anchor.getAttribute("href"));
      if (isFacebookImagePageUrl(url) && anchor.querySelector("img")) collectPhoto(url);
      if (tracker.limitReached) break;
    }
    // Preserve direct-image support on standalone image viewers, without
    // mixing thumbnail variants with photo-page ordinals.
    if (!tracker.count && isImageViewerPage()) {
      const best=[...document.querySelectorAll("img")].filter(img=>isLikelyImage(normalizeUrl(img.currentSrc || img.src))).sort((a,b)=>(b.naturalWidth*b.naturalHeight)-(a.naturalWidth*a.naturalHeight))[0];
      if (best) collectPhoto(normalizeUrl(best.currentSrc || best.src),true);
    }
  }
  if (state.options.includeVideos && !tracker.limitReached) {
    for (const node of document.querySelectorAll("video, source, a[href]")) addVideo(normalizeUrl(node.getAttribute("src") || node.getAttribute("href")));
  }
}
function status() {
  return {platform:"facebook",running:state.running,resolvingImages:state.resolvingImages,imageCandidates:state.tracker?.count || 0,images:state.resolvingImages || state.resolveSessionId ? state.images.size : state.tracker?.selectedCount || 0,videos:state.videos.size,rangeTo:state.options.imageTo,completion:state.completion,error:state.error,epoch:state.epoch};
}
function sendProgress() {
  chrome.runtime.sendMessage({type:"SCRAPE_PROGRESS",...status()}).catch(()=>{});
}
function sendResolveImages(urls, requestId, sessionId, pageTitle, pageUrl) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: "RESOLVE_IMAGES", urls, requestId, sessionId, pageTitle, pageUrl, autoDownloadImages: state.options.autoDownloadImages, epoch:state.epoch },
      (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        resolve({ ok:false, images: [], message:err.message });
        return;
      }
      resolve(response || {});
      }
    );
  });
}

function resetLocal() {
  state.generation++; state.resolveRequestId++;
  state.running=false; state.finishing=false; state.resolvingImages=false; state.resolveSessionId="";
  state.images.clear(); state.imageCandidates.clear(); state.videos.clear(); state.videoResolved.clear();
  state.tracker=null; state.completion=""; state.error=""; state.epoch=null;
  state.scrollCount=0;state.idleCount=0;state.lastHeight=0;
}
async function resolveFullSizeImages(generation) {
  if (generation!==state.generation || !state.options.includeImages) return;
  const candidates=state.tracker.items();
  if (!candidates.length) { sendProgress(); return; }
  state.resolvingImages=true;
  const requestId=++state.resolveRequestId, sessionId="fb_"+Date.now()+"_"+Math.random().toString(36).slice(2);
  state.resolveSessionId=sessionId;
  sendProgress();
  const response=await sendResolveImages(candidates,requestId,sessionId,getStablePageTitle(),location.href);
  if (generation!==state.generation || requestId!==state.resolveRequestId) return;
  for (const url of response.images || []) if (isLikelyImage(url)) state.images.add(url);
  if (response.ok===false) state.error=response.message || "Image resolution interrupted; check saved batches.";
  state.resolvingImages=false;
  if(response.queued)state.completion="Photo resolution queued in background";
  sendProgress();
}
async function runScrape(generation) {
  let idle=0, step=0, lastHeight=-1;
  const page=location.href, leaseId="fbtab_"+generation+"_"+Date.now();
  let leased=false;
  try {
    const lease=await chrome.runtime.sendMessage({type:"IG_TAB_BEGIN",sessionId:leaseId,epoch:state.epoch});
    leased=!!lease?.ok;
    if (generation!==state.generation) return;
    await sleep(state.options.delayMs);
    while (generation===state.generation && state.running) {
      if (location.href!==page) { state.error="Page changed. Start again."; return; }
      const before=state.tracker.count, beforeVideos=state.videos.size;
      extractAll(); sendProgress();
      if (state.tracker.limitReached) {state.completion="Selected range complete";break;}
      const el=document.scrollingElement || document.documentElement;
      const height=el.scrollHeight, viewport=el.clientHeight || window.innerHeight;
      const atBottom=el.scrollTop+viewport>=height-8;
      idle=atBottom && height===lastHeight && before===state.tracker.count && beforeVideos===state.videos.size ? idle+1 : 0;
      lastHeight=height;
      if (idle>=state.options.idleLimit) {state.completion="End of page reached";break;}
      if (state.options.maxScrolls>0 && step>=state.options.maxScrolls) {state.completion="Maximum scroll limit reached";break;}
      window.scrollBy(0,Math.max(100,Math.floor(viewport*0.8)));step++;
      await sleep(state.options.delayMs);
    }
    if (generation!==state.generation) return;
    state.running=false; state.finishing=true;
    if (!state.completion) state.completion="Collection stopped";
    await resolveFullSizeImages(generation);
  } catch(err) {if(generation===state.generation)state.error=err.message;}
  finally {
    if(generation===state.generation){state.running=false;state.finishing=false;sendProgress();}
    if(leased)chrome.runtime.sendMessage({type:"IG_TAB_END",sessionId:leaseId}).catch(()=>{});
  }
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if (!message || !message.type) return;
  if (message.type==="START") {
    if(state.running || state.finishing || state.resolvingImages){sendResponse({ok:false,message:"Collection already running."});return;}
    const options={...defaultOptions,...message.options};
    try {const r=ImageRange.bounds(options.imageFrom,options.imageTo);options.imageFrom=r.from;options.imageTo=r.to;}
    catch(err){sendResponse({ok:false,message:err.message});return;}
    resetLocal();state.options=options;state.epoch=message.epoch;state.tracker=ImageRange.tracker(options.imageFrom,options.imageTo);
    state.running=true;window.scrollTo(0,0);const generation=state.generation;
    sendResponse({ok:true});runScrape(generation);return;
  }
  if(message.type==="STOP"){if(state.running){state.running=false;state.finishing=true;}sendResponse({ok:true});return;}
  if(message.type==="RESET"){resetLocal();sendResponse({ok:true});return;}
  if(message.type==="GET_RESULTS"){
    sendResponse({ok:true,platform:"facebook",pageUrl:location.href,pageTitle:getStablePageTitle(),extractedAt:new Date().toISOString(),images:[...state.images],videos:[...state.videos],sessionId:state.resolveSessionId,epoch:state.epoch,running:state.running||state.finishing||state.resolvingImages});return;
  }

  if (message.type === "PING") {
    sendResponse({ ok: true });
    return;
  }

  if (message.type === "EXTRACT_DIRECT_VIDEOS") {
    sendResponse({ ok: true, directVideos: extractDirectVideosFromDom() });
    return;
  }
  if (message.type === "RESOLVE_VIDEOS") {
    resolveVideoLinks().then(sendResponse).catch(() => sendResponse({ directVideos: [], skipped: 0 }));
    return true;
  }

  if (message.type === "IMAGE_RESOLVE_BATCH") {
    if (!state.resolveSessionId || message.sessionId !== state.resolveSessionId) {
      return;
    }
    const batchImages = Array.isArray(message.images) ? message.images : [];
    batchImages.forEach((url) => {if(isLikelyImage(url))state.images.add(url);});
    sendProgress();
    return;
  }

  if (message.type === "GET_STATUS") {
    sendResponse(status());
  }
});
