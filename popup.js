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

const statusEl = document.getElementById("status");
const imageCountEl = document.getElementById("imageCount");
const videoCountEl = document.getElementById("videoCount");
const batchSectionEl = document.getElementById("batchSection");
const batchListEl = document.getElementById("batchList");
const batchButtons = new Map();

const fields = {
  maxScrolls: document.getElementById("maxScrolls"),
  idleLimit: document.getElementById("idleLimit"),
  delayMs: document.getElementById("delayMs"),
  imageFrom: document.getElementById("imageFrom"),
  imageTo: document.getElementById("imageTo"),
  autoDownloadImages: document.getElementById("autoDownloadImages"),
  includeImages: document.getElementById("includeImages"),
  includeVideos: document.getElementById("includeVideos"),
  excludeThumbs: document.getElementById("excludeThumbs"),
  excludeSmall: document.getElementById("excludeSmall")
};

function setStatus(text) {
  statusEl.textContent = text;
}

function updateCounts(images, videos) {
  imageCountEl.textContent = String(images || 0);
  videoCountEl.textContent = String(videos || 0);
}

function showBatchSection() {
  if (batchSectionEl.hasAttribute("hidden")) {
    batchSectionEl.removeAttribute("hidden");
  }
}

function clearBatchSection() {
  batchButtons.clear();
  batchListEl.textContent = "";
  batchSectionEl.setAttribute("hidden", "hidden");
}

function restoreBatchButtons() {
  chrome.runtime.sendMessage({ type: "GET_BATCH_STATUS" }, (response) => {
    if (chrome.runtime.lastError || !response || !Array.isArray(response.batches)) return;
    response.batches.forEach(addBatchButton);
  });
}

function updateBatchButton(message) {
  const entry = batchButtons.get(`${message.sessionId}:${message.batchIndex}`);
  if (!entry) return;
  if (Number.isFinite(message.savedCount)) entry.savedCount = message.savedCount;
  if (message.downloaded !== undefined) entry.downloaded = Boolean(message.downloaded);
  if (message.active !== undefined) entry.active = Boolean(message.active);
  entry.download.textContent = entry.downloaded
    ? "Downloaded " + entry.label
    : entry.active ? "Downloading " + entry.label + "..."
    : "Download / Resume " + entry.label;
  entry.download.disabled = entry.downloaded || entry.active;
  entry.recover.disabled = entry.savedCount === 0;
  entry.recover.textContent = `Save partial ZIP (${entry.savedCount} images)`;
  entry.details.textContent = `${entry.savedCount} / ${entry.total} images cached safely`;
}

function addBatchButton(message) {
  const sessionId = message.sessionId || "";
  const batchIndex = Number(message.batchIndex) || 0;
  const batchTotal = Number(message.batchTotal) || 0;
  const total = Number(message.resolvedCount) || 0;
  if (!sessionId || !batchIndex || total <= 0) return;
  const key = `${sessionId}:${batchIndex}`;
  if (batchButtons.has(key)) return updateBatchButton(message);

  const label = batchTotal ? `Batch ${batchIndex}/${batchTotal}` : `Batch ${batchIndex}`;
  const wrapper = document.createElement("div");
  wrapper.className = "batch-entry";
  const caption = document.createElement("div");
  caption.className = "batch-caption";
  caption.textContent = (message.pageTitle || "Media images") + " • " + label;
  const details = document.createElement("div");
  details.className = "batch-caption";
  const download = document.createElement("button");
  download.className = "batch-button";
  const recover = document.createElement("button");
  recover.className = "batch-button batch-recover";

  download.addEventListener("click", async () => {
    download.disabled = true;
    chrome.runtime.sendMessage({ type: "DOWNLOAD_IMAGE_BATCH", sessionId, batchIndex }, (response) => {
      if (chrome.runtime.lastError || !response || !response.ok) {
        download.disabled = false;
        setStatus(response && response.message ? response.message : "Unable to resume batch");
      } else {
        updateBatchButton({ sessionId, batchIndex, active: true });
      }
    });
  });
  recover.addEventListener("click", async () => {
    recover.disabled = true;
    setStatus("Packaging recovered images...");
    chrome.runtime.sendMessage({ type: "SAVE_PARTIAL_BATCH", sessionId, batchIndex }, (response) => {
      if (chrome.runtime.lastError || !response || !response.ok) {
        setStatus(response && response.message ? response.message : "Recovery ZIP failed");
      } else {
        setStatus(`Recovered ZIP saved with ${response.saved} images`);
      }
      updateBatchButton({ sessionId, batchIndex });
    });
  });
  wrapper.append(caption, details, download, recover);
  batchListEl.appendChild(wrapper);
  batchButtons.set(key, {
    download, recover, details, label, total, savedCount: 0, downloaded: false, active: false
  });
  showBatchSection();
  updateBatchButton(message);
}

