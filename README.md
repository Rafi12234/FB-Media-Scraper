# FB & Instagram Media Scraper

Chrome extension for Facebook media and Instagram public-profile grid images. It auto-scrolls, collects links, and downloads selected images in resumable ZIP batches. No native host or device registration is required.

## Version 1.3: both platforms and full reset

Both Facebook and Instagram count eligible visible photo tiles in discovery order, retain only the selected range, and stop scrolling at the upper bound. Earlier tiles must still be traversed because the websites lazy-load their grids. Facebook resolves only the retained photo links; the manual download button uses the saved batches without selecting the range twice. Keep the source tab open and Chrome running. Reset stops collections across both sites, cancels pending image jobs and active extension ZIP downloads, removes saved session metadata and deletes unsaved recovery checkpoints. Already completed ZIP files in Downloads are not deleted. Reset keeps your chosen settings; use Save partial ZIP before Reset if you want to preserve unfinished images. Start creates fresh in-memory results, but previously saved recoverable batches remain until Reset.

## Version 1.4: tab-independent downloads

Facebook photo resolution now stores selected links, per-photo progress and pending state in extension storage before processing. Both platforms use the same persistent image download queue, including manually started batches. The popup can be closed, and switching tabs or minimizing Chrome does not intentionally stop jobs. The popup queries global job status on any tab. A scoped keep-alive runs only during a worker task, and an alarm restores unfinished jobs after worker/browser restart. Image bytes remain checkpointed in IndexedDB until the ZIP is confirmed. Network/CDN or ZIP errors still pause a failed batch for manual recovery. Keep Chrome open and the PC awake for continuous processing; background grid scrolling itself may still be throttled. Chrome 120+ required. Videos retain their existing non-resumable download behavior.

## Features
- Auto-scroll scraping for images and videos
- Export scraped results as JSON or TXT
- 1-based, inclusive image ranges (e.g. 246–700)
- Optional automatic download of resolved image batches
- Persistent image checkpoints in IndexedDB: resume interrupted batches or save a partial ZIP
- ZIP downloads with no per-image save prompts
- Timestamped folder layout inside the ZIP

## Supported Sites
The extension runs on Facebook and Instagram:
- https://facebook.com/*
- https://*.facebook.com/*
- https://fb.watch/*

- https://instagram.com/*
- https://*.instagram.com/*

Instagram and Facebook CDN permissions are used to download selected images.

## Install (Chrome)
1. Open Chrome and go to `chrome://extensions`.
2. Enable Developer mode (top right).
3. Click "Load unpacked" and select this folder.
4. Pin the extension for quick access.

## How It Works
1. The content script scans the page as it auto-scrolls and collects image and video links.
2. The background service worker resolves Facebook video pages into direct video URLs.
3. All media is fetched and packaged into a ZIP file.
4. The ZIP is downloaded once, so you only see a single save prompt (or none).

## Usage
1. Open a Facebook page with media (posts, reels, watch pages, etc.).
2. Click the extension icon.
3. Click "Start" to begin scraping (auto-scrolls the page).
4. Click "Stop" when you are done.
5. Click "Download Media" to build and download the ZIP.

## Instagram public profiles

### Version 1.2: range and background behavior

- Set From 50 and To 130 to count past 49 earlier tiles without extracting their URLs, collect up to 81 images and stop at 130. Instagram's lazy-loaded grid must still be scrolled through earlier tiles. Numbering follows eligible tile discovery order, not the actual upload date.
- Leave Max scrolls and To blank (or Max scrolls at 0) to scroll until the bottom and configured idle rounds confirm no growth. Enable Auto-download image batches for automatic ZIP download at range/end/Stop. Each batch contains up to 300 images.
- Minimize Chrome or switch tabs; keep Chrome running, the source profile tab open and the PC awake. The source tab is marked non-discardable during collection, but Chrome can still throttle or freeze it. The extension restores the tab's prior discard setting on completion.
- Pending automatic downloads are stored and can restart after worker or Chrome restart using alarms. Actual fetch failures pause the queue; use Download / Resume or Save partial ZIP. Successfully fetched images are checkpointed before ZIP creation. Closing Chrome mid-collection before download preparation may lose in-memory collection. A crash after ZIP completion but before its checkpoint is saved may create a duplicate ZIP on resume.


1. Open a public Instagram profile (main post grid, not the home feed or a Reel).
2. Open the extension, keep Include images enabled, set the optional image range, and click Start.
3. The extension scrolls from the top and collects the largest advertised image URL only for selected eligible post tiles, deduplicated by post ID. Keep the profile tab open. Stop ends collection and prepares collected images.
4. With automatic downloads enabled, selected images are queued as resumable ZIP batches; otherwise click Download Media Files or an individual Download / Resume batch button. The range is applied during collection using options from Start.
5. ZIPs are named `instagram_media_YYYYMMDD_HHMMSS.zip` (part suffixes for multiple batches). Image filenames include the profile name and discovery index.

