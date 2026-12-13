importScripts("recovery.js", "batch_download.js");

let downloadInProgress = false;
let mediaOwner = null;
let imageResolveInProgress = false;
let resolveOwner = null;
let imageResolveCancel = false;
let batchDownloadInProgress = false;
const imageResolveSessions = new Map();
const activeBatchDownloads = new Set();
let autoDownloadQueue = Promise.resolve();
let resetEpoch=null, resetting=false;
const activeZipDownloads=new Set();
const isCurrentEpoch=epoch=>!resetting && epoch===resetEpoch;


function saveSessions() {
  const sessionsData = {};
  imageResolveSessions.forEach((session, key) => {
    sessionsData[key] = {
      sessionId: session.sessionId,
      pageTitle: session.pageTitle,
      platform: session.platform || "facebook",
      autoPending: Boolean(session.autoPending),
      imageBaseName: session.imageBaseName,
      timestamp: session.timestamp,
      batchTotal: session.batchTotal,
      batches: Array.from(session.batches.entries()),
      batchCandidates: Array.from(session.batchCandidates.entries()),
      downloadedBatches: Array.from(session.downloadedBatches)
    };
  });
  return chrome.storage.local.set({ imageResolveSessions: sessionsData, resetEpoch });
}

function loadSessions() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['imageResolveSessions','resetEpoch'], (result) => {
      resetEpoch=result.resetEpoch || 'initial';
      const sessionsData = result.imageResolveSessions || {};
      Object.keys(sessionsData).forEach((key) => {
        const data = sessionsData[key];
        imageResolveSessions.set(key, {
          sessionId: data.sessionId,
          pageTitle: data.pageTitle,
          platform: data.platform || "facebook",
          autoPending: Boolean(data.autoPending),
          imageBaseName: data.imageBaseName,
          timestamp: data.timestamp,
          batchTotal: data.batchTotal,
          batches: new Map(data.batches || []),
          batchCandidates: new Map(data.batchCandidates || []),
          downloadedBatches: new Set(data.downloadedBatches || [])
        });
      });
      resolve();
    });
  });
}

const sessionsReady = loadSessions();

const VIDEO_FALLBACK_EXTENSION = ".mp4";
const DOWNLOAD_DELAY_MS = 800;
const TAB_LOAD_TIMEOUT_MS = 30000;
const IMAGE_PAGE_DELAY_MS = 1200;
const IMAGE_BATCH_SIZE = 300;
const VIDEO_CONTENT_PREFIX = "video/";
const DOWNLOADABLE_VIDEO_EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov"];
const ZIP_MIME = "application/zip";
const MAX_ZIP_BYTES = 500 * 1024 * 1024;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createCrcTable() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = createCrcTable();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const index = (crc ^ bytes[i]) & 0xff;
    crc = (crc >>> 8) ^ CRC_TABLE[index];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildLocalHeader(nameLength, size, crc) {
  const buffer = new ArrayBuffer(30);
  const view = new DataView(buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, nameLength, true);
  view.setUint16(28, 0, true);
  return new Uint8Array(buffer);
}

function buildCentralHeader(nameLength, size, crc, offset) {
  const buffer = new ArrayBuffer(46);
  const view = new DataView(buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, 0, true);
  view.setUint16(14, 0, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, nameLength, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, offset, true);
  return new Uint8Array(buffer);
}

function buildEndHeader(entries, centralSize, centralOffset) {
  const buffer = new ArrayBuffer(22);
  const view = new DataView(buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, entries, true);
  view.setUint16(10, entries, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, centralOffset, true);
  view.setUint16(20, 0, true);
  return new Uint8Array(buffer);
}

async function buildZip(entries, onProgress) {
  const encoder = new TextEncoder();
  const fileParts = [];
  const centralParts = [];
  const centralRecords = [];
  let offset = 0;
  const totalFiles = entries.length;
  let processedFiles = 0;

  const reportProgress = () => {
    if (typeof onProgress !== "function") return;
    onProgress({ current: processedFiles, total: totalFiles });
  };

  reportProgress();

  for (const entry of entries) {
    const data = new Uint8Array(await entry.blob.arrayBuffer());
    const nameBytes = encoder.encode(entry.name);
    const checksum = crc32(data);
    const localHeader = buildLocalHeader(nameBytes.length, data.length, checksum);

    fileParts.push(localHeader, nameBytes, data);
    centralRecords.push({ nameBytes, checksum, size: data.length, offset });
    offset += localHeader.length + nameBytes.length + data.length;
    processedFiles += 1;
    reportProgress();
  }

  let centralSize = 0;
  centralRecords.forEach((record) => {
    const centralHeader = buildCentralHeader(record.nameBytes.length, record.size, record.checksum, record.offset);
    centralParts.push(centralHeader, record.nameBytes);
    centralSize += centralHeader.length + record.nameBytes.length;
  });

  const endHeader = buildEndHeader(centralRecords.length, centralSize, offset);
  processedFiles = totalFiles;
  reportProgress();
  return new Blob([...fileParts, ...centralParts, endHeader], { type: ZIP_MIME });
}

function sendProgress(message) {
  if(resetting || (message.sessionId && !imageResolveSessions.has(message.sessionId)))return;
  chrome.runtime.sendMessage({...message,epoch:resetEpoch}).catch(()=>{});
}