function readOptions() {
  const range = ImageRange.bounds(fields.imageFrom.value, fields.imageTo.value);
  return {
    imageFrom: range.from,
    imageTo: range.to,
    autoDownloadImages: fields.autoDownloadImages.checked,
    maxScrolls: Math.max(0, Math.floor(Number(fields.maxScrolls.value) || 0)),
    idleLimit: Number(fields.idleLimit.value) || defaultOptions.idleLimit,
    delayMs: Number(fields.delayMs.value) || defaultOptions.delayMs,
    includeImages: fields.includeImages.checked,
    includeVideos: fields.includeVideos.checked,
    excludeThumbs: fields.excludeThumbs.checked,
    excludeSmall: fields.excludeSmall.checked
  };
}

function applyOptions(options) {
  fields.maxScrolls.value = options.maxScrolls || "";
  fields.idleLimit.value = options.idleLimit;
  fields.delayMs.value = options.delayMs;
  fields.imageFrom.value = options.imageFrom;
  fields.imageTo.value = options.imageTo || "";
  fields.autoDownloadImages.checked = options.autoDownloadImages;
  fields.includeImages.checked = options.includeImages;
  fields.includeVideos.checked = options.includeVideos;
  fields.excludeThumbs.checked = options.excludeThumbs;
  fields.excludeSmall.checked = options.excludeSmall;
}

function getActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs[0] || null);
    });
  });
}

function sendToActiveTab(message) {
  return getActiveTab().then((tab) => {
    if (!tab || !tab.id) {
      throw new Error("No active tab found");
    }
    return new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tab.id, message, (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve(response || {});
      });
    });
  });
}

function saveOptions(options) {
  chrome.storage.local.set({ options });
}

function loadOptions() {
  chrome.storage.local.get(["options"], (result) => {
    const options = Object.assign({}, defaultOptions, result.options || {});
    applyOptions(options);
  });
}

