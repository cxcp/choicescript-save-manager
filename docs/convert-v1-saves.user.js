// ==UserScript==
// @name         ChoiceScript Save Manager: v1 to v2 Saves Converter
// @namespace    https://github.com/cxcp/choicescript-save-manager
// @version      1.0.0
// @description  One-shot helper to convert legacy LZ-String (fmt: 1) saves to native gzip/plain (fmt: 2) in IndexedDB or JSON backups. Disable/uninstall after use.
// @author       cxcp
// @license      MIT
//
// @match        *://*.choiceofgames.com/*
// @exclude      *://*.choiceofgames.com/category/*
// @exclude      *://*.choiceofgames.com/profile/*
// @exclude      *://*.choiceofgames.com/blog/*
// @exclude      *://*.choiceofgames.com/api/*
// @exclude      *://*.choiceofgames.com/about-us/*
// @exclude      *://*.choiceofgames.com/contact-us/*
// @exclude      *://*.choiceofgames.com/privacy-policy/*
// @exclude      *://*.choiceofgames.com/looking-for-writers/*
// @exclude      *://*.choiceofgames.com/make-your-own-games/*
//
// @grant        none
// @require      https://cdn.jsdelivr.net/npm/lz-string@1.5.0/libs/lz-string.min.js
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
  const HAS_GZIP =
    typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";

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

  const encodeV2 = async (stateObj) => {
    const json = JSON.stringify(stateObj);
    if (HAS_GZIP) {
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
    const encoded = await encodeV2(decoded);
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
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: "id" });
          s.createIndex("game", "game");
          s.createIndex("ts", "meta.ts");
        }
      };
      req.onsuccess = (e) => res(e.target.result);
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
      const req = db.transaction(STORE, "readwrite").objectStore(STORE).put(record);
      req.onsuccess = () => res();
      req.onerror = () => rej(req.error || new Error("Failed to write converted save."));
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
      `Done: ${converted} converted to v2 (${HAS_GZIP ? "gzip" : "plain"})` +
        (failed ? `, ${failed} failed (check console).` : ". Disable this script when finished.")
    );
  };

  const convertJsonFile = async (file, setStatus) => {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed)) throw new Error("JSON backup must be an array of saves.");

    const out = [];
    let converted = 0;
    let skipped = 0;
    let failed = 0;

    for (const r of parsed) {
      try {
        const { record, changed } = await convertRecord(r);
        out.push(record);
        if (changed) converted++;
        else skipped++;
      } catch (err) {
        // Keep the original entry so nothing is silently dropped from the output file.
        failed++;
        out.push(r);
        console.error("[CS Converter] Failed to convert JSON entry:", r?.id, err);
      }
    }

    if (!out.length) throw new Error("The backup file contains no saves.");
    if (failed && failed === parsed.length)
      throw new Error("No saves could be converted (check console). Original file untouched.");

    const base = file.name.replace(/\.json$/i, "");
    downloadJson(out, `${base}-v2.json`);
    setStatus(
      `Exported ${out.length} save(s) (${converted} converted, ${skipped} already v2` +
        (failed
          ? `, ${failed} could not be converted and were kept unchanged; keep your original file`
          : "") +
        ")."
    );
  };

  const injectUI = () => {
    if (document.getElementById("cs-conv-root")) return;

    const style = document.createElement("style");
    style.textContent = `
      #cs-conv-root{position:fixed;bottom:14px;left:14px;z-index:100002;font:13px/1.35 system-ui,sans-serif;background:#fff;color:#000;border:1px solid #444;border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;max-width:260px;box-shadow:0 4px 14px rgba(0,0,0,.35)}
      #cs-conv-root .cs-conv-head{display:flex;justify-content:space-between;align-items:center;font-weight:600;gap:8px}
      #cs-conv-root .cs-conv-btns{display:flex;gap:6px;flex-wrap:wrap}
      #cs-conv-root button{cursor:pointer;font-size:12px;padding:4px 8px}
      #cs-conv-root .cs-conv-close{background:transparent;border:none;color:#aaa;font-size:16px;padding:0 2px}
      #cs-conv-status{font-size:12px;opacity:.85;word-break:break-word}
    `;
    document.head.appendChild(style);

    const root = document.createElement("div");
    root.id = "cs-conv-root";
    root.innerHTML = `
      <div class="cs-conv-head">
        <span>CS Save v1 to v2 Converter</span>
        <button class="cs-conv-close" title="Hide">&times;</button>
      </div>
      <div class="cs-conv-btns">
        <button id="cs-conv-db">Upgrade saves</button>
        <button id="cs-conv-json">Convert backup JSON…</button>
      </div>
      <div id="cs-conv-status">Ready (${HAS_GZIP ? "gzip" : "plain"} target).</div>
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
      setStatus("Converting IndexedDB…");
      try {
        await convertAllInPlace(setStatus);
      } catch (err) {
        setStatus(`Error: ${err.message}`);
        console.error(err);
      }
    });

    root.querySelector("#cs-conv-json").addEventListener("click", () => {
      const inp = Object.assign(document.createElement("input"), {
        type: "file",
        accept: ".json",
      });
      inp.onchange = async (ev) => {
        const file = ev.target.files?.[0];
        if (!file) return;
        setStatus("Converting JSON…");
        try {
          await convertJsonFile(file, setStatus);
        } catch (err) {
          setStatus(`Error: ${err.message}`);
          console.error(err);
        }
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