async function createAndDownloadZip(entries, zipName, progressInfo, canceled=()=>false) {
  if(resetting || canceled())return null;
  if (!entries.length) return { saved: 0, bytes: 0 };

  const zipProgress = Object.assign({}, progressInfo || {});
  sendProgress({ type: "DOWNLOAD_PROGRESS", stage: "zip", current: 0, total: entries.length, ...zipProgress });

  let zipBlob;
  try {
    zipBlob = await buildZip(entries, (progress) => {
      if(canceled() || resetting)throw new Error('Reset');
      sendProgress({
        type: "DOWNLOAD_PROGRESS",
        stage: "zip",
        current: progress.current || 0,
        total: progress.total || entries.length,
        ...zipProgress
      });
    });
  } catch (err) {
    if(!canceled() && !resetting)sendProgress({
      type: "DOWNLOAD_ERROR",
      message: `Zip build failed: ${err && err.message ? err.message : "Unknown error"}`
    });
    return null;
  }

  if(canceled() || resetting)return null;
  sendProgress({ type: "DOWNLOAD_PROGRESS", stage: "zip", current: entries.length, total: entries.length, ...zipProgress });

  if (zipBlob.size > MAX_ZIP_BYTES) {
    sendProgress({
      type: "DOWNLOAD_ERROR",
      message: `Zip too large (${Math.round(zipBlob.size / (1024 * 1024))} MB). Reduce selection or disable zip mode.`
    });
    return null;
  }

  if(resetting || canceled())return null;
  let zipUrl = "";
  let revokeUrl = false;
  try {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      zipUrl = URL.createObjectURL(zipBlob);
      revokeUrl = true;
    } else {
      zipUrl = await blobToDataUrl(zipBlob);
    }
  } catch (err) {
    sendProgress({
      type: "DOWNLOAD_ERROR",
      message: `Zip URL failed: ${err && err.message ? err.message : "Unknown error"}`
    });
    return null;
  }

  try {
    if(resetting || canceled())return null;
    await downloadFile(zipUrl, zipName, canceled);
  } catch (err) {
    if(!canceled() && !resetting)sendProgress({
      type: "DOWNLOAD_ERROR",
      message: `Zip download failed: ${err && err.message ? err.message : "Unknown error"}`
    });
    return null;
  } finally {
    if (revokeUrl) {
      setTimeout(() => URL.revokeObjectURL(zipUrl), 60000);
    }
  }

  return { saved: entries.length, bytes: zipBlob.size };
}

function formatTimestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "_" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

function sanitizeBaseName(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const ascii = raw.normalize("NFKD").replace(/[^\x20-\x7E]/g, "");
  const cleaned = ascii.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  if (!cleaned) return "";
  return cleaned.slice(0, 60);
}

function chunkArray(items, size) {
  const list = Array.isArray(items) ? items : [];
  if (size <= 0) return [list];
  const result = [];
  for (let i = 0; i < list.length; i += size) {
    result.push(list.slice(i, i + size));
  }
  return result;
}

function buildImageZipName(folder, batchIndex, batchTotal) {
  if (batchTotal <= 1) return `${folder}.zip`;
  return `${folder}_part${String(batchIndex).padStart(2, "0")}.zip`;
}

function getExtension(url, fallback) {
  try {
    const path = new URL(url).pathname;
    const dot = path.lastIndexOf(".");
    if (dot !== -1 && dot < path.length - 1) {
      return path.slice(dot).toLowerCase();
    }
  } catch (err) {
    // ignore
  }
  return fallback || "";
}

function decodeEscapes(value) {
  return String(value || "")
    .replace(/\\u0025/g, "%")
    .replace(/\\u0026/g, "&")
    .replace(/\\u003D/g, "=")
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/");
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectDirectVideoMatches(text) {
  const matches = [];
  const patterns = [
    /"playable_url_quality_hd"\s*:\s*"(.*?)"/g,
    /"playable_url"\s*:\s*"(.*?)"/g,
    /"progressive_url"\s*:\s*"(.*?)"/g,
    /"hd_src_no_ratelimit"\s*:\s*"(.*?)"/g,
    /"sd_src_no_ratelimit"\s*:\s*"(.*?)"/g,
    /"hd_src"\s*:\s*"(.*?)"/g,
    /"sd_src"\s*:\s*"(.*?)"/g,
    /"browser_native_hd_url"\s*:\s*"(.*?)"/g,
    /"browser_native_sd_url"\s*:\s*"(.*?)"/g,
    /property=\\"og:video(?:\\:url)?\\"\s+content=\\"(.*?)\\"/g,
    /property=\\"og:video(?:\\:url)?\\"\s+content=\"(.*?)\"/g
  ];

  patterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(text))) {
      const decoded = decodeEscapes(match[1]);
      if (decoded) {
        matches.push({ url: decoded, index: match.index });
      }
    }
  });

  return matches;
}

function extractDirectVideosFromText(text) {
  const found = new Set();
  collectDirectVideoMatches(text).forEach((match) => {
    found.add(match.url);
  });
  const cleaned = text.replace(/\\"/g, '"');
  if (cleaned !== text) {
    collectDirectVideoMatches(cleaned).forEach((match) => {
      found.add(match.url);
    });
  }
  return Array.from(found);
}

function extractOgVideoFromText(text) {
  const found = new Set();
  const patterns = [
    /property=\\"og:video(?:\\:url)?\\"\s+content=\\"(.*?)\\"/g,
    /property=\\"og:video(?:\\:url)?\\"\s+content=\"(.*?)\"/g,
    /property="og:video(?:\:url)?"\s+content="(.*?)"/g
  ];

  patterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(text))) {
      const decoded = decodeEscapes(match[1]);
      if (decoded) {
        found.add(decoded);
      }
    }
  });

  return Array.from(found);
}

function extractVideoIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname || "";
    const parts = pathname.split("/").filter(Boolean);

    if (parsed.hostname.endsWith("fb.watch") && parts[0]) {
      return parts[0];
    }

    const vParam = parsed.searchParams.get("v");
    if (vParam) {
      return vParam;
    }

    const videosIndex = parts.indexOf("videos");
    if (videosIndex !== -1 && parts[videosIndex + 1]) {
      return parts[videosIndex + 1];
    }

    const reelIndex = parts.indexOf("reel");
    if (reelIndex !== -1 && parts[reelIndex + 1]) {
      return parts[reelIndex + 1];
    }

    const reelsIndex = parts.indexOf("reels");
    if (reelsIndex !== -1 && parts[reelsIndex + 1]) {
      return parts[reelsIndex + 1];
    }

    return "";
  } catch (err) {
    return "";
  }
}

function extractDirectVideosForId(text, videoId) {
  if (!videoId) return [];
  const safeId = escapeRegExp(videoId);
  const idPattern = new RegExp(
    `(?:"|\\")video_id(?:"|\\")\\s*:\\s*(?:"|\\")?${safeId}(?:"|\\")?` +
      `|(?:"|\\")videoID(?:"|\\")\\s*:\\s*(?:"|\\")?${safeId}(?:"|\\")?`,
    "g"
  );
  const idIndexes = [];
  let match;
  while ((match = idPattern.exec(text))) {
    idIndexes.push(match.index);
  }

  if (idIndexes.length === 0) {
    return [];
  }

  const matches = collectDirectVideoMatches(text);
  if (matches.length === 0) {
    return [];
  }

  const scored = matches.map((item) => {
    let minDist = Infinity;
    idIndexes.forEach((idx) => {
      const dist = Math.abs(item.index - idx);
      if (dist < minDist) {
        minDist = dist;
      }
    });
    return { url: item.url, dist: minDist };
  });

  scored.sort((a, b) => a.dist - b.dist);
  const bestDist = scored[0].dist;
  const found = new Set();
  scored.forEach((item) => {
    if (item.dist <= bestDist + 2000) {
      found.add(item.url);
    }
  });

  return Array.from(found);
}

function pickBestVideo(urls) {
  if (!urls.length) return "";
  const hd = urls.find((url) => url.includes("hd"));
  return hd || urls[0];
}

function isDirectVideoFile(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return DOWNLOADABLE_VIDEO_EXTENSIONS.some((ext) => path.endsWith(ext));
  } catch (err) {
    return false;
  }
}

async function verifyVideoUrl(url) {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Range: "bytes=0-1" },
      credentials: "include",
      cache: "no-store"
    });
    if (!(response.status === 200 || response.status === 206)) {
      return false;
    }
    const contentType = response.headers.get("content-type") || "";
    return contentType.startsWith(VIDEO_CONTENT_PREFIX);
  } catch (err) {
    return false;
  }
}

function downloadFile(url, fileName, canceled=()=>false) {
  return new Promise((resolve, reject) => {
    let downloadId = null;
    let finished = false;
    function finish(err) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if(downloadId!==null)activeZipDownloads.delete(downloadId);
      chrome.downloads.onChanged.removeListener(onChanged);
      err ? reject(err) : resolve(downloadId);
    }
    function onChanged(delta) {
      if (delta.id !== downloadId || !delta.state) return;
      if (delta.state.current === "complete") finish();
      if (delta.state.current === "interrupted") finish(new Error("ZIP download interrupted"));
    }
    const timeout = setTimeout(() => finish(new Error("ZIP download timed out; checkpoint retained")), 10 * 60 * 1000);
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.download({ url, filename: fileName, saveAs: false }, (id) => {
      const err = chrome.runtime.lastError;
      if (err || !id) {
        finish(new Error(err ? err.message : "ZIP download failed"));
        return;
      }
      downloadId = id;
      if(resetting || canceled()){chrome.downloads.cancel(id).catch(()=>{});finish(new Error("Reset"));return;}
      activeZipDownloads.add(id);
      // Small ZIPs can finish before the listener sees their completion event.
      chrome.downloads.search({ id }, (items) => {
        if (chrome.runtime.lastError || !items || !items.length) return;
        if (items[0].state === "complete") finish();
        if (items[0].state === "interrupted") finish(new Error("ZIP download interrupted"));
      });
    });
  });
}

async function blobToDataUrl(blob) {
  if (typeof FileReaderSync !== "undefined") {
    const reader = new FileReaderSync();
    return reader.readAsDataURL(blob);
  }

  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Failed to read blob"));
      reader.readAsDataURL(blob);
    });
  }

  throw new Error("No FileReader available");
}

