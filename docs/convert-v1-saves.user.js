// ==UserScript==
// @name         ChoiceScript Save Manager: v1 to v2 Saves Converter
// @namespace    https://github.com/cxcp/choicescript-save-manager
// @version      1.1.0
// @description  One-shot helper to convert legacy LZ-String (fmt: 1) saves to native gzip/plain (fmt: 2) in IndexedDB or JSON backups. Disable/uninstall after use.
// @author       cxcp
// @license      MIT
//
// @match        *://*.choiceofgames.com/*
// @exclude      *://forum.choiceofgames.com/*
// @exclude      *://*.choiceofgames.com/category/*
// @exclude      *://*.choiceofgames.com/profile/*
// @exclude      *://*.choiceofgames.com/blog/*
// @exclude      *://*.choiceofgames.com/api/*
// @exclude      *://*.choiceofgames.com/about-us/*
// @exclude      *://*.choiceofgames.com/contact-us/*
// @exclude      *://*.choiceofgames.com/privacy-policy/*
// @exclude      *://*.choiceofgames.com/looking-for-writers/*
// @exclude      *://*.choiceofgames.com/make-your-own-games/*
// @exclude      *://*.choiceofgames.com/our-games/*
//
// @grant        none
// @require      https://cdn.jsdelivr.net/npm/lz-string@1.5.0/libs/lz-string.min.js#sha256=95f4d1cbf099f57161b664bc048426ec3df92637801a4c79116e83315aa787e7
// @run-at       document-idle
// ==/UserScript==

/* Saves live in per-origin IndexedDB, so this script must match every site where the main
 * Save Manager ran. Defaults to *.choiceofgames.com. If you added extra `@match` lines to the
 * main script, add the same ones here, e.g.:
 *   // @match *://*.itch.zone/*
 *   // @match *://cogdemos.ink/play/*
 */

/* global LZString */