Instagram support is images-only. The grid normally exposes one cover per post, not every carousel slide, and can expose compressed previews instead of originals. Reel covers are skipped when identifiable and Exclude video thumbnails is enabled. Private, login-blocked or unavailable content is not a supported target; the extension does not bypass access restrictions or independently verify public/private status. Only collect content you are authorized to use and in accordance with platform terms. Instagram can change page structure or expire CDN URLs; reload and collect again if needed.

## Image ranges and interruption recovery

1. Set **Image From #** and optionally **Image To #** in the popup. The range is **1-based and inclusive**: 246–700 skips the first 245 image links and selects at most 455 images. Leave **To** blank to include everything from **From** onward.
2. Click **Start**. The extension counts Facebook photo tiles in discovery order, retains only links inside the range, and resolves only those links. With **Auto-download resolved batches** checked (the default), it downloads each ready batch. Uncheck it to download individual batches manually.
3. **Download Media Files** queues the existing range-selected image batches and optionally downloads collected videos; it does not apply the image range a second time.
4. Every successfully fetched image is persisted to the extension's IndexedDB **before** ZIP creation. If the connection, Chrome or the background worker stops, reopen the popup. Use **Download / Resume Batch** to fetch only missing images.
5. Use **Save partial ZIP (N images)** to create an archive from the successfully fetched images, without waiting for the rest. After repeated fetch failures the extension also tries to download a partial ZIP automatically; checkpoints remain available for retry.
6. Only after Chrome confirms a full ZIP download does the extension mark the batch complete and delete its saved Blobs. Checkpoints for unfinished batches remain available in the same Chrome profile.

Images retain their original selected link numbers in filenames. Facebook changes, removed images, duplicate links, and URL resolution failures can produce fewer files than the numerical range suggests. Ranges use link discovery order, not photo upload date or a Facebook gallery's numbering.

**Limits:** Chrome storage can be removed if you delete extension data, uninstall the extension, run in a temporary profile, or Chrome evicts data. Checkpoints need free disk space and are not an external backup. The current ZIP size limit is 500 MB. Video downloads do **not** yet have resumable checkpoints. Browser service-worker restarts can interrupt automatic processing; manually resume the saved batches.

## ZIP Layout
The downloaded file is named like:
```
fb_media_YYYYMMDD_HHMMSS.zip
```

Inside the ZIP:
```
images/
  page_name_246.jpg
  page_name_247.jpg
videos/
  video_0001.mp4
  video_0002.mp4
```

## Export JSON or TXT
Use the popup buttons to export the scraped list:
- JSON includes page URL, timestamp, and full lists
- TXT includes a readable list of image and video links

## Optional CLI Downloader (Python)
If you prefer downloading from exported JSON/TXT:

### Requirements
- Python 3.8+

### Usage
```
python download_media.py --input facebook_media.json --out fb_media_downloads
```
Optional cookies (for logged-in access):
```
python download_media.py --input facebook_media.json --cookies cookies.txt
```

## Settings
- Max scrolls: optional maximum; blank or 0 means no cap
- Idle limit: stop when no new content loads
- Delay: wait time between scrolls
- Image From / To: choose which image links to download (To blank = all remaining)
- Auto-download resolved batches: start ZIPs automatically as batches become ready
- Include images/videos
- Exclude thumbnails and small images

## Permissions
- `downloads`: save the ZIP file to your device
- `tabs` and `scripting`: open and analyze video pages
- `activeTab`: access the current Facebook tab
- `storage`: save options

## Limitations
- Facebook can change their HTML; some videos may fail to resolve.
- Large ZIPs can fail due to memory limits. If it fails, scrape fewer items.
- Chrome extensions cannot auto-extract ZIP files. You must extract it yourself.

## Troubleshooting
- If videos are skipped, try again after the page fully loads.
- Some videos require login or are restricted.
- Make sure the Facebook tab is active when you click "Start".
- If ZIP creation fails, reduce the number of media items.

## Development checks

Node.js 18+ can run the dependency-free regression tests:

```powershell
node --test tests/*.test.js
```

The tests cover inclusive range boundaries and a simulated interruption at image 230 followed by ZIP recovery. For full validation, test real Facebook and public Instagram profiles in Chrome. Reload the unpacked extension and refresh existing tabs after updates.

## Disclaimer
This tool is for personal use only. Make sure you comply with Facebook and Instagram terms of service, copyright, permissions and local laws.

## License
MIT