async function fetchAsBlob(url) {
  const response = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Fetch failed: ${response.status}`);
  }
  return response.blob();
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let timeoutId;

    const listener = (updatedTabId, info) => {
      if (updatedTabId !== tabId) {
        return;
      }
      if (info.status === "complete") {
        cleanup();
        resolve(true);
      }
    };

    const cleanup = () => {
      clearTimeout(timeoutId);
      chrome.tabs.onUpdated.removeListener(listener);
    };

    chrome.tabs.onUpdated.addListener(listener);

    timeoutId = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response || {});
    });
  });
}

async function ensureContentScript(tabId) {
  try {
    await sendMessageToTab(tabId, { type: "PING" });
    return true;
  } catch (err) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["image_range.js", "content.js"]
      });
      await sendMessageToTab(tabId, { type: "PING" });
      return true;
    } catch (err2) {
      return false;
    }
  }
}

async function getPageTextFromTab(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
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
        return chunks.join("\n");
      }
    });
    const entry = Array.isArray(results) ? results[0] : null;
    return entry && typeof entry.result === "string" ? entry.result : "";
  } catch (err) {
    return "";
  }
}

async function resolveVideoInTab(url) {
  if (!url) {
    return [];
  }
  if (isDirectVideoFile(url)) {
    return [url];
  }
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id;
  if (!tabId) {
    return [];
  }

  await waitForTabComplete(tabId, TAB_LOAD_TIMEOUT_MS);
  const text = await getPageTextFromTab(tabId);
  await chrome.tabs.remove(tabId);

  if (!text) {
    return [];
  }

  const videoId = extractVideoIdFromUrl(url);
  const scoped = extractDirectVideosForId(text, videoId);
  if (scoped.length > 0) {
    return scoped;
  }

  const ogOnly = extractOgVideoFromText(text);
  if (ogOnly.length > 0) {
    return ogOnly;
  }

  const allDirect = Array.from(new Set(extractDirectVideosFromText(text)));
  if (allDirect.length === 1) {
    return allDirect;
  }

  return [];
}

async function extractBestImageFromTab(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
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

        const normalizeUrl = (raw) => {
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
        };

        const urlHasExtension = (url, extensions) => {
          try {
            const path = new URL(url).pathname.toLowerCase();
            return extensions.some((ext) => path.endsWith(ext));
          } catch (err) {
            return false;
          }
        };

        const isCandidateUrl = (url) => {
          if (!url) return false;
          const lower = url.toLowerCase();
          if (!lower.includes("fbcdn.net") && !lower.includes("scontent.") && !lower.includes("fbsbx.com")) {
            return false;
          }
          if (lower.includes("static.xx.fbcdn.net") || lower.includes("rsrc.php")) return false;
          if (lower.includes("emoji")) return false;
          if (!urlHasExtension(url, IMAGE_EXTENSIONS)) return false;
          return true;
        };

        const pickLargestFromSrcset = (value) => {
          if (!value) return "";
          const entries = value.split(",");
          let bestUrl = "";
          let bestScore = 0;
          entries.forEach((entry) => {
            const parts = entry.trim().split(/\s+/);
            const url = normalizeUrl(parts[0]);
            if (!url) return;
            const descriptor = parts[1] || "";
            let score = 0;
            if (descriptor.endsWith("w")) {
              score = parseInt(descriptor, 10) || 0;
            } else if (descriptor.endsWith("x")) {
              score = Math.round((parseFloat(descriptor) || 0) * 1000);
            }
            if (score >= bestScore) {
              bestScore = score;
              bestUrl = url;
            }
          });
          return bestUrl;
        };

        const ogImages = [];
        [
          'meta[property="og:image"]',
          'meta[property="og:image:secure_url"]',
          'meta[name="twitter:image"]',
          'link[rel="image_src"]'
        ].forEach((selector) => {
          document.querySelectorAll(selector).forEach((node) => {
            const raw = node.getAttribute("content") || node.getAttribute("href") || "";
            const url = normalizeUrl(raw);
            if (isCandidateUrl(url)) {
              ogImages.push(url);
            }
          });
        });

        const candidates = new Set(ogImages);
        let bestUrl = "";
        let bestArea = 0;

        document.querySelectorAll("img").forEach((img) => {
          const direct = normalizeUrl(img.currentSrc || img.getAttribute("src"));
          if (isCandidateUrl(direct)) {
            const width = img.naturalWidth || img.width || 0;
            const height = img.naturalHeight || img.height || 0;
            const area = width * height;
            if (area >= bestArea) {
              bestArea = area;
              bestUrl = direct;
            }
            candidates.add(direct);
          }

          const srcset = img.getAttribute("srcset") || "";
          const largest = pickLargestFromSrcset(srcset);
          if (isCandidateUrl(largest)) {
            candidates.add(largest);
          }
        });

        if (!bestUrl) {
          bestUrl = ogImages[0] || Array.from(candidates)[0] || "";
        }

        return { bestUrl, candidates: Array.from(candidates), ogImages };
      }
    });

    const entry = Array.isArray(results) ? results[0] : null;
    return entry && entry.result ? entry.result : { bestUrl: "", candidates: [], ogImages: [] };
  } catch (err) {
    return { bestUrl: "", candidates: [], ogImages: [] };
  }
}

async function resolveImageInTab(url) {
  if (!url) return "";
  const tab = await chrome.tabs.create({ url, active: false });
  const tabId = tab.id;
  if (!tabId) return "";

  try {
    await waitForTabComplete(tabId, TAB_LOAD_TIMEOUT_MS);
    await sleep(IMAGE_PAGE_DELAY_MS);
    let data = await extractBestImageFromTab(tabId);
    if (!data.bestUrl) {
      await sleep(IMAGE_PAGE_DELAY_MS);
      data = await extractBestImageFromTab(tabId);
    }
    return data.bestUrl || "";
  } finally {
    try {
      await chrome.tabs.remove(tabId);
    } catch (err) {
      // ignore
    }
  }
}

async function resolveImagesSequential(urls, context) {
  const resolved = new Set();
  let skipped = 0;
  const list = Array.isArray(urls) ? urls : [];
  const batchSize = IMAGE_BATCH_SIZE;
  const batchTotal = batchSize > 0 ? Math.ceil(list.length / batchSize) : 0;
  const tabId = context && context.tabId ? context.tabId : null;
  const sessionId = context && context.sessionId ? context.sessionId : "";

  let batchIndex = 1;
  let batchProcessed = 0;
  let batchResolved = [];

  for (let index = 0; index < list.length; index += 1) {
    if (imageResolveCancel || !isCurrentEpoch(context.epoch) || !imageResolveSessions.has(sessionId)) break;
    batchProcessed += 1;
    const batchSizeTotal = Math.min(batchSize, list.length - (batchIndex - 1) * batchSize);
    sendProgress({
      type: "IMAGE_RESOLVE_PROGRESS",
      current: index + 1,
      total: list.length,
      batchIndex,
      batchTotal,
      batchCurrent: batchProcessed,
      batchSize: batchSizeTotal
    });

    const source = list[index];
    const candidate = source && typeof source === "object"
      ? source : { url: source, index: index + 1 };
    let bestUrl='';
    try {bestUrl=candidate.direct ? candidate.url : await resolveImageInTab(candidate.url);}catch(_){/* unavailable photo; continue */}
    if (!isCurrentEpoch(context.epoch) || !imageResolveSessions.has(sessionId)) break;
    if (bestUrl && !resolved.has(bestUrl)) {
      resolved.add(bestUrl);
      batchResolved.push({ url: bestUrl, index: candidate.index });
    } else {
      skipped += 1;
    }

    const isBatchEnd = batchProcessed >= batchSize || index === list.length - 1;
    if (isBatchEnd) {
      const resolvedBatch = batchResolved.slice();
      const candidateCount = batchProcessed;

      let session = null;
      if (sessionId) {
        session = imageResolveSessions.get(sessionId);
        if (session) {
          session.batches.set(batchIndex, resolvedBatch);
          session.batchCandidates.set(batchIndex, candidateCount);
        }
      }

      if (tabId && resolvedBatch.length > 0) {
        try {
          await chrome.tabs.sendMessage(tabId, {
            type: "IMAGE_RESOLVE_BATCH",
            sessionId,
            batchIndex,
            batchTotal,
            images: resolvedBatch.map((item) => item.url)
          });
        } catch (err) {
          // ignore
        }
      }

      if (!isCurrentEpoch(context.epoch) || !imageResolveSessions.has(sessionId)) break;
      await saveSessions();
      if (!isCurrentEpoch(context.epoch)) break;

      sendProgress({
        type: "IMAGE_BATCH_READY",
        sessionId,
        batchIndex,
        batchTotal,
        resolvedCount: resolvedBatch.length,
        candidateCount,
        pageTitle: session ? session.pageTitle : "",
        imageBaseName: session ? session.imageBaseName : "",
        timestamp: session ? session.timestamp : ""
      });

      if (session && context.autoDownload && resolvedBatch.length) {
        // Serialized auto downloads; range selection already happened in content.js.
        const readyBatchIndex = batchIndex;
        autoDownloadQueue = autoDownloadQueue.then(async () => {
          if (session.canceled || !isCurrentEpoch(context.epoch) || session.autoDownloadPaused ||
            session.downloadedBatches.has(readyBatchIndex) ||
            activeBatchDownloads.has(session.sessionId + ":" + readyBatchIndex)) return;
          const outcome = await runImageBatch(session, readyBatchIndex);
          if(session.canceled || !isCurrentEpoch(context.epoch))return;
          if (!outcome.ok) {
            session.autoDownloadPaused = true;
            sendProgress({
              type: "DOWNLOAD_ERROR",
              message: "Auto download paused. Use Resume or Save partial ZIP."
            });
          }
        }).catch((error) => sendProgress({
          type: "DOWNLOAD_ERROR", message: error.message || "Auto download interrupted"
        }));
      }
      batchIndex += 1;
      batchProcessed = 0;
      batchResolved = [];
    }
  }

  if (isCurrentEpoch(context.epoch)) sendProgress({
    type: "IMAGE_RESOLVE_PROGRESS",
    current: list.length,
    total: list.length,
    done: true,
    batchIndex: batchTotal,
    batchTotal,
    batchCurrent: 0,
    batchSize
  });

  return { images: Array.from(resolved), skipped };
}

async function downloadMedia(payload) {
  const epoch=payload.epoch;
  if(!isCurrentEpoch(epoch))return;
  if (downloadInProgress) {
    sendProgress({ type: "DOWNLOAD_ERROR", message: "Download already running" });
    return;
  }

  downloadInProgress = true;
  const owner={};mediaOwner=owner;

  try {
    const timestamp = payload.timestamp || formatTimestamp(new Date());
    const folder = `fb_media_${timestamp}`;

    const images = Array.isArray(payload.images) ? payload.images : [];
    const videos = Array.isArray(payload.videos) ? payload.videos : [];
    const pageTitle = sanitizeBaseName(payload.pageTitle || "");
    const imageBaseName = pageTitle || "image";
    const imageBatches = chunkArray(images, IMAGE_BATCH_SIZE);
    const totalImageBatches = imageBatches.length;
    const zipNames = [];
    let totalSaved = 0;
    let totalBytes = 0;

    let skippedVideos = 0;
    let invalidVideos = 0;
    const resolvedVideos = [];
    if (videos.length > 0) {
      let videoIndex = 1;
      let current = 0;

      for (const link of videos) {
        if(!isCurrentEpoch(epoch))return;
        current += 1;
        sendProgress({ type: "DOWNLOAD_PROGRESS", stage: "resolve", current, total: videos.length });
        const directVideos = await resolveVideoInTab(link);
        const chosen = pickBestVideo(directVideos);
        if (!chosen) {
          skippedVideos += 1;
          continue;
        }
        resolvedVideos.push({ url: chosen, index: videoIndex });
        videoIndex += 1;
      }
    }

    if (images.length > 0) {
      await sessionsReady;
      if(!isCurrentEpoch(epoch))return;
      const sessionId = "bulk_" + Date.now() + "_" + Math.floor(Math.random() * 1000000);
      const session = {
        sessionId, pageTitle, imageBaseName, timestamp, batchTotal: totalImageBatches,
        batches: new Map(imageBatches.map((batch, idx) => [idx + 1, batch])),
        batchCandidates: new Map(),
        downloadedBatches: new Set()
      };
      imageResolveSessions.set(sessionId, session);
      await saveSessions();
      for (let index = 1; index <= totalImageBatches; index += 1) {
        if(!isCurrentEpoch(epoch))return;
        sendProgress({
          type: "IMAGE_BATCH_READY", sessionId, batchIndex: index,
          batchTotal: totalImageBatches,
          resolvedCount: session.batches.get(index).length, pageTitle
        });
        const outcome = await runImageBatch(session, index);
        if (!outcome.ok) return; // Cached successes remain available.
        zipNames.push(outcome.zipName);
        totalSaved += outcome.saved;
      }
    }

    if (resolvedVideos.length > 0) {
      const entries = [];
      let processed = 0;
      for (const item of resolvedVideos) {
        if(!isCurrentEpoch(epoch))return;
        const ext = getExtension(item.url, VIDEO_FALLBACK_EXTENSION);
        const entryName = `videos/video_${String(item.index).padStart(4, "0")}${ext}`;
        processed += 1;
        try {
          const blob = await fetchAsBlob(item.url);
          totalBytes += blob.size;
          entries.push({ name: entryName, blob });
        } catch (err) {
          invalidVideos += 1;
        }
        if(!isCurrentEpoch(epoch))return;
        sendProgress({
          type: "DOWNLOAD_PROGRESS",
          stage: "download",
          current: processed,
          total: resolvedVideos.length,
          batchIndex: 1,
          batchTotal: 1,
          batchType: "videos"
        });
        await sleep(DOWNLOAD_DELAY_MS);
      }

      const zipName = `${folder}_videos.zip`;
      const result = await createAndDownloadZip(entries, zipName, {
        batchIndex: 1,
        batchTotal: 1,
        batchType: "videos"
      },()=>!isCurrentEpoch(epoch));
      if (result === null) {
        return;
      }
      zipNames.push(zipName);
      totalSaved += result.saved;
    }

    if(!isCurrentEpoch(epoch))return;
    if (zipNames.length === 0) {
      sendProgress({
        type: "DOWNLOAD_DONE",
        skippedVideos,
        invalidVideos,
        zipName: `${folder}.zip`,
        saved: 0
      });
      return;
    }

    sendProgress({
      type: "DOWNLOAD_DONE",
      skippedVideos,
      invalidVideos,
      zipName: zipNames[zipNames.length - 1],
      zipNames,
      saved: totalSaved,
      totalBytes
    });
  } catch (err) {
    if(isCurrentEpoch(epoch))sendProgress({ type: "DOWNLOAD_ERROR", message: "Download failed" });
  } finally {
    if(mediaOwner===owner){downloadInProgress=false;mediaOwner=null;}
  }
}


async function handleResolveImagesMessage(message, sender, sendResponse) {
  await sessionsReady;
  if(!isCurrentEpoch(message.epoch)){sendResponse({ok:false,message:"Collection reset."});return;}
  if (imageResolveInProgress) {
    sendResponse({ ok: false, message: "Image resolve already running" });
    return;
  }

  const sessionId = String(message.sessionId || `${Date.now()}_${Math.floor(Math.random() * 1000000)}`);
  const pageTitle = sanitizeBaseName(message.pageTitle || "");
  const imageBaseName = pageTitle || "image";
  const timestamp = formatTimestamp(new Date());
  const urls = Array.isArray(message.urls) ? message.urls : [];
  const batchTotal = IMAGE_BATCH_SIZE > 0 ? Math.ceil(urls.length / IMAGE_BATCH_SIZE) : 0;

  imageResolveSessions.set(sessionId, {
    sessionId,
    pageTitle,
    imageBaseName,
    timestamp,
    batchTotal,
    batches: new Map(),
    batchCandidates: new Map(),
    downloadedBatches: new Set()
  });

  imageResolveInProgress = true;
  resolveOwner=sessionId;
  imageResolveCancel = false;
  resolveImagesSequential(urls, {
    sessionId,
    tabId: sender && sender.tab ? sender.tab.id : null,
    epoch:message.epoch, autoDownload: Boolean(message.autoDownloadImages)
  })
    .then((result) => {
      const canceled = imageResolveCancel || !isCurrentEpoch(message.epoch);
      if(resolveOwner===sessionId){imageResolveInProgress=false;resolveOwner=null;imageResolveCancel=false;}
      sendResponse({ ok: true, images: result.images || [], skipped: result.skipped || 0, canceled });
    })
    .catch(() => {
      if(resolveOwner===sessionId){imageResolveInProgress=false;resolveOwner=null;imageResolveCancel=false;}
      sendResponse({ ok: false, images: [], skipped: 0 });
    });
}

async function handleDownloadImageBatchMessage(message, sendResponse) {
  await sessionsReady;
  const sessionId = String(message.sessionId || "");
  const batchIndex = Number(message.batchIndex) || 0;
  const session = imageResolveSessions.get(sessionId);
  if (!session || !session.batches.has(batchIndex)) {
    sendResponse({ ok: false, message: "Batch not ready" });
    return;
  }
  if (session.downloadedBatches.has(batchIndex)) {
    sendResponse({ ok: false, message: "Already downloaded" });
    return;
  }
  if (activeBatchDownloads.has(sessionId + ":" + batchIndex)) {
    sendResponse({ ok: false, message: "Batch already running" });
    return;
  }
  // Return promptly to the popup; the worker checkpoints in the background.
  runImageBatch(session, batchIndex);
  sendResponse({ ok: true });
}

function instagramSenderProfile(sender) {
  try {
    const u = new URL(sender.tab.url);
    return u.protocol === "https:" && ["instagram.com","www.instagram.com","m.instagram.com"].includes(u.hostname) && /^\/[A-Za-z0-9._]{1,30}\/?$/.test(u.pathname) ? u.pathname.split("/").filter(Boolean)[0].toLowerCase() : "";
  } catch (_) { return ""; }
}
const IG_ALARM="instagram-pending-downloads";
async function queueInstagramBatches(session) {
  if (session.directQueued || session.canceled || resetting) return;
  session.directQueued=true;
  try {
    if (!await chrome.alarms.get(IG_ALARM)) await chrome.alarms.create(IG_ALARM,{periodInMinutes:1});
    if(session.canceled || resetting){session.directQueued=false;return;}
    session.autoPending=true;
    await saveSessions();
  } catch(err) { session.directQueued=false; throw err; }
  autoDownloadQueue=autoDownloadQueue.then(async()=>{
    for (const [index,items] of session.batches) {
      if(session.canceled || resetting)return;
      if (!items.length || session.downloadedBatches.has(index)) continue;
      if (activeBatchDownloads.has(session.sessionId+":"+index)) return;
      const result=await runImageBatch(session,index);
      if(session.canceled || resetting)return;
      if (!result.ok) {
        session.autoPending=false;
        await saveSessions();
        sendProgress({type:"DOWNLOAD_ERROR",message:"Instagram download paused. Resume the batch or save a partial ZIP."});
        return;
      }
    }
    session.autoPending=false;
    await saveSessions();
  }).catch(err=>sendProgress({type:"DOWNLOAD_ERROR",message:err.message})).finally(()=>{session.directQueued=false;});
}
async function restoreInstagramQueue() {
  await sessionsReady;
  const pending=[...imageResolveSessions.values()].filter(s=>s.autoPending);
  if (!pending.length) { await chrome.alarms.clear(IG_ALARM); return; }
  for (const session of pending) await queueInstagramBatches(session);
}
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===IG_ALARM)restoreInstagramQueue().catch(()=>{});});
chrome.runtime.onStartup.addListener(()=>{restoreInstagramQueue().catch(()=>{});});
chrome.runtime.onInstalled.addListener(()=>{restoreInstagramQueue().catch(()=>{});});

const IG_LEASE_PREFIX="igTabLease:";
async function releaseInstagramTab(tabId,sessionId) {
  const key=IG_LEASE_PREFIX+tabId, record=(await chrome.storage.session.get(key))[key];
  if (!record || (sessionId && record.sessionId!==sessionId)) return;
  await chrome.storage.session.remove(key);
  if(record.autoDiscardable)await chrome.tabs.update(tabId,{autoDiscardable:true}).catch(()=>{});
}
async function beginInstagramTab(message,sender) {
  await sessionsReady;
  if(!isCurrentEpoch(message.epoch) || !sender.tab?.id || !supportedTab(sender.tab.url)) throw new Error("Invalid or reset source tab");
  const tabId=sender.tab.id,key=IG_LEASE_PREFIX+tabId;
  const prior=(await chrome.storage.session.get(key))[key],tab=await chrome.tabs.get(tabId);
  if(!isCurrentEpoch(message.epoch))throw new Error("Collection reset.");
  await chrome.storage.session.set({[key]:{sessionId:message.sessionId,autoDiscardable:prior?prior.autoDiscardable:tab.autoDiscardable!==false}});
  try { await chrome.tabs.update(tabId,{autoDiscardable:false}); if(!isCurrentEpoch(message.epoch)){await releaseInstagramTab(tabId,message.sessionId);throw new Error("Collection reset.");} }
  catch(err){await releaseInstagramTab(tabId,message.sessionId);throw err;}
  return {ok:true};
}
chrome.tabs.onUpdated.addListener((tabId,changeInfo)=>{if(changeInfo.status==="loading")releaseInstagramTab(tabId).catch(()=>{});});
chrome.tabs.onRemoved.addListener(tabId=>{chrome.storage.session.remove(IG_LEASE_PREFIX+tabId).catch(()=>{});});
async function prepareInstagramImages(message, sender) {
  await sessionsReady;
  if(!isCurrentEpoch(message.epoch))throw new Error("Collection reset.");
  const profile = instagramSenderProfile(sender);
  if (!profile || message.pageTitle !== profile || !/^ig_[a-z0-9_]+$/i.test(message.sessionId || "")) throw new Error("Invalid Instagram profile collection.");
  if (imageResolveSessions.has(message.sessionId)) {
    const existing = imageResolveSessions.get(message.sessionId);
    if (existing.platform !== "instagram" || existing.pageTitle !== profile) throw new Error("Invalid Instagram session.");
    if (message.autoDownload) await queueInstagramBatches(existing);
    return { ok: true };
  }
  const seen = new Set();
  const items = (Array.isArray(message.images) ? message.images : []).filter(item => {
    try {
      const u = new URL(item.url);
      if (!Number.isSafeInteger(item.index) || item.index < 1 || seen.has(item.index) || u.protocol !== "https:" || u.username || u.password || !(u.hostname.endsWith(".cdninstagram.com") || u.hostname.endsWith(".fbcdn.net")) || !/\.(jpe?g|png|webp|avif|gif)$/i.test(u.pathname)) return false;
      seen.add(item.index); return true;
    } catch (_) { return false; }
  });
  if (!items.length) throw new Error("No valid Instagram image URLs.");
  const chunks = chunkArray(items, IMAGE_BATCH_SIZE);
  const session = { sessionId: message.sessionId, platform: "instagram", pageTitle: profile, imageBaseName: sanitizeBaseName(profile) || "image", timestamp: formatTimestamp(new Date()), batchTotal: chunks.length, batches: new Map(chunks.map((batch,i) => [i+1,batch])), batchCandidates: new Map(), downloadedBatches: new Set() };
  imageResolveSessions.set(session.sessionId, session);
  try { await saveSessions(); } catch (err) { imageResolveSessions.delete(session.sessionId); throw err; }
  if(!isCurrentEpoch(message.epoch))throw new Error("Collection reset.");
  for (const [batchIndex, batch] of session.batches) sendProgress({ type: "IMAGE_BATCH_READY", sessionId: session.sessionId, batchIndex, batchTotal: session.batchTotal, resolvedCount: batch.length, pageTitle: profile });
  if (message.autoDownload) await queueInstagramBatches(session);
  return { ok: true };
}
function supportedTab(raw) {
  try {const h=new URL(raw).hostname;return h==="facebook.com" || h.endsWith(".facebook.com") || h==="fb.watch" || h==="instagram.com" || h.endsWith(".instagram.com");}catch(_){return false;}
}
async function resetAllScrapes() {
  await sessionsReady;
  if(resetting)throw new Error("Reset already in progress.");
  resetting=true;
  resetEpoch="reset_"+Date.now()+"_"+Math.random().toString(36).slice(2);
  imageResolveCancel=true;
  imageResolveInProgress=false;resolveOwner=null;downloadInProgress=false;mediaOwner=null;
  autoDownloadQueue=Promise.resolve();
  for(const session of imageResolveSessions.values()){session.canceled=true;session.autoPending=false;}
  imageResolveSessions.clear();
  try {
    await saveSessions();
    await chrome.alarms.clear(IG_ALARM);
    const tabs=await chrome.tabs.query({});
    await Promise.allSettled(tabs.filter(t=>supportedTab(t.url)).map(t=>chrome.tabs.sendMessage(t.id,{type:"RESET"})));
    await Promise.allSettled([...activeZipDownloads].map(id=>chrome.downloads.cancel(id)));
    const leases=await chrome.storage.session.get(null);
    await Promise.allSettled(Object.keys(leases).filter(k=>k.startsWith(IG_LEASE_PREFIX)).map(k=>releaseInstagramTab(Number(k.slice(IG_LEASE_PREFIX.length)))));
    await clearAllSavedImages();
    return {ok:true,epoch:resetEpoch};
  }finally{resetting=false;}
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;
  const respond = promise => { Promise.resolve(promise).then(sendResponse).catch(err => sendResponse({ ok: false, message: err.message })); return true; };
  if(message.type==="RESET_ALL_SCRAPES")return respond(resetAllScrapes());
  if(message.type==="GET_SCRAPE_EPOCH")return respond(sessionsReady.then(()=>({ok:!resetting,epoch:resetEpoch})));
  if (message.type === "IG_TAB_BEGIN") return respond(beginInstagramTab(message,sender));
  if (message.type === "IG_TAB_END") return respond(releaseInstagramTab(sender.tab?.id,message.sessionId).then(()=>({ok:true})));
  if (message.type === "PREPARE_INSTAGRAM_IMAGES") return respond(prepareInstagramImages(message, sender));
  if (message.type === "START_INSTAGRAM_BATCHES") return respond((async () => {
    await sessionsReady;
    if(!isCurrentEpoch(message.epoch))throw new Error("Collection reset.");
    const session = imageResolveSessions.get(message.sessionId);
    if (!session || session.platform !== "instagram" || session.pageTitle !== instagramSenderProfile(sender)) throw new Error("Instagram batch not found.");
    if (session.downloadedBatches.size === session.batchTotal) return { ok: true, message: "All selected image batches already downloaded." };
    await queueInstagramBatches(session);
    return { ok: true, message: "Instagram image download queued." };
  })());
  if (message.type === "RESOLVE_IMAGES") {
    handleResolveImagesMessage(message, sender, sendResponse).catch(err => sendResponse({ ok: false, message: err.message, images: [] })); return true;
  }
  if (message.type === "CANCEL_RESOLVE_IMAGES") { imageResolveCancel = true; sendResponse({ ok: true }); return; }
  if (message.type === "GET_BATCH_STATUS") return respond(listBatchStatuses().then(batches => ({ ok: !resetting, batches: resetting?[]:batches, epoch:resetEpoch })));
  if (message.type === "SAVE_PARTIAL_BATCH") return respond(savePartialBatch(String(message.sessionId || ""), Number(message.batchIndex) || 0));
  if (message.type === "DOWNLOAD_IMAGE_BATCH") {
    handleDownloadImageBatchMessage(message, sendResponse).catch(err => sendResponse({ ok: false, message: err.message })); return true;
  }
  if(message.type==="START_FACEBOOK_BATCHES")return respond((async()=>{
    await sessionsReady;
    if(!isCurrentEpoch(message.epoch))throw new Error("Collection reset.");
    const session=imageResolveSessions.get(message.sessionId);
    if(!session)throw new Error("No image batches available.");
    await queueInstagramBatches(session);return {ok:true};
  })());
  if (message.type === "DOWNLOAD_MEDIA") {
    if(!isCurrentEpoch(message.payload?.epoch)){sendResponse({ok:false,message:"Collection reset."});return;}
    if (downloadInProgress) { sendResponse({ ok: false, message: "Download already running" }); return; }
    downloadMedia(message.payload || {}); sendResponse({ ok: true });
  }
});