function downloadFile(fileName, content, mime) {
  const dataUrl = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
  chrome.downloads.download({ url: dataUrl, filename: fileName, saveAs: true });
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

document.getElementById("startBtn").addEventListener("click", async () => {
  let options;
  try {
    options = readOptions();
  } catch (err) {
    setStatus(err.message);
    return;
  }
  saveOptions(options);
  try {
    const response = await sendToActiveTab({ type: "START", options });
    if (response && response.ok === false) {
      setStatus(response.message || "Unable to complete request");
      return;
    }
    setStatus("Running");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("stopBtn").addEventListener("click", async () => {
  try {
    await sendToActiveTab({ type: "STOP" });
    setStatus("Stopped; collected images will be prepared.");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("resetBtn").addEventListener("click", async () => {
  try {
    await sendToActiveTab({ type: "RESET" });
    updateCounts(0, 0);
    clearBatchSection();
    setStatus("Idle");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("downloadJson").addEventListener("click", async () => {
  try {
    const data = await sendToActiveTab({ type: "GET_RESULTS" });
    if (data && data.ok === false) {
      setStatus(data.message || "Unable to complete request");
      return;
    }
    const timestamp = formatTimestamp(new Date());
    downloadFile(`${data.platform === "instagram" ? "instagram" : "facebook"}_media_${timestamp}.json`, JSON.stringify(data, null, 2), "application/json");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("downloadTxt").addEventListener("click", async () => {
  try {
    const data = await sendToActiveTab({ type: "GET_RESULTS" });
    if (data && data.ok === false) {
      setStatus(data.message || "Unable to complete request");
      return;
    }
    const lines = [];
    const images = Array.isArray(data.images) ? data.images : [];
    const videos = Array.isArray(data.videos) ? data.videos : [];
    lines.push(`Source URL : ${data.pageUrl || ""}`);
    lines.push(`Images     : ${images.length}`);
    lines.push(`Videos     : ${videos.length}`);
    lines.push("");
    lines.push("IMAGES");
    lines.push("----------------------------------------");
    images.forEach((item, index) => {
      lines.push(`${index + 1}. ${item}`);
    });
    lines.push("");
    lines.push("VIDEOS");
    lines.push("----------------------------------------");
    videos.forEach((item, index) => {
      lines.push(`${index + 1}. ${item}`);
    });
    const timestamp = formatTimestamp(new Date());
    downloadFile(`${data.platform === "instagram" ? "instagram" : "facebook"}_media_${timestamp}.txt`, lines.join("\n"), "text/plain");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("copyJson").addEventListener("click", async () => {
  try {
    const data = await sendToActiveTab({ type: "GET_RESULTS" });
    if (data && data.ok === false) {
      setStatus(data.message || "Unable to complete request");
      return;
    }
    await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    setStatus("Copied JSON to clipboard");
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

document.getElementById("downloadMedia").addEventListener("click", async () => {
  try {
    const data = await sendToActiveTab({ type: "GET_RESULTS" });
    if (data && data.ok === false) {
      setStatus(data.message || "Unable to complete request");
      return;
    }
    if (data.platform === "instagram") {
      const response = await sendToActiveTab({ type: "DOWNLOAD_INSTAGRAM_IMAGES" });
      setStatus(response.message || (response.ok ? "Preparing Instagram image batches..." : "Unable to download images"));
      restoreBatchButtons();
      return;
    }
    let options;
    try {
      options = readOptions();
    } catch (err) {
      setStatus(err.message);
      return;
    }
    saveOptions(options);
    const timestamp = formatTimestamp(new Date());
    const images = Array.isArray(data.images) ? data.images : [];
    const selectedImages = options.includeImages
      ? ImageRange.select(images, options.imageFrom, options.imageTo) : [];
    const videos = Array.isArray(data.videos) ? data.videos : [];
    const payload = {
      pageUrl: data.pageUrl || "",
      pageTitle: data.pageTitle || "",
      timestamp,
      options,
      images: selectedImages,
      videos: options.includeVideos ? videos : []
    };

    chrome.runtime.sendMessage({ type: "DOWNLOAD_MEDIA", payload }, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        setStatus("Failed to start downloads");
        return;
      }
      if (!response || !response.ok) {
        setStatus(response && response.message ? response.message : "Download already running");
        return;
      }
      setStatus("Downloading media...");
    });
  } catch (err) {
    setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "SCRAPE_PROGRESS") {
    updateCounts(message.images, message.videos);
    if (message.error) {
      setStatus(message.error);
    } else if (message.resolvingImages) {
      setStatus("Resolving images...");
    } else if (message.platform === "instagram" && message.running) {
      setStatus(`Scanning ${message.imageCandidates || 0}${message.rangeTo ? "/" + message.rangeTo : ""} • ${message.images || 0} selected`);
    } else if (message.platform === "instagram" && message.completion) {
      setStatus(message.completion);
    } else if (message.running && (message.imageCandidates || 0) > 0) {
      setStatus(`Collecting links ${message.imageCandidates}`);
    } else {
      setStatus(message.running ? "Running" : "Idle");
    }
  }

  if (message.type === "IMAGE_RESOLVE_PROGRESS") {
    const current = message.current || 0;
    const total = message.total || 0;
    const batchIndex = message.batchIndex || 0;
    const batchTotal = message.batchTotal || 0;
    const batchCurrent = message.batchCurrent || 0;
    const batchSize = message.batchSize || 0;
    if (total > 0 && batchTotal > 0) {
      setStatus(`Resolving images batch ${batchIndex}/${batchTotal} (${batchCurrent}/${batchSize})`);
    } else if (total > 0) {
      setStatus(`Resolving images ${current}/${total}`);
    } else {
      setStatus("Resolving images...");
    }
  }

  if (message.type === "IMAGE_BATCH_READY") {
    addBatchButton(message);
  }

  if (message.type === "IMAGE_CHECKPOINT") {
    updateBatchButton(message);
  }

  if (message.type === "DOWNLOAD_PROGRESS") {
    if (message.stage === "resolve") {
      setStatus(`Resolving videos ${message.current}/${message.total}`);
    } else if (message.stage === "download") {
      const batchIndex = message.batchIndex || 0;
      const batchTotal = message.batchTotal || 0;
      const batchLabel = batchTotal > 1 ? ` (batch ${batchIndex}/${batchTotal})` : "";
      const typeLabel = message.batchType === "videos" ? "videos" : "images";
      setStatus(`Downloading ${typeLabel} ${message.current}/${message.total}${batchLabel}`);
    } else if (message.stage === "zip") {
      const batchIndex = message.batchIndex || 0;
      const batchTotal = message.batchTotal || 0;
      const batchLabel = batchTotal > 1 ? ` (batch ${batchIndex}/${batchTotal})` : "";
      const typeLabel = message.batchType === "videos" ? "videos" : "images";
      if ((message.total || 0) > 0) {
        setStatus(`Creating ${typeLabel} zip file ${message.current}/${message.total}${batchLabel}`);
      } else {
        setStatus(`Creating ${typeLabel} zip...${batchLabel}`);
      }
    }
  }

  if (message.type === "DOWNLOAD_DONE") {
    const skipped = message.skippedVideos || 0;
    const invalid = message.invalidVideos || 0;
    const saved = message.saved || 0;
    const zipNames = Array.isArray(message.zipNames) ? message.zipNames : [];
    const zipLabel = zipNames.length > 0 ? `${zipNames.length} zip file(s)` : (message.zipName || "zip");
    const suffix = `Saved ${saved} files to ${zipLabel}`;
    if (skipped > 0 || invalid > 0) {
      setStatus(`Done (skipped ${skipped}, invalid ${invalid}). ${suffix}`);
    } else {
      setStatus(`Done. ${suffix}`);
    }

    if (message.batchType === "images" && message.sessionId && message.batchIndex) {
      updateBatchButton({
        sessionId: message.sessionId, batchIndex: message.batchIndex,
        savedCount: message.partial ? message.saved : 0,
        downloaded: !message.partial, active: false
      });
      if (message.partial) {
        setStatus(`Partial ZIP saved (${message.saved} images). Resume for missing items.`);
      }
    }
  }

  if (message.type === "DOWNLOAD_ERROR") {
    setStatus(message.message || "Download interrupted; recovery is available.");
    restoreBatchButtons();
  }
});

(function initialize() {

  loadOptions();
  restoreBatchButtons();

  sendToActiveTab({ type: "GET_STATUS" })
    .then((data) => {
      updateCounts(data.images, data.videos);
      if (data.error) {
        setStatus(data.error);
      } else if (data.resolvingImages) {
        setStatus("Resolving images...");
      } else if (data.platform === "instagram" && data.running) {
      setStatus(`Scanning ${data.imageCandidates || 0}${data.rangeTo ? "/" + data.rangeTo : ""} • ${data.images || 0} selected`);
    } else if (data.platform === "instagram" && data.completion) {
      setStatus(data.completion);
    } else if (data.running && (data.imageCandidates || 0) > 0) {
        setStatus(`Collecting links ${data.imageCandidates}`);
      } else {
        setStatus(data.running ? "Running" : "Idle");
      }
    })
    .catch(() => {
      setStatus("Open a Facebook page or Instagram public profile (refresh the tab after updating)");
    });
})();