(function () {
  "use strict";

  const DB_NAME = "CS_SaveMgr";
  const STORE = "saves";
  const TARGET_FMT = 2;
  const STATE_PLAIN = "plain";
  const STATE_GZIP = "gzip";
  const STATE_LZ = "lz";
  const HAS_LZ = typeof LZString !== "undefined";
  const HAS_GZIP = typeof CompressionStream !== "undefined";

  const bytesToBase64 = (bytes) => {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  };

  const compressGzip = async (str) => {
    const stream = new Blob([str]).stream().pipeThrough(new CompressionStream("gzip"));
    const buffer = await new Response(stream).arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  };

  const isLegacyRecord = (r) => r?.meta?.fmt === 1 || r?.enc === STATE_LZ;

  const decodeLegacyOrPlain = (r) => {
    if (r?.enc === STATE_LZ) {
      if (!HAS_LZ) throw new Error("LZString failed to load.");
      const raw = LZString.decompressFromBase64(r.state);
      if (raw == null) throw new Error("LZString decompression returned null.");
      return JSON.parse(raw);
    }
    if (r?.enc === STATE_PLAIN || !r?.enc) {
      return typeof r.state === "string" ? JSON.parse(r.state) : r.state;
    }
    throw new Error(`Unsupported source encoding: ${r.enc}`);
  };

  const encodeV2 = async (stateObj, compress) => {
    const json = JSON.stringify(stateObj);
    if (compress && HAS_GZIP) {
      return { state: await compressGzip(json), enc: STATE_GZIP };
    }
    return { state: json, enc: STATE_PLAIN };
  };

  const convertRecord = async (record) => {
    if (!record || typeof record !== "object") {
      throw new Error("Invalid record.");
    }
    // Leave already-migrated fmt: 2 records untouched
    if (record?.meta?.fmt === TARGET_FMT && record?.enc !== STATE_LZ) {
      return { record, changed: false };
    }
    const decoded = decodeLegacyOrPlain(record);
    const encoded = await encodeV2(decoded, record.enc === STATE_LZ);
    const updated = {
      ...record,
      meta: {
        ...(record.meta || {}),
        fmt: TARGET_FMT,
      },
      state: encoded.state,
      enc: encoded.enc,
    };
    return { record: updated, changed: true };
  };

  const openDB = () =>
    new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: "id" });
          s.createIndex("game", "game");
          s.createIndex("ts", "meta.ts");
        }
      };
      req.onsuccess = (e) => {
        const db = e.target.result;
        // Don't block the Save Manager's "Delete All Data".
        db.onversionchange = () => db.close();
        res(db);
      };
      req.onerror = () => rej(req.error || new Error("Failed to open IndexedDB."));
    });

  const getAllSaves = async (db) =>
    new Promise((res, rej) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error || new Error("Failed to read saves."));
    });

  const putSave = (db, record) =>
    new Promise((res, rej) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.oncomplete = () => res();
      tx.onabort = () => rej(tx.error || new Error("Failed to write converted save."));
      tx.objectStore(STORE).put(record);
    });

  const downloadJson = (data, filename) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), {
      href: url,
      download: filename,
      style: "display:none",
    });
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 400);
  };

  const convertAllInPlace = async (setStatus) => {
    const db = await openDB();
    try {
      await upgrade(db, setStatus);
    } finally {
      db.close();
    }
  };

  const upgrade = async (db, setStatus) => {
    const all = await getAllSaves(db);
    const targets = all.filter((r) => isLegacyRecord(r) || r?.meta?.fmt !== TARGET_FMT);

    if (!targets.length) {
      setStatus(`No v1 saves found in IndexedDB (${all.length} total).`);
      return;
    }

    // Safety net: download an untouched copy of every record before changing anything.
    downloadJson(all, `cs-saves-backup-before-v2-${Date.now()}.json`);
    setStatus(`Backup downloaded (${all.length} record(s)). Converting…`);
    await new Promise((r) => setTimeout(r, 600));

    let converted = 0;
    let failed = 0;
    for (const r of targets) {
      try {
        const { record, changed } = await convertRecord(r);
        if (changed) {
          await putSave(db, record);
          converted++;
        }
      } catch (err) {
        failed++;
        console.error("[CS Converter] Failed to convert save:", r?.id, err);
      }
    }

    setStatus(
      `Done: ${converted} converted to v2` +
        (failed ? `, ${failed} failed (check console).` : ". Disable this script when finished.")
    );
  };

  const convertJsonFile = async (file, setStatus) => {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error("JSON backup must be an array of saves.");
    if (!parsed.length) throw new Error("The backup file contains no saves.");

    const out = [];
    let converted = 0;
    let failed = 0;
    for (const r of parsed) {
      try {
        const { record, changed } = await convertRecord(r);
        out.push(record);
        if (changed) converted++;
      } catch (err) {
        // Keep the original entry so nothing is silently dropped from the output file.
        failed++;
        out.push(r);
        console.error("[CS Converter] Failed to convert JSON entry:", r?.id, err);
      }
    }
    if (failed === parsed.length) {
      throw new Error("No saves could be converted (check console). Original file untouched.");
    }

    downloadJson(out, `${file.name.replace(/\.json$/i, "")}-v2.json`);
    setStatus(
      `Downloaded ${out.length} save(s), ${converted} converted.` +
        (failed ? ` ${failed} failed and were kept unchanged, so keep your original file.` : "")
    );
  };

  // One job at a time.
  const setBusy = (root, busy) =>
    root.querySelectorAll("button:not(.cs-conv-close)").forEach((b) => (b.disabled = busy));

  const injectUI = () => {
    if (document.getElementById("cs-conv-root")) return;

    const style = document.createElement("style");
    // Explicit values throughout, so the game's own button styles can't distort the panel.
    style.textContent = `
      #cs-conv-root{position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:100002;box-sizing:border-box;width:280px;max-width:calc(100vw - 24px);display:flex;flex-direction:column;gap:8px;padding:12px;font:13px/1.4 system-ui,sans-serif;text-align:left;background:#fff;color:#111;border:1px solid #8886;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.3)}
      #cs-conv-root .cs-conv-head{display:flex;justify-content:space-between;align-items:center;gap:8px;font-weight:700;font-size:14px}
      #cs-conv-root p{margin:0;padding:0;font:inherit;color:#555}
      #cs-conv-root button{box-sizing:border-box;width:100%;min-height:36px;margin:0;padding:6px 10px;cursor:pointer;font:600 13px/1.2 system-ui,sans-serif;background:#f3f4f6;color:#111;border:1px solid #c9ccd1;border-radius:6px}
      #cs-conv-root button:disabled{opacity:.5;cursor:wait}
      #cs-conv-root button:focus-visible{outline:2px solid #1f6feb;outline-offset:2px}
      #cs-conv-root #cs-conv-db{background:#1f6feb;border-color:#1f6feb;color:#fff}
      #cs-conv-root .cs-conv-close{width:28px;min-height:28px;padding:0;background:transparent;border:none;color:#555;font-size:18px}
      #cs-conv-status{font-size:12px;word-break:break-word}
      #cs-conv-status:empty{display:none}
    `;
    document.head.appendChild(style);

    const root = document.createElement("div");
    root.id = "cs-conv-root";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "Save converter");
    root.innerHTML = `
      <div class="cs-conv-head">
        <span>Save converter (v1 → v2)</span>
        <button type="button" class="cs-conv-close" title="Hide" aria-label="Hide">&times;</button>
      </div>
      <p>Upgrades old saves. Disable this script when you’re done.</p>
      <button type="button" id="cs-conv-db">Upgrade saves in this browser</button>
      <button type="button" id="cs-conv-json">Upgrade a backup file…</button>
      <p id="cs-conv-status" role="status"></p>
    `;
    document.documentElement.appendChild(root);

    const statusEl = root.querySelector("#cs-conv-status");
    const setStatus = (msg) => (statusEl.textContent = msg);

    root.querySelector(".cs-conv-close").addEventListener("click", () => root.remove());

    root.querySelector("#cs-conv-db").addEventListener("click", async () => {
      if (
        !confirm(
          [
            "Upgrade legacy v1 saves in this browser to v2?",
            "",
            "Already updated saves stay as-is.",
            "This cannot be undone automatically (v1 scripts will not read v2 saves).",
            "A JSON backup of all saves in this browser will be downloaded first.",
          ].join("\n")
        )
      )
        return;
      await run("Converting saves…", () => convertAllInPlace(setStatus));
    });

    const run = async (busyLabel, job) => {
      setStatus(busyLabel);
      setBusy(root, true);
      try {
        await job();
      } catch (err) {
        setStatus(`Error: ${err.message}`);
        console.error(err);
      } finally {
        setBusy(root, false);
      }
    };

    root.querySelector("#cs-conv-json").addEventListener("click", () => {
      const inp = Object.assign(document.createElement("input"), { type: "file", accept: ".json" });
      inp.onchange = () => {
        const file = inp.files?.[0];
        if (file) run("Converting file…", () => convertJsonFile(file, setStatus));
      };
      inp.click();
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", injectUI);
  } else {
    injectUI();
  }
})();