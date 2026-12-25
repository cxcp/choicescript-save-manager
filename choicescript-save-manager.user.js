// ==UserScript==
// @name         ChoiceScript Save Manager
// @namespace    https://github.com/cxcp/choicescript-save-manager
// @version      2.1.0
// @description  Adds a full save/load system to ChoiceScript games with multiple slots, quick saves, gzip compression, and import/export.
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
// @run-at       document-start
// ==/UserScript==

/* Optional matches (both disabled by default):
 * - itch.io embeds: add `@match *://*.itch.zone/*` (avoids matching non-ChoiceScript
 *   itch content).
 * - cogdemos.ink: add `@match *://cogdemos.ink/play/*` (disabled because it already
 *   ships a built-in save system that can conflict with this one).
 * If you add extra matches here, add the same lines to docs/convert-v1-saves.user.js.
 */

/*
 * ChoiceScript Save Manager (v2.1)
 * Designed for ChoiceScript by Dan Fabulich (https://github.com/dfabulich/choicescript).
 *
 * Save format v2 notes:
 * - Replaces external LZ-String with browser-native CompressionStream/DecompressionStream (gzip),
 *   falling back to uncompressed JSON ("plain") when unavailable or disabled.
 * - Uncompressed v1 (fmt: 1) saves still work. Compressed v1 saves (enc: "lz") are kept but can't
 *   be loaded or imported until converted with docs/convert-v1-saves.user.js
 *   (see docs/migrate-v1-to-v2.md).
 *
 * Copyright (c) 2026 cxcp
 * Licensed under the MIT License. See LICENSE file or https://opensource.org/licenses/MIT
 *
 * Inspired by the prior work of the ChoiceScript community:
 * ChoiceScriptSavePlugin by CJW (ChoiceScriptIDE):
 * https://github.com/ChoicescriptIDE/ChoiceScriptSavePlugin
 * https://forum.choiceofgames.com/t/choicescript-saving-plugin-update-sept-2019/983
 *
 * ChoiceScriptSavePluginInjector by AbrahamAriel:
 * https://gist.githubusercontent.com/AbrahamAriel/7a8d7cea1d8cbcd82700d67a09942a47/
 * https://www.reddit.com/r/choiceofgames/comments/ovo3eh/choicescriptsaveplugininjector_add_save_system_to/
 */

(function () {
  "use strict";

  /* === CONFIG & UTILS === */
  const DB_NAME = "CS_SaveMgr",
    STORE = "saves",
    SETTINGS_KEY = "CS_SaveMgr_Opts",
    PURGED_KEY = "CS_SaveMgr_SlotsPurged",
    QUICK_SLOTS = 5,
    METADATA_FORMAT_VERSION = 2;
  const STATE_PLAIN = "plain",
    STATE_GZIP = "gzip",
    POSITIONS = ["top-right", "top-left", "bottom-right", "bottom-left"],
    DATE_FORMATS = ["dd/mm/yyyy", "mm/dd/yyyy", "yyyy/mm/dd"];
  const defOpts = {
    compression: true,
    dateFormat: "dd/mm/yyyy",
    shortcuts: { saveAndQuick: false },
    buttons: {
      save: true,
      quickSave: true,
      loadLast: false,
      quickLoad: false,
      position: "top-right",
    },
  };
  const HAS_COMPRESSION =
    typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";

  const cloneJson = (v) => JSON.parse(JSON.stringify(v));
  const defaultSettings = () => cloneJson(defOpts);

  const hydrateSettings = () => {
    const out = defaultSettings();
    try {
      const p = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      out.compression = p.compression ?? out.compression;
      out.dateFormat = p.dateFormat ?? out.dateFormat;
      Object.assign(out.shortcuts, p.shortcuts);
      Object.assign(out.buttons, p.buttons);
    } catch {}
    if (!POSITIONS.includes(out.buttons.position)) out.buttons.position = defOpts.buttons.position;
    if (!DATE_FORMATS.includes(out.dateFormat)) out.dateFormat = defOpts.dateFormat;
    return out;
  };

  let settings = hydrateSettings();

  const QUOTA_ERROR_MSG =
    "Browser storage is full, so this save could not be stored. Export backups and delete old saves (including saves from other games) to free up space.";

  const isQuotaError = (err, seen = new Set()) => {
    if (!err || typeof err !== "object" || seen.has(err)) return false;
    seen.add(err);
    if (err.isQuota === true || err.name === "QuotaExceededError") return true;
    if (err.code === 22 || err.code === 1014) return true;
    return isQuotaError(err.target?.error, seen) || isQuotaError(err.cause, seen);
  };

  const makeQuotaError = (cause) => {
    const err = new Error(QUOTA_ERROR_MSG, cause ? { cause } : undefined);
    err.name = "QuotaExceededError";
    err.isQuota = true;
    return err;
  };

  const getWin = () =>
    typeof unsafeWindow !== "undefined" && unsafeWindow !== window ? unsafeWindow : window;

  // Records can come from hand-edited backups: force the types the UI relies on.
  const cleanRecord = (r) => {
    if (!r) return r;
    const m = r.meta || {};
    return {
      ...r,
      meta: {
        ...m,
        name: String(m.name ?? ""),
        scene: String(m.scene ?? ""),
        gameName: String(m.gameName ?? ""),
        ts: Number(m.ts) || 0,
        quick: m.quick == null ? null : Number(m.quick) || null,
      },
    };
  };

  const estimateRecordBytes = (r) => {
    if (typeof r?.state === "string") return r.state.length + 180;
    try {
      return JSON.stringify(r || "").length;
    } catch {
      return 0;
    }
  };

  const formatBytes = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  };

  const slugify = (str) =>
    (str || "game")
      .toString()
      .trim()
      .replace(/[^\p{L}\p{N}._-]+/gu, "_")
      .replace(/^_+|_+$/g, "") || "game";

  const isEditableTarget = (el) => {
    if (!el || typeof el !== "object") return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.isContentEditable) return true;
    return !!el.closest?.('[contenteditable]:not([contenteditable="false"])');
  };

  const now = () => Date.now();
  const uid = () =>
    crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + now().toString(36);

  let cachedCheckpoint = null;

  const gameId = () => {
    const w = getWin();
    if (w.storeName) return w.storeName;
    if (location.hostname.includes("itch.zone")) {
      const title = document.title.replace(/[^a-z0-9]/gi, "").toLowerCase();
      return title || "unknown_itch_game";
    }
    return location.pathname.replace(/\/$/, "").split("?")[0].split("#")[0];
  };

  // First non-empty stats.choice_title among the given states.
  const titleOf = (...states) => {
    for (const state of states) {
      const title = state?.stats?.choice_title;
      if (typeof title === "string" && title.trim()) return title.trim();
    }
    return "";
  };

  const gameName = (state = null) =>
    titleOf(state, getWin(), cachedCheckpoint) || (document.title || "").trim() || gameId();

  const prepareForExport = (records, name) =>
    records.map((r) =>
      r.meta.gameName || !name ? r : { ...r, meta: { ...r.meta, gameName: name } }
    );

  const exportFile = (records, kind, label, name) =>
    dl(
      JSON.stringify(prepareForExport(records, name)),
      `cs-${kind}-${slugify(label)}-${now()}.json`
    );

  const displayGameLabel = (g) => g.gameName || g.game || "(unnamed game)";

  // Record building blocks, shared by save, overwrite, clone, import and export.
  const newId = (game) => `${game}_${now()}_${uid()}`;
  const snapshotMeta = (state, name, quick) => ({
    name,
    scene: state.stats?.sceneName || "",
    gameName: gameName(state),
    ts: now(),
    quick,
    fmt: METADATA_FORMAT_VERSION,
  });

  const isDark = () => {
    try {
      // A transparent body shows the page behind it; with nothing set, that is white.
      for (const el of [document.body, document.documentElement]) {
        const [r, g, b, a = 1] = getComputedStyle(el)
          .backgroundColor.match(/[\d.]+/g)
          .map(Number);
        if (a) return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.45;
      }
    } catch {}
    return false;
  };

  const ESC_MAP = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  const esc = (s) => (s || "").toString().replace(/[&<>"']/g, (m) => ESC_MAP[m]);

  const bytesToBase64 = (bytes) => {
    let bin = "";
    const len = bytes.length;
    for (let i = 0; i < len; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  };

  const base64ToBytes = (b64) =>
    Uint8Array.from(atob((b64 || "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));

  const compressGzip = async (str) => {
    const stream = new Blob([str]).stream().pipeThrough(new CompressionStream("gzip"));
    const buffer = await new Response(stream).arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  };

  const decompressGzip = async (b64) => {
    const bytes = base64ToBytes(b64);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  };

  const MIGRATION_URL =
    "https://github.com/cxcp/choicescript-save-manager/blob/main/docs/migrate-v1-to-v2.md";
  const FMT1_ERROR_MSG = `Legacy v1 (LZ-String) saves can't be used in v2. Nothing was deleted. Convert them first: ${MIGRATION_URL}`;

  const enc = async (o) => {
    if (settings.compression && HAS_COMPRESSION) {
      try {
        const compressed = await compressGzip(JSON.stringify(o));
        return { state: compressed, enc: STATE_GZIP };
      } catch (err) {
        console.warn("Gzip compression failed; saving as plain JSON instead:", err);
      }
    }
    return { state: JSON.stringify(o), enc: STATE_PLAIN };
  };

  const isLegacyLz = (r) => r?.enc === "lz";
  // v2 saves (gzip needs browser support) and uncompressed v1 saves.
  const isImportable = (r) => {
    const type = r.enc || STATE_PLAIN;
    const fmt = r.meta.fmt;
    if (type === STATE_PLAIN) return fmt === 1 || fmt === METADATA_FORMAT_VERSION;
    return type === STATE_GZIP && fmt === METADATA_FORMAT_VERSION && HAS_COMPRESSION;
  };

  const dec = async (r) => {
    if (isLegacyLz(r)) throw new Error(FMT1_ERROR_MSG);
    if (r?.enc === STATE_GZIP && !HAS_COMPRESSION) {
      throw new Error("This browser does not support gzip decompression (CompressionStream).");
    }
    try {
      if (r?.enc === STATE_GZIP) {
        return JSON.parse(await decompressGzip(r.state));
      }
      return typeof r.state === "string" ? JSON.parse(r.state) : r.state;
    } catch (e) {
      throw new Error("Save data is corrupted or could not be decoded.", { cause: e });
    }
  };

  const recode = async (r, compress) => {
    const type = compress ? STATE_GZIP : STATE_PLAIN;
    if (r?.state == null) throw new Error("Not a save entry.");
    if (r.enc === type && typeof r.state === "string") return null;
    const json = JSON.stringify(await dec(r));
    return {
      enc: type,
      state: compress ? await compressGzip(json) : json,
      meta: { ...r.meta, fmt: METADATA_FORMAT_VERSION },
    };
  };

  // Phones in portrait, plus short touch screens (phones in landscape).
  const MOBILE_QUERY = "(max-width:600px), (pointer:coarse) and (max-height:500px)";
  // Overrides on top of BASE_CSS.
  const MOBILE_CSS = `@media ${MOBILE_QUERY}{
.cs-modal-overlay{padding:8px}
.cs-modal-box{width:100%;max-height:100%}
.cs-modal-box button{margin:0;min-height:40px}
.cs-modal-box input[type=text],.cs-modal-box input[type=search],.cs-modal-box select{font-size:16px}
.cs-bar{justify-content:center}
.cs-bar>button{flex:1 1 auto}
.cs-bar>.cs-icon-btn{flex:none}
.cs-bar>.cs-inline-inp{flex:1 1 100%;min-width:0}
.cs-list-header{flex-wrap:wrap}
.cs-select-group{flex:1 0 100%;justify-content:space-between;min-height:40px}
#cs-del-sel-btn{height:40px}
.cs-tools{order:-1;flex:1 0 100%}
.cs-search-wrap{flex:1 0 80px;width:0;max-width:none}
.cs-search{padding-right:32px}
.cs-search::placeholder{font-size:14px}
.cs-modal-box .cs-search-clear{min-height:0;width:28px;font-size:18px;padding:0}
#cs-sort-select{width:auto;margin:0}
.cs-count{font-size:13px}
.cs-row{contain-intrinsic-size:auto 54px}
.cs-info{flex-direction:column;align-items:stretch;gap:2px}
.cs-name-line,.cs-meta-span{flex:none}
.cs-meta-span{min-width:0}
.cs-title-span{display:block}
.cs-date-full,.cs-row-edit .cs-acts,.cs-row-del-inline{display:none}
.cs-date-short{display:inline;flex:none}
.cs-menu-del{display:block}
.cs-more{min-width:40px;font-size:18px}
.cs-icon-btn,.cs-inline-edit-wrap .cs-icon-btn{min-width:40px;font-size:16px}
.cs-settings-behavior,.cs-settings-selectors{grid-template-columns:1fr}
.cs-settings-select-row,.cs-settings-actions{flex-direction:column;align-items:stretch}
.cs-settings-select-row{gap:4px}
.cs-settings-select-row select{width:100%}
#cs-delete-all-data{margin-top:4px}
.cs-game-row{flex-wrap:wrap}
.cs-game-row .cs-acts{margin-left:auto}
.cs-comp-row span{flex-basis:100%}
.cs-comp-row button{flex:1}
}`;

  // Shared declarations come first so that the specific rules after them can override.
  const BASE_CSS = `.cs-header,.cs-row,.cs-list-header,.cs-games-header,.cs-game-row{display:flex;justify-content:space-between;align-items:center;gap:8px}
.cs-bar,.cs-tools,.cs-acts,.cs-info,.cs-row-left,.cs-settings-row{display:flex;align-items:center;gap:6px}
.cs-toast-host,.cs-controls,.cs-menu,.cs-games-panel,.cs-game-info,.cs-settings-panel{display:flex;flex-direction:column;gap:6px}
#cs-del-sel-btn,.cs-icon-btn,.cs-more{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box}
.cs-icon-btn,.cs-more{cursor:pointer}
.cs-settings-panel,.cs-list-container,.cs-games-list,.cs-notice{border:1px solid #8883;border-radius:6px}
.cs-list-container,.cs-games-list{max-height:52vh;overflow:auto;padding:4px 8px}
.cs-title-span,.cs-scene{min-width:0;overflow:hidden;text-overflow:ellipsis}
.cs-quick-badge,.cs-legacy-badge,.cs-current-badge{font-size:11px;font-weight:700;padding:1px 4px;border-radius:4px}
.cs-toast,.cs-empty,.cs-notice,.cs-inline-inp{font-size:13px}
.cs-toast-host{position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:100005;align-items:center;pointer-events:none}
.cs-toast{padding:6px 10px;border-radius:6px}
.cs-toast-dark,.cs-quick-dark{background:#1f6feb;color:#fff}
.cs-toast-light{background:#e8f1ff;color:#0a3a73}
.cs-controls{position:fixed;z-index:100001}
.cs-controls button:disabled{opacity:.45;cursor:not-allowed}
.cs-pos-top-right{top:14px;right:14px}
.cs-pos-top-left{top:14px;left:14px}
.cs-pos-bottom-right{bottom:14px;right:14px}
.cs-pos-bottom-left{bottom:14px;left:14px}
.cs-modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;justify-content:center;align-items:flex-start;padding-top:40px}
.cs-modal-box{width:760px;max-width:100%;max-height:86vh;overflow:auto;border-radius:8px;padding:12px;box-sizing:border-box}
.cs-modal-box [hidden]{display:none}
.cs-modal-box:focus{outline:none}
.cs-modal-dark{background:#171717;color:#eee}
.cs-modal-light{background:#fff;color:#111}
.cs-header{margin:0 0 8px}
.cs-header h3{margin:0}
.cs-close-btn{border:none;background:transparent;color:inherit;font-size:20px;cursor:pointer;padding:0 4px}
.cs-bar,.cs-tools{flex-wrap:wrap;margin-bottom:8px}
.cs-bar{align-items:stretch;min-height:28px}
.cs-bar>span{align-self:center}
.cs-inline-inp{min-width:180px;padding:2px 4px;box-sizing:border-box}
.cs-list-container{box-sizing:border-box;max-height:calc(52vh + 10px);overflow:hidden auto;padding-right:14px}
.cs-list-header{padding:4px 0 6px;border-bottom:1px solid #8883;margin-bottom:2px}
.cs-select-group{display:flex;align-items:center;gap:8px;min-height:28px;flex:none}
#cs-del-sel-btn{width:calc(13ch + 18px);height:28px;white-space:nowrap;padding:0 8px;border-width:1px;border-style:solid;border-radius:4px;font-variant-numeric:tabular-nums}
.cs-hidden-slot{visibility:hidden;pointer-events:none}
.cs-list-header .cs-tools{flex:1 1 0;min-width:0;flex-wrap:nowrap;justify-content:flex-end;margin-bottom:0}
.cs-search-wrap{position:relative;display:flex;align-items:center;flex:1 1 120px;width:0;min-width:80px;max-width:260px}
.cs-search{width:100%;min-width:0;padding:2px 22px 2px 4px;box-sizing:border-box}
.cs-search:placeholder-shown{padding-right:4px}
.cs-search::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.cs-search-clear{position:absolute;top:0;right:2px;bottom:0;margin:0;border:none;background:transparent;color:#111;opacity:.7;font-size:16px;line-height:0;padding:0 5px;cursor:pointer;align-items:center;justify-content:center}
.cs-search-clear:hover{opacity:1}
#cs-sort-select{flex:0 1 auto;min-width:0}
.cs-count{flex:none;white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
.cs-notice{margin:6px 0;padding:6px 8px;border-color:#b45309}
.cs-notice-danger{border-color:#dc2626;background:rgba(220,38,38,.12)}
.cs-notice a{color:inherit;text-decoration:underline}
.cs-empty{padding:10px 2px;opacity:.8}
.cs-row{content-visibility:auto;contain-intrinsic-size:auto 35px;border-bottom:1px solid #8883;padding:6px 0}
.cs-row:has(.cs-menu){content-visibility:visible}
.cs-row-left,.cs-info{flex:1;min-width:0}
.cs-info{margin-left:8px;gap:12px}
.cs-acts{flex:none;align-items:stretch}
.cs-name-line{display:flex;flex-wrap:nowrap;flex:1 1 0;gap:4px 6px;align-items:center;min-width:0}
.cs-title-span{display:inline-block;flex:1 1 6em;white-space:nowrap;vertical-align:bottom;cursor:text;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.cs-badges{display:flex;flex:none;gap:4px;margin-left:auto;white-space:nowrap}
.cs-badges:empty{display:none}
.cs-quick-light{background:#dbeafe;color:#1e3a8a}
.cs-legacy-badge{background:#b45309;color:#fff}
.cs-meta-span{display:flex;gap:12px;flex:1.3 1 0;min-width:calc(var(--cs-date-w) + 6em);font-size:12px;opacity:.8;white-space:nowrap}
.cs-scene{flex:1 1 0}
.cs-date-full{flex:none;width:var(--cs-date-w);text-align:right}
.cs-date-full,.cs-date-short{font-variant-numeric:tabular-nums}
.cs-date-short,.cs-menu-del{display:none}
.cs-row-edit .cs-meta-span{display:none}
.cs-row-edit .cs-name-line{flex:1}
.cs-inline-edit-wrap{display:inline-flex;align-items:stretch;gap:4px;flex:1;min-width:0}
.cs-inline-edit-wrap .cs-inline-inp{flex:1;min-width:0;padding:1px 4px}
.cs-icon-btn{min-width:28px;aspect-ratio:1;padding:0;font-size:15px;line-height:1;flex:none}
.cs-inline-edit-wrap .cs-icon-btn{min-width:22px;font-size:13px}
.cs-more{min-width:28px;font-size:16px;line-height:1}
.cs-btn-del{color:#ba0000}
.cs-btn-del:hover{background:#fef2f2}
.cs-btn-danger{background:#b91c1c;color:#fff;border:1px solid #991b1b;border-radius:4px;padding:4px 8px;cursor:pointer}
.cs-btn-danger:hover{background:#991b1b}
.cs-menu{position:fixed;z-index:10;gap:4px;min-width:140px;padding:4px;border:1px solid #8886;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.35)}
.cs-menu button{text-align:left;width:100%}
.cs-modal-dark .cs-menu{background:#262626}
.cs-modal-light .cs-menu{background:#fff}
.cs-settings-panel{margin:6px 0 8px;padding:8px;gap:0}
.cs-settings-section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;padding:6px 0;border-bottom:1px solid #8883}
.cs-settings-section:first-child{padding-top:0}
.cs-settings-row{cursor:pointer}
.cs-comp{padding:6px 0;border-bottom:1px solid #8883}
.cs-comp summary{cursor:pointer;padding:2px 0}
.cs-comp .cs-settings-row{padding-top:6px}
.cs-comp-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:6px}
.cs-comp-row span{flex:1 1 140px}
.cs-settings-select-row{justify-content:space-between;gap:8px}
.cs-settings-select-row select{min-width:130px}
.cs-settings-actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:space-between;padding-top:8px}
.cs-games-panel{gap:8px}
.cs-game-row{padding:6px 0;border-bottom:1px solid #8883}
.cs-game-row:last-child{border-bottom:none}
.cs-game-info{gap:2px;min-width:0;flex:1;align-items:stretch}
.cs-game-name{word-break:break-word}
.cs-game-meta{font-size:12px;opacity:.8}
.cs-current-badge{margin-left:6px;background:#16a34a;color:#fff}`;

  const formatDate = (ts, short = false) => {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    const dd = p(d.getDate()),
      mm = p(d.getMonth() + 1),
      yyyy = d.getFullYear(),
      yy = p(yyyy % 100),
      h24 = d.getHours(),
      min = p(d.getMinutes());
    const sameYear = short && yyyy === new Date().getFullYear();
    if (settings.dateFormat === "mm/dd/yyyy") {
      const time12 = `${h24 % 12 || 12}:${min} ${h24 >= 12 ? "PM" : "AM"}`;
      return `${mm}/${dd}${sameYear ? "" : `/${short ? yy : yyyy}`} ${time12}`;
    }
    const time24 = `${p(h24)}:${min}`;
    if (settings.dateFormat === "yyyy/mm/dd") {
      return `${sameYear ? `${mm}/${dd}` : `${yyyy}/${mm}/${dd}`} ${time24}`;
    }
    return `${dd}/${mm}${sameYear ? "" : `/${short ? yy : yyyy}`} ${time24}`;
  };

  const injectStyles = () => {
    if (document.getElementById("cs-save-styles")) return;
    const style = document.createElement("style");
    style.id = "cs-save-styles";
    style.textContent = `${BASE_CSS}\n${MOBILE_CSS}`;
    document.head.appendChild(style);
  };

  const toast = (m, ms = 2500) => {
    // Long messages (e.g. the migration notice) need more reading time.
    ms = Math.max(ms, Math.min(10000, 1200 + String(m).length * 50));
    let h =
      document.getElementById("cs-toast-host") ||
      Object.assign(document.createElement("div"), {
        id: "cs-toast-host",
        className: "cs-toast-host",
      });
    if (!h.parentNode) (document.body || document.documentElement).appendChild(h);

    while (h.children.length >= 5) {
      h.removeChild(h.firstChild);
    }

    const t = Object.assign(document.createElement("div"), {
      textContent: m,
      className: `cs-toast cs-toast-${isDark() ? "dark" : "light"}`,
    });
    h.appendChild(t);
    setTimeout(() => {
      if (t.parentNode) t.remove();
    }, ms);
  };

  const pickJson = (onFile) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".json" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        await onFile(file);
      } catch (err) {
        await handleSaveError(err);
      }
    };
    input.click();
  };

  // Compresses or decompresses a backup into a new download; the database isn't touched.
  const recodeFile = async (file, compress) => {
    const entries = JSON.parse(await file.text());
    if (!Array.isArray(entries) || !entries.length) throw new Error("No saves found in this file.");
    let changed = 0,
      failed = 0;
    const out = [];
    for (const r of entries) {
      try {
        const next = await recode(r, compress);
        if (next) changed++;
        out.push(next ? { ...r, ...next } : r);
      } catch (err) {
        failed++;
        out.push(r); // nothing is dropped from the output
        console.warn("Could not re-encode backup entry:", r?.id, err);
      }
    }
    if (failed === entries.length) throw new Error("No entry in this file could be processed.");
    const base = file.name.replace(/\.json$/i, "");
    dl(JSON.stringify(out), `${base}-${compress ? "compressed" : "plain"}.json`);
    toast(
      `${compress ? "Compressed" : "Decompressed"} ${changed} of ${out.length} save(s).` +
        (failed ? ` ${failed} kept unchanged (see console).` : ""),
      5000
    );
  };

  const dl = (txt, fn) => {
    const url = URL.createObjectURL(new Blob([txt]));
    const a = Object.assign(document.createElement("a"), {
      href: url,
      download: fn,
      style: "display:none",
    });

    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();

    setTimeout(() => URL.revokeObjectURL(url), 400);
  };

  /* === DATABASE WRAPPER === */
  class DB {
    open() {
      return (this.dbP =
        this.dbP ||
        new Promise((res, rej) => {
          const r = indexedDB.open(DB_NAME, 1);
          r.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(STORE)) {
              const s = db.createObjectStore(STORE, { keyPath: "id" });
              s.createIndex("game", "game");
              s.createIndex("ts", "meta.ts");
            }
          };
          r.onsuccess = (e) => {
            const db = e.target.result;
            db.onversionchange = db.onclose = () => {
              db.close();
              this.dbP = null;
            };
            res(db);
          };
          r.onerror = (e) => {
            this.dbP = null;
            rej(r.error || e?.target?.error || new Error("IndexedDB open failed."));
          };
          r.onblocked = () => {
            this.dbP = null;
            rej(new Error("IndexedDB open was blocked by another open tab."));
          };
        }));
    }
    // Resolves once the transaction commits; any failed request aborts and rejects it.
    run(mode, fn) {
      return this.open().then(
        (db) =>
          new Promise((res, rej) => {
            const tx = db.transaction(STORE, mode);
            let value;
            tx.oncomplete = () => res(value);
            tx.onabort = () => rej(tx.error || new Error("Transaction aborted."));
            fn(tx.objectStore(STORE), (v) => (value = v));
          })
      );
    }
    tx(mode, request) {
      return this.run(mode, (store, done) => {
        const req = request(store);
        req.onsuccess = () => done(req.result);
      });
    }
    put(o) {
      return this.tx("readwrite", (s) => s.put(o)).catch((err) => {
        throw isQuotaError(err) ? makeQuotaError(err) : err;
      });
    }
    get(id) {
      return this.tx("readonly", (s) => s.get(id)).then(cleanRecord);
    }
    // One transaction: a failure (such as a full quota) imports nothing.
    importMany(records, gid) {
      return this.run("readwrite", (store) => {
        // Chained, so a duplicate ID later in the same file sees the earlier write.
        const next = (i) => {
          const rec = records[i];
          if (!rec) return;
          const req = store.get(rec.id);
          req.onsuccess = () => {
            const old = cleanRecord(req.result);
            // Keep the ID only when re-importing an identical save; otherwise add a copy.
            const differs =
              old &&
              (old.game !== gid ||
                old.meta.ts !== rec.meta.ts ||
                old.meta.name !== rec.meta.name ||
                // A changed encoding (compressed, decompressed, converted) is still the same save.
                (old.state !== rec.state && (old.enc || STATE_PLAIN) === rec.enc));
            store.put(differs ? { ...rec, id: newId(gid) } : rec).onsuccess = () => next(i + 1);
          };
        };
        next(0);
      }).catch((err) => {
        throw isQuotaError(err) ? makeQuotaError(err) : err;
      });
    }
    // Writes only records whose state is unchanged, keeping renames made in the meantime.
    replaceStates(changes) {
      return this.run("readwrite", (store) => {
        for (const [old, next] of changes) {
          const req = store.get(old.id);
          req.onsuccess = () => {
            const current = req.result;
            if (current?.state !== old.state) return;
            const meta = { ...current.meta, fmt: next.meta.fmt };
            store.put({ ...current, ...next, meta });
          };
        }
      });
    }
    games() {
      return this.run("readonly", (store, done) => {
        const names = [];
        done(names);
        store.index("game").openKeyCursor(null, "nextunique").onsuccess = (e) => {
          const cursor = e.target.result;
          if (!cursor) return;
          names.push(cursor.key);
          cursor.continue();
        };
      });
    }
    delete(id) {
      return this.tx("readwrite", (s) => s.delete(id));
    }
    deleteMany(ids) {
      if (!ids.length) return Promise.resolve();
      return this.run("readwrite", (store) => ids.forEach((id) => store.delete(id)));
    }
    list(g) {
      return this.tx("readonly", (s) => s.index("game").getAll(g)).then((r) =>
        (r || []).map(cleanRecord).sort((a, b) => b.meta.ts - a.meta.ts)
      );
    }
    async listGames() {
      const entries = await this.run("readonly", (store, done) => {
        const map = new Map();
        done(map);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const r = cleanRecord(cursor.value);
          const key = r.game ?? "";
          const entry = map.get(key) || {
            game: key,
            gameName: "",
            count: 0,
            latestTs: 0,
            bytesEstimate: 0,
            namedTs: -1,
            newest: null, // newest decodable record, used to recover a missing name
          };
          map.set(key, entry);
          entry.count++;
          entry.bytesEstimate += estimateRecordBytes(cursor.value);
          const { ts } = r.meta;
          const name = r.meta.gameName.trim();
          entry.latestTs = Math.max(entry.latestTs, ts);
          if (name && ts >= entry.namedTs) Object.assign(entry, { gameName: name, namedTs: ts });
          if (!isLegacyLz(r) && ts >= (entry.newest?.meta.ts ?? -1)) entry.newest = r;
          cursor.continue();
        };
      });

      const out = [...entries.values()].sort((a, b) => b.latestTs - a.latestTs);
      for (const entry of out) {
        const active = entry.game === gameId();
        if (!entry.gameName && active) entry.gameName = titleOf(getWin(), cachedCheckpoint);
        if (!entry.gameName && entry.newest) {
          try {
            entry.gameName = titleOf(await dec(entry.newest));
          } catch {}
        }
        if (!entry.gameName && active) entry.gameName = gameName();
      }
      return out;
    }
    deleteGame(game) {
      return this.run("readwrite", (store) => {
        const req = store.index("game").getAllKeys(game);
        req.onsuccess = () => req.result.forEach((id) => store.delete(id));
      });
    }
    async deleteDatabase() {
      if (this.dbP) {
        try {
          (await this.dbP)?.close?.();
        } catch {}
        this.dbP = null;
      }
      return new Promise((res, rej) => {
        const req = indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => res();
        req.onerror = (e) =>
          rej(req.error || e?.target?.error || new Error("Failed to delete database."));
        // The request stays queued when blocked and finishes once the other tabs close.
        req.onblocked = () => toast("Close other tabs with this game to finish deleting.", 7000);
      });
    }
  }

  /* === CORE SAVE LOGIC === */
  const getCSApi = () => {
    const w = getWin();
    return typeof w.restoreObject === "function" && typeof w.initStore === "function"
      ? { r: w.restoreObject, i: w.initStore, w }
      : null;
  };

  // ChoiceScript's persistent store, or null when this page has none.
  const nativeStore = (api) => {
    try {
      const st = api?.i.call(api.w);
      return typeof st?.get === "function" && typeof st.set === "function" ? st : null;
    } catch {
      return null;
    }
  };

  const isStateValid = (state) => {
    return !!(
      state &&
      typeof state === "object" &&
      state.stats &&
      typeof state.stats === "object" &&
      typeof state.stats.sceneName === "string" &&
      state.stats.sceneName.length > 0 &&
      state.stats.scene === undefined &&
      typeof state.lineNum === "number" &&
      typeof state.indent === "number"
    );
  };

  const serializeSceneState = (scene) => {
    if (!scene || !scene.stats) return null;
    const w = getWin();
    const version = w.version || "UNKNOWN";
    const sceneName = scene.name || scene.stats.sceneName || "";

    const rawState = {
      version,
      // cloneJson drops the undefined `scene` back-reference.
      stats: { ...scene.stats, scene: undefined, sceneName },
      temps: scene.temps || {},
      lineNum: scene.lineNum ?? 0,
      indent: scene.indent ?? 0,
    };

    try {
      const snapshot = cloneJson(rawState);
      return isStateValid(snapshot) ? snapshot : null;
    } catch (err) {
      console.warn("Save manager serialization error:", err);
      return null;
    }
  };

  const installCheckpointHook = () => {
    const w = getWin();
    if (!w.Scene || !w.Scene.prototype) return false;
    if (w.Scene.prototype.resetPage?.__cs_save_mgr_hooked) return true;

    const origResetPage = w.Scene.prototype.resetPage;
    const hookedResetPage = function () {
      try {
        if (this && this.name !== "choicescript_stats" && !this.secondaryMode) {
          const snap = serializeSceneState(this);
          if (snap) cachedCheckpoint = snap;
        }
      } catch (e) {
        console.warn("Save manager checkpoint hook error:", e);
      }
      return origResetPage.apply(this, arguments);
    };
    hookedResetPage.__cs_save_mgr_hooked = true;
    w.Scene.prototype.resetPage = hookedResetPage;
    return true;
  };

  const decodeSaveModPassword = (scene, password) => {
    if (!password || typeof password !== "string") return null;
    try {
      let clean = password.replace(/\s/g, "");
      clean = clean.replace(/^.*BEGINPASSWORD-----/, "");
      clean = clean.replace(/-----ENDPASSWORD-----.*$/, "");
      let token = clean;
      if (scene && typeof scene.deobfuscatePassword === "function") {
        token = scene.deobfuscatePassword(clean);
      }
      token = token.replace(/^[^{]*/, "").replace(/[^}]*$/, "");
      const parsed = JSON.parse(token);
      return isStateValid(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const getFallbackCheckpoint = () => {
    if (isStateValid(cachedCheckpoint)) {
      return cloneJson(cachedCheckpoint);
    }

    const w = getWin();

    if (w.pseudoSave && typeof w.pseudoSave[""] === "string") {
      try {
        const parsed = JSON.parse(w.pseudoSave[""]);
        if (isStateValid(parsed)) {
          cachedCheckpoint = parsed;
          return cloneJson(parsed);
        }
      } catch {}
    }

    if (w.saveMod && typeof w.saveMod.c_password === "string") {
      const decoded = decodeSaveModPassword(w.stats?.scene, w.saveMod.c_password);
      if (decoded) {
        cachedCheckpoint = decoded;
        return cloneJson(decoded);
      }
    }

    return null;
  };

  const writeEngineSlot = (api, slotName, state, st, cb) => {
    const { stats = {}, temps = {}, lineNum = 0, indent = 0 } = state;
    if (typeof api.w.saveCookie === "function") {
      api.w.saveCookie.call(api.w, cb, slotName, stats, temps, lineNum, indent, false, null);
    } else if (st) {
      st.set("state" + slotName, JSON.stringify(state), cb);
    } else if (api.w.pseudoSave && slotName === "") {
      api.w.pseudoSave[""] = JSON.stringify(state);
    }
  };

  // Earlier builds left one "state<game>_SAVE_<uid>" engine slot behind per load.
  // localStorage (and keys ChoiceScript migrated from it) doubles the underscores.
  // Slot ids were a UUID, or a long base36 string where randomUUID was unavailable. The name
  // before "_SAVE_" must be the game's own storeName, so look-alike keys are left alone.
  const SLOT_ID = "(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[a-z0-9]{12,})";
  // ChoiceScript's localStorage keys are "PS<game>PS<key>" with underscores doubled.
  const LOCAL_SLOT = new RegExp(`^PS([\\s\\S]*)PSstate\\1__(?:SAVE__${SLOT_ID}|CSSM__restore)$`);
  // In IndexedDB keys are plain, or still doubled if ChoiceScript migrated them from localStorage.
  const idbSlot = (game) => {
    const literal = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const doubled = game.replace(/_/g, "__").replace(/ /g, "_s");
    return new RegExp(
      `^state(?:${literal(game)}_(?:SAVE_${SLOT_ID}|CSSM_restore)|${literal(doubled)}__(?:SAVE__${SLOT_ID}|CSSM__restore))$`
    );
  };

  // Resolves false if the database couldn't be cleaned, so it gets retried.
  const purgeIdbSlots = (dbName) =>
    new Promise((res) => {
      const open = indexedDB.open(dbName);
      // Upgrading means the database didn't exist: abort so we don't create it.
      let missing = false;
      open.onupgradeneeded = () => {
        missing = true;
        open.transaction.abort();
      };
      open.onerror = () => res(missing);
      open.onsuccess = () => {
        const db = open.result;
        const finish = (ok) => {
          db.close();
          res(ok);
        };
        try {
          if (!db.objectStoreNames.contains("PersistJS")) return finish(true);
          const tx = db.transaction("PersistJS", "readwrite");
          const store = tx.objectStore("PersistJS");
          store.getAllKeys().onsuccess = (e) => {
            const slot = idbSlot(dbName);
            e.target.result.filter((k) => slot.test(k)).forEach((k) => store.delete(k));
          };
          tx.oncomplete = () => finish(true);
          tx.onabort = () => finish(false);
        } catch {
          finish(false);
        }
      };
    });

  // Only ever removes this tool's own slots, never the game's autosave or native saves.
  // The open game is checked on every load (an old tab may still be writing); all other games
  // on this site are swept until one sweep fully succeeds, or again when `force` is set.
  const purgeEngineSlots = async (force = false) => {
    try {
      Object.keys(localStorage)
        .filter((k) => LOCAL_SLOT.test(k))
        .forEach((k) => localStorage.removeItem(k));
      const names = new Set([getWin().storeName]);
      const sweep = force || !localStorage.getItem(PURGED_KEY);
      if (sweep) {
        // Browsers that can't list databases: use the games that have saves in this tool.
        const found = indexedDB.databases
          ? (await indexedDB.databases()).map((d) => d.name)
          : await new DB().games();
        found.forEach((name) => names.add(name));
      }
      names.delete(DB_NAME);
      let clean = true;
      for (const name of names) if (name) clean = (await purgeIdbSlots(name)) && clean;
      if (sweep && clean) localStorage.setItem(PURGED_KEY, "1");
    } catch (err) {
      console.warn("Could not clean up old engine save slots:", err);
    }
  };

  class SaveManager {
    constructor(onChange = null) {
      this.db = new DB();
      this.onChange = onChange;
      this.pending = Promise.resolve();
    }

    queue(task) {
      const result = this.pending.then(task);
      this.pending = result.catch(() => {}); // a failure must not block later saves
      return result;
    }

    create(name) {
      return this.queue(() => this.write(name));
    }

    notifyChange() {
      if (typeof this.onChange === "function") this.onChange();
    }

    // Uses ChoiceScript's native store when present; otherwise falls back to checkpoint snapshots
    // captured from Scene.prototype.resetPage, pseudoSave, or saveMod.
    capture() {
      const a = getCSApi();
      if (!a) return Promise.reject(new Error("ChoiceScript API not found on this page."));
      installCheckpointHook();

      const store = nativeStore(a);
      if (store) {
        return new Promise((res, rej) => {
          a.r.call(a.w, store, "state", null, (s) =>
            s ? res(s) : rej(new Error("No saveable game state yet. Make a choice first."))
          );
        });
      }

      const snap = getFallbackCheckpoint();
      if (snap) {
        return Promise.resolve(snap);
      }
      return Promise.reject(new Error("No checkpoint available yet. Advance a page first."));
    }

    // Restores via native store + slot cookie when available; otherwise restores directly via
    // ChoiceScript's fallback checkpoint/restoreGame path.
    async load(id) {
      try {
        const r = await this.db.get(id);
        if (!r) throw new Error("Save entry was not found in local storage.");

        const api = getCSApi();
        if (!api) throw new Error("ChoiceScript API not found on this page.");

        const s = await dec(r);
        const parsedState = typeof s === "string" ? JSON.parse(s) : s;
        // An invalid state would overwrite the autosave with a blank game.
        if (!isStateValid(parsedState)) throw new Error("Saved state is missing required fields.");

        cachedCheckpoint = cloneJson(parsedState);
        const st = nativeStore(api);
        if (st) {
          const slot = (api.w.storeName || "CS") + "_CSSM_restore"; // reused every load
          const writeSlot = (name) =>
            new Promise((done) => writeEngineSlot(api, name, parsedState, st, done));

          try {
            await writeSlot("");
          } catch (err) {
            console.warn("Could not sync default state slot before restore:", err);
          }
          try {
            await writeSlot(slot);
            const fn = api.w.loadAndRestoreGame; // takes a slot name
            if (api.w.clearScreen && typeof fn === "function") {
              return api.w.clearScreen(fn.bind(api.w, slot));
            }
          } catch (err) {
            console.warn("Standard load execution failed; forcing reload:", err);
          }
          st.set("state", JSON.stringify(parsedState), () => location.reload());
        } else {
          try {
            writeEngineSlot(api, "", parsedState, null, null);
          } catch {}

          const restore = () => {
            if (typeof api.w.restoreGame !== "function") {
              throw new Error("Game restoreGame function is unavailable.");
            }
            api.w.restoreGame.call(api.w, parsedState, null, false);
          };

          if (typeof api.w.clearScreen === "function") api.w.clearScreen(restore);
          else restore();
        }
      } catch (e) {
        toast("Load failed: " + e.message);
        console.error(e);
      }
    }

    // Saves the current state; `replaceIds` are removed only after the write succeeds.
    async write(name = "", quick = null, captured = null, replaceIds = []) {
      const gid = gameId();
      const { s, e } = captured || (await this.captureAndEncode());
      const title = name.trim() || `Save ${(await this.highestSaveNumber(gid)) + 1}`;
      await this.db.put({ id: newId(gid), game: gid, meta: snapshotMeta(s, title, quick), ...e });
      await this.db.deleteMany(replaceIds);
      this.notifyChange();
    }

    recodeAll(compress) {
      return this.queue(async () => {
        const changes = [];
        const result = { legacy: 0, failed: 0 };
        for (const r of await this.db.list(gameId())) {
          if (isLegacyLz(r)) {
            result.legacy++;
            continue;
          }
          try {
            const next = await recode(r, compress);
            if (next) changes.push([r, next]);
          } catch (err) {
            result.failed++;
            console.warn("Could not re-encode save:", r.id, err);
          }
        }
        await this.db.replaceStates(changes);
        return { ...result, changed: changes.length };
      });
    }

    async highestSaveNumber(gid) {
      const numbers = (await this.db.list(gid)).map(({ meta }) =>
        meta.quick || !meta.name.startsWith("Save ") ? 0 : Number(meta.name.slice(5)) || 0
      );
      return Math.max(0, ...numbers);
    }

    async captureAndEncode() {
      const s = await this.capture();
      return { s, e: await enc(s) };
    }

    async getExisting(id) {
      const record = await this.db.get(id);
      if (!record) throw new Error("Save entry was not found in local storage.");
      return record;
    }

    async overwrite(id) {
      const old = await this.getExisting(id);
      if (isLegacyLz(old)) throw new Error(FMT1_ERROR_MSG);

      const { s, e } = await this.captureAndEncode();
      const meta = snapshotMeta(s, old.meta.name || "Unnamed Save", old.meta.quick);
      await this.db.put({ ...old, meta: { ...old.meta, ...meta }, ...e });
      this.notifyChange();
    }

    async clone(id) {
      const old = await this.getExisting(id);
      await this.db.put({
        ...old,
        id: newId(old.game),
        meta: {
          ...old.meta,
          name: `${old.meta.name || "Unnamed Save"} (copy)`,
          gameName: old.meta.gameName || (old.game === gameId() ? gameName() : ""),
          ts: now(),
          quick: null,
        },
      });
      this.notifyChange();
    }

    async loadLatest(isQuick) {
      const saves = await this.db.list(gameId());
      const latest = saves.find((r) => (isQuick ? r.meta?.quick != null : r.meta?.quick == null));
      const kind = isQuick ? "quick" : "manual";
      if (!latest) {
        toast(`No ${kind} save found.`);
        return false;
      }
      if (isLegacyLz(latest)) {
        toast(
          `Latest ${kind} save is a legacy v1 save and can't be loaded directly. Convert it first or choose another save in Manager.`,
          6000
        );
        return false;
      }
      await this.load(latest.id);
      return true;
    }

    quick() {
      return this.queue(() => this.writeQuick());
    }

    async writeQuick() {
      const captured = await this.captureAndEncode();
      const allSaves = await this.db.list(gameId());
      // Newest first. Unconverted v1 saves can't be loaded yet, so they are never rotated out.
      const qSaves = allSaves.filter((r) => r.meta?.quick != null && !isLegacyLz(r));
      const kept = qSaves.slice(0, QUICK_SLOTS - 1);
      const used = new Set(kept.map((r) => r.meta.quick));
      let slot = 1;
      while (used.has(slot)) slot++;
      const toDelete = qSaves.slice(QUICK_SLOTS - 1).map((r) => r.id);
      // Write replacement before removing old slot(s) so quota/write failures never lose saves.
      await this.write(`Slot ${slot}/${QUICK_SLOTS}`, slot, captured, toDelete);
    }

    async exportCurrent() {
      const gid = gameId();
      const { s, e } = await this.captureAndEncode();
      const meta = snapshotMeta(s, "Exported State", null);
      return { gameName: meta.gameName, records: [{ id: newId(gid), game: gid, meta, ...e }] };
    }

    parseImport(json) {
      let parsed;
      try {
        parsed = JSON.parse(json);
      } catch (err) {
        throw new Error("Invalid or corrupted JSON file.", { cause: err });
      }
      if (!Array.isArray(parsed)) {
        throw new Error("Backup file must contain a JSON array of saves.");
      }
      if (!parsed.length) {
        throw new Error("Backup file contains no saves to import.");
      }

      const currentGame = gameId();
      const foreign = new Map(); // other game id -> its name, if any record has one
      const candidates = [];
      let foreignCount = 0;
      let skippedLz = 0;
      let skippedIncompatible = 0;
      let skippedInvalid = 0;

      for (const r of parsed) {
        if (isLegacyLz(r)) {
          skippedLz++;
        } else if (
          typeof r?.id !== "string" ||
          !r.id ||
          r.state == null ||
          !Number.isFinite(Number(r.meta?.ts ?? NaN))
        ) {
          skippedInvalid++;
        } else if (!isImportable(r)) {
          skippedIncompatible++;
        } else {
          candidates.push(r);
          if (r.game && r.game !== currentGame) {
            foreignCount++;
            foreign.set(r.game, foreign.get(r.game) || String(r.meta.gameName ?? "").trim());
          }
        }
      }

      return {
        activeLabel: gameName(),
        foreignLabels: [...foreign].map(([game, name]) => name || game),
        foreignCount,
        skippedLz,
        skippedIncompatible,
        skippedInvalid,
        candidates,
      };
    }

    async import(info) {
      const gid = gameId();
      const gName = gameName();
      let { skippedLz, skippedIncompatible, skippedInvalid } = info;
      const toImport = [];

      for (const r of info.candidates) {
        try {
          await dec(r); // reject corrupted payloads now instead of at load time
        } catch (err) {
          console.warn("[CS Save Manager] Skipping undecodable save:", r.id, err);
          skippedInvalid++;
          continue;
        }
        const clean = cleanRecord(r);
        toImport.push({
          ...clean,
          game: gid,
          enc: r.enc || STATE_PLAIN,
          meta: { ...clean.meta, gameName: gName, fmt: METADATA_FORMAT_VERSION },
        });
      }

      if (!toImport.length) {
        if (skippedLz > 0) throw new Error(FMT1_ERROR_MSG);
        if (skippedIncompatible > 0) {
          throw new Error(
            "Incompatible save format: only v2 saves (in a browser that supports gzip) and uncompressed v1 saves can be imported."
          );
        }
        throw new Error("No valid saves found in the backup file.");
      }

      await this.db.importMany(toImport, gid);
      this.notifyChange();

      return {
        imported: toImport.length,
        skippedLz,
        skippedIncompatible,
        skippedInvalid,
      };
    }
  }

  /* === MODAL (UI) === */
  // Settings checkboxes: element id -> [settings group (null = top level), key, label].
  const TOGGLES = {
    "cs-set-load-last": ["buttons", "loadLast", "Load Last"],
    "cs-set-save": ["buttons", "save", "Save"],
    "cs-set-quick-load": ["buttons", "quickLoad", "Quick Load"],
    "cs-set-quick": ["buttons", "quickSave", "Quick Save"],
    "cs-set-comp": [null, "compression", "Compress new saves"],
    "cs-set-shortcuts": ["shortcuts", "saveAndQuick", "Shortcuts (Alt+S, Alt+X)"],
  };
  const toggleTarget = (group) => (group ? settings[group] : settings);
  const checkbox = (id) => {
    const [group, key, label] = TOGGLES[id];
    return `<label class="cs-settings-row"><input type="checkbox" id="${id}" ${toggleTarget(group)[key] ? "checked" : ""}><span>${label}</span></label>`;
  };
  const options = (entries, selected) =>
    entries
      .map(
        ([v, label]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${label}</option>`
      )
      .join("");
  const titleHtml = ({ meta }) =>
    `<span class="cs-title-span" title="${esc(meta.name)}"><strong>${esc(meta.name) || `(${esc(meta.scene) || "Unknown"})`}</strong></span>`;
  const editHtml = ({ meta }) =>
    `<span class="cs-inline-edit-wrap"><input type="text" class="cs-rename-inp cs-inline-inp" value="${esc(meta.name)}"><button type="button" data-action="rename-save" class="cs-icon-btn" aria-label="Save name">&#10003;</button><button type="button" data-action="rename-canc" class="cs-icon-btn" aria-label="Cancel rename">&times;</button></span>`;
  const dateSpans = (ts) =>
    `<span class="cs-date-full">${esc(formatDate(ts))}</span><span class="cs-date-short">${esc(formatDate(ts, true))}</span>`;
  const collator = new Intl.Collator(undefined, { numeric: true });
  const rowMenu = () =>
    Object.assign(document.createElement("div"), {
      id: "cs-menu",
      className: "cs-menu",
      innerHTML: `<button data-action="rename">Rename</button><button data-action="clone">Clone</button><button data-action="overwrite">Overwrite</button><button data-action="del" class="cs-btn-del cs-menu-del">Delete</button>`,
    });
  const SORTS = [
    ["newest", "Newest"],
    ["oldest", "Oldest"],
    ["name", "Name"],
    ["scene-newest", "Scene (newest)"],
    ["scene-name", "Scene (name)"],
  ];

  class Modal {
    constructor(mgr) {
      Object.assign(this, {
        mgr,
        sel: new Set(),
        q: "",
        sort: "newest",
        setOpen: false,
        editId: null,
        rows: [],
        menuBtn: null,
        gamesViewOpen: false,
        quotaWarning: false,
        gamesList: [],
        savingId: null,
        longPressTimer: null,
        longPressStart: null,
        suppressClickUntil: 0,
      });
    }

    // One open at a time: a second request waits, then finds the modal already there.
    async show(opts = {}) {
      if (this.opening) await this.opening;
      this.opening = this.openModal(opts);
      try {
        await this.opening;
      } finally {
        this.opening = null;
      }
    }

    async openModal(opts) {
      const { openGamesView = false, quotaWarning = false } = opts;
      if (document.getElementById("cs-modal")) {
        if (openGamesView) await this.showGamesStorage({ quotaWarning });
        return;
      }
      this.dark = isDark();
      this.gamesViewOpen = openGamesView;
      this.quotaWarning = quotaWarning;
      if (openGamesView && quotaWarning) this.setOpen = true;
      const ov = Object.assign(document.createElement("div"), {
        id: "cs-modal",
        className: "cs-modal-overlay",
      });
      this.box = Object.assign(document.createElement("div"), {
        className: `cs-modal-box cs-modal-${this.dark ? "dark" : "light"}`,
      });
      ov.appendChild(this.box);

      // Capture phase: dismiss an open row menu before anything else handles the click.
      ov.addEventListener(
        "click",
        (e) => {
          if (!this.menuBtn || e.target.closest(".cs-menu, .cs-more")) return;
          this.closeMenu();
          // A tap on the backdrop only closes the menu, not the whole manager.
          if (e.target === ov) e.stopPropagation();
        },
        true
      );
      let pressedBackdrop = false;
      ov.addEventListener("pointerdown", (e) => (pressedBackdrop = e.target === ov));
      ov.addEventListener("click", (e) => {
        if (e.target === ov && pressedBackdrop) this.close();
      });

      // The menu is fixed-positioned, so it would drift if the list moved under it.
      this.onReflow = () => this.closeMenu();
      window.addEventListener("resize", this.onReflow);
      ov.addEventListener("scroll", this.onReflow, true);

      this.onEsc = (e) => {
        if (e.key !== "Escape" || e.isComposing) return;
        if (this.editId) {
          this.cancelInlineRename();
        } else if (this.menuBtn) {
          const btn = this.menuBtn;
          this.closeMenu();
          btn.focus();
        } else if (this.gamesViewOpen) {
          this.setGamesView(false);
        } else this.close();
      };
      ["keydown", "keyup", "keypress"].forEach((evt) => {
        this.box.addEventListener(evt, (e) => {
          if (e.key !== "Escape") e.stopPropagation();
        });
      });

      this.renderShell();
      this.attachMasterEvents();
      let failure = null;
      try {
        await this.setGamesView(openGamesView, quotaWarning);
      } catch (err) {
        failure = err; // still open: Settings and Delete All Data must stay reachable
      }
      document.body.appendChild(ov);
      window.addEventListener("keydown", this.onEsc);
      // The game listens on document. Keys pressed outside the manager (focus falls to <body>
      // when a row or menu is removed) must not pick choices underneath it.
      this.keyGuard = (e) => {
        if (e.key !== "Escape" && !ov.contains(e.target)) e.stopPropagation();
      };
      window.addEventListener("keydown", this.keyGuard, true);
      window.addEventListener("keyup", this.keyGuard, true);
      this.box.tabIndex = -1;
      this.box.focus({ preventScroll: true });
      if (failure) await handleSaveError(failure);
    }

    close() {
      this.clearLongPress();
      document.getElementById("cs-modal")?.remove();
      if (this.onEsc) window.removeEventListener("keydown", this.onEsc);
      if (this.keyGuard) {
        window.removeEventListener("keydown", this.keyGuard, true);
        window.removeEventListener("keyup", this.keyGuard, true);
      }
      if (this.onReflow) window.removeEventListener("resize", this.onReflow);
      this.menuBtn = null;
      this.box = null;
      this.sel.clear();
      this.editId = null;
      this.gamesViewOpen = false;
      this.quotaWarning = false;
      this.savingId = null;
      this.q = "";
    }

    clearLongPress() {
      if (this.longPressTimer) {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = null;
      }
      this.longPressStart = null;
    }

    toggleMenu(btn) {
      const wasOpen = this.menuBtn === btn;
      this.closeMenu();
      if (wasOpen) return;

      const menu = (this.menu ||= rowMenu());
      const rid = btn.closest(".cs-row").dataset.id;
      const legacy = isLegacyLz(this.rows.find((r) => r.id === rid));
      const overwrite = menu.querySelector('[data-action="overwrite"]');
      overwrite.disabled = legacy;
      overwrite.title = legacy ? "Legacy v1 saves cannot be overwritten" : "";
      btn.after(menu); // next in tab order, and clicks still resolve to this row
      btn.setAttribute("aria-expanded", "true");
      btn.setAttribute("aria-controls", menu.id);
      this.menuBtn = btn;

      // Right-aligned under the trigger; flips above it near the bottom of the screen.
      const at = btn.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = menu;
      const below = at.bottom + 4;
      menu.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, at.top - h - 4) : below}px`;
      menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, at.right - w))}px`;
    }

    closeMenu() {
      if (!this.menuBtn) return;
      this.menu.remove();
      this.menuBtn.removeAttribute("aria-controls");
      this.menuBtn.setAttribute("aria-expanded", "false");
      this.menuBtn = null;
    }

    apply() {
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      } catch (e) {
        console.warn("Could not save settings to localStorage", e);
      }
      document.getElementById("cs-controls")?.remove();
      ensureButtons();
    }

    // Cached per row object, never stored on it, so it can't leak into exports.
    searchText(r) {
      let text = this.haystacks.get(r);
      if (text === undefined) {
        const d = new Date(r.meta.ts);
        text = [
          r.meta.name,
          r.meta.scene,
          r.meta.quick != null ? "quick" : "",
          isLegacyLz(r) ? "legacy" : "",
          formatDate(r.meta.ts),
          formatDate(r.meta.ts, true),
          `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
        ]
          .join("\n")
          .toLowerCase();
        this.haystacks.set(r, text);
      }
      return text;
    }

    // Search matches, in the order of this.rows (the list's DOM order is set by sortRows).
    visibleRows() {
      const terms = this.q.toLowerCase().split(/\s+/).filter(Boolean);
      return this.rows.filter((r) => terms.every((t) => this.searchText(r).includes(t)));
    }

    sortRows() {
      const byTsDesc = (a, b) => b.meta.ts - a.meta.ts;
      const byName = (a, b) => collator.compare(a.meta.name, b.meta.name);
      const byScene = (a, b) => {
        const sa = a.meta.scene.trim().toLowerCase(),
          sb = b.meta.scene.trim().toLowerCase();
        // Saves without a scene go last.
        return sa === sb ? 0 : !sa || !sb ? (sa ? -1 : 1) : collator.compare(sa, sb);
      };
      const compare = {
        newest: byTsDesc,
        oldest: (a, b) => byTsDesc(b, a),
        name: byName,
        "scene-newest": (a, b) => byScene(a, b) || byTsDesc(a, b),
        "scene-name": (a, b) => byScene(a, b) || byName(a, b) || byTsDesc(a, b),
      }[this.sort];
      return this.rows.slice().sort(compare);
    }

    rowEl(rid) {
      return this.box?.querySelector(`.cs-row[data-id="${CSS.escape(rid)}"]`);
    }

    // Moves only the rows that are out of place, so focus and pending clicks survive.
    reorder() {
      const rows = [...this.box.querySelectorAll(".cs-row")];
      const byId = new Map(rows.map((el) => [el.dataset.id, el]));
      let at = rows[0];
      for (const r of this.sortRows()) {
        const el = byId.get(r.id);
        if (el === at) at = at.nextElementSibling;
        else at.before(el);
      }
    }

    startInlineRename(rid) {
      if (!rid || !this.box || this.editId === rid) return;
      this.closeMenu();
      // A long press can start a second rename before the first input has lost focus.
      const open = this.box.querySelector(".cs-rename-inp");
      if (open && this.editId) this.commitInlineRename(this.editId, open.value);
      const row = this.rowEl(rid);
      const record = this.rows.find((r) => r.id === rid);
      if (!row || !record) return;
      this.editId = rid;
      row.classList.add("cs-row-edit");
      row.querySelector(".cs-title-span").outerHTML = editHtml(record);
      // Focus within the gesture, so phones open the keyboard.
      const inp = row.querySelector(".cs-rename-inp");
      inp.focus();
      inp.select();
      row.scrollIntoView({ block: "nearest" });
    }

    // Swaps the input back for the title without redrawing the list, which would eat clicks.
    finishRename(rid, name) {
      if (this.editId === rid) this.editId = null;
      const record = this.rows.find((r) => r.id === rid);
      if (!record) return;
      if (name !== undefined) record.meta.name = name;
      this.haystacks.delete(record);
      const row = this.rowEl(rid);
      const current = row?.querySelector(".cs-inline-edit-wrap, .cs-title-span");
      if (!current || this.editId === rid) return;
      row.classList.remove("cs-row-edit");
      current.outerHTML = titleHtml(record);
      const label = record.meta.name || record.meta.scene || "Unknown";
      row.querySelector(".cs-more").setAttribute("aria-label", `More actions for ${label}`);
    }

    cancelInlineRename() {
      this.finishRename(this.editId);
    }

    async commitInlineRename(rid, rawValue) {
      if (this.savingId === rid || this.editId !== rid) return;
      this.savingId = rid;
      try {
        const obj = await this.mgr.db.get(rid);
        const previous = obj?.meta.name.trim();
        const name = (rawValue ?? "").trim() || previous || "Unnamed Save";
        if (obj && name !== previous) {
          obj.meta.name = name;
          await this.mgr.db.put(obj);
          toast("Renamed");
        }
        await this.released; // don't move rows under a pressed pointer
        if (obj) {
          this.finishRename(rid, name);
          // The name may affect the order; a row now being edited mustn't move under the user.
          if (this.box && !this.editId) this.reorder();
        } else await this.renderList(true);
      } catch (err) {
        await handleSaveError(err);
      } finally {
        this.savingId = null;
      }
    }

    setGamesView(open, quotaWarning = false) {
      this.gamesViewOpen = open;
      this.quotaWarning = quotaWarning;
      const q = (s) => this.box.querySelector(s);
      q(".cs-list-container").style.display = open ? "none" : "";
      q("#cs-games-panel").style.display = open ? "flex" : "none";
      q("#cs-manage-games").textContent = open ? "Back to Saves" : "Games Storage…";
      return this.refreshView();
    }

    async showGamesStorage({ quotaWarning = false } = {}) {
      if (!this.box) return this.show({ openGamesView: true, quotaWarning });
      this.closeMenu();
      this.editId = null;
      if (quotaWarning) {
        this.setOpen = true;
        this.box.querySelector("#cs-settings-panel").style.display = "flex";
      }
      await this.setGamesView(true, quotaWarning);
    }

    refreshView() {
      return this.gamesViewOpen ? this.renderGamesStorage() : this.renderList(true);
    }

    getGameEntry(target) {
      return this.gamesList[Number(target.closest(".cs-game-row")?.dataset.gameIdx)];
    }

    async renderGamesStorage() {
      if (!this.box) return;
      const games = await this.mgr.db.listGames();
      if (!this.box || !this.gamesViewOpen) return;
      const panel = this.box.querySelector("#cs-games-panel");
      if (!panel) return;
      this.gamesList = games;
      const activeGame = gameId();
      const totalSaves = games.reduce((acc, g) => acc + g.count, 0);
      const totalBytes = games.reduce((acc, g) => acc + g.bytesEstimate, 0);
      const warningHtml = this.quotaWarning
        ? `<div class="cs-notice cs-notice-danger">${esc(QUOTA_ERROR_MSG)}</div>`
        : "";
      const rowsHtml = games.length
        ? games
            .map((g, i) => {
              const isCurrent = g.game === activeGame;
              const label = displayGameLabel(g);
              const dateHtml = g.latestTs ? dateSpans(g.latestTs) : "-";
              return `
                <div class="cs-game-row" data-game-idx="${i}">
                  <div class="cs-game-info">
                    <div class="cs-game-name" title="${esc(g.game)}"><strong>${esc(label)}</strong>${isCurrent ? `<span class="cs-current-badge">Current</span>` : ""}</div>
                    <div class="cs-game-meta">${g.count} save${g.count === 1 ? "" : "s"} &middot; ~${esc(formatBytes(g.bytesEstimate))} &middot; Latest: ${dateHtml}</div>
                  </div>
                  <div class="cs-acts">
                    <button type="button" data-action="game-exp-all">Export All</button>
                    <button type="button" data-action="game-del-all" class="cs-btn-danger">Delete All</button>
                  </div>
                </div>`;
            })
            .join("")
        : `<div class="cs-empty">No saves stored in any game.</div>`;

      panel.innerHTML = `
        <div class="cs-games-header">
          <div><strong>All Games Storage</strong> <span class="cs-count">(${games.length} game${games.length === 1 ? "" : "s"}, ${totalSaves} save${totalSaves === 1 ? "" : "s"}, ~${esc(formatBytes(totalBytes))})</span></div>
        </div>
        ${warningHtml}
        <div class="cs-games-list">${rowsHtml}</div>
      `;
    }

    renderShell() {
      const posOpts = options(
        POSITIONS.map((p) => [p, p.replace("-", " ")]),
        settings.buttons.position
      );
      const dateFmtOpts = options(
        DATE_FORMATS.map((f) => [f, f.toUpperCase()]),
        settings.dateFormat
      );

      this.box.innerHTML = `
        <div class="cs-header"><h3>Saved Games</h3><button data-action="close" class="cs-close-btn">&times;</button></div>
        <div id="cs-main-bar" class="cs-bar"><button data-action="show-save">Save</button><button data-action="show-export">Export</button><button data-action="import">Import</button><button data-action="toggle-set">Settings</button></div>
        <div id="cs-save-bar" class="cs-bar" style="display:none;"><input type="text" id="cs-save-name-inp" class="cs-inline-inp" placeholder="Leave blank for 'Save N'"><button type="button" data-action="save-conf" class="cs-icon-btn" title="Save" aria-label="Confirm save">&#10003;</button><button type="button" data-action="canc-bar" class="cs-icon-btn" title="Cancel" aria-label="Cancel">&times;</button></div>
        <div id="cs-export-bar" class="cs-bar" style="display:none;"><span style="font-size:13px; font-weight:bold;">Export:</span><button data-action="exp-curr">Current State</button><button data-action="exp-sel">Selected</button><button data-action="exp-all">All</button><button type="button" data-action="canc-bar" class="cs-icon-btn" title="Cancel" aria-label="Cancel">&times;</button></div>
        <div id="cs-settings-panel" class="cs-settings-panel" style="display: ${this.setOpen ? "flex" : "none"};">
          <div class="cs-settings-section">
            ${["cs-set-load-last", "cs-set-save", "cs-set-quick-load", "cs-set-quick"].map(checkbox).join("")}
          </div>
          <div class="cs-settings-section cs-settings-behavior">
            ${checkbox("cs-set-shortcuts")}
          </div>
          <div class="cs-settings-section cs-settings-selectors">
            <label class="cs-settings-row cs-settings-select-row"><span>Position</span><select id="cs-set-pos">${posOpts}</select></label>
            <label class="cs-settings-row cs-settings-select-row"><span>Date format</span><select id="cs-set-date-fmt">${dateFmtOpts}</select></label>
          </div>
          <details class="cs-comp">
            <summary>Compression…</summary>
            ${checkbox("cs-set-comp")}
            ${[
              ["comp-saves", "Saves of this game"],
              ["comp-file", "Exported backup file…"],
            ]
              .map(
                ([action, label]) =>
                  `<div class="cs-comp-row"><span>${label}</span><button data-action="${action}" data-on="1" ${HAS_COMPRESSION ? "" : "disabled"}>Compress</button><button data-action="${action}" ${HAS_COMPRESSION ? "" : "disabled"}>Decompress</button></div>`
              )
              .join("")}
          </details>
          <div class="cs-settings-actions">
            <button type="button" id="cs-manage-games" data-action="toggle-games-view">${this.gamesViewOpen ? "Back to Saves" : "Games Storage…"}</button>
            <button type="button" id="cs-delete-all-data" class="cs-btn-danger" data-action="delete-all-data">Delete All Data…</button>
          </div>
        </div>
        <div id="cs-games-panel" class="cs-games-panel" style="display: ${this.gamesViewOpen ? "flex" : "none"};"></div>
        <div class="cs-list-container" style="display: ${this.gamesViewOpen ? "none" : ""};">
          <div class="cs-list-header">
            <div class="cs-select-group">
              <label style="display:flex;align-items:center;gap:4px;"><input type="checkbox" id="cs-select-all"><span>Select all shown</span></label>
              <button type="button" id="cs-del-sel-btn" data-action="del-sel" class="cs-btn-del cs-hidden-slot" disabled>Delete (0)</button>
            </div>
            <div class="cs-tools">
              <span class="cs-search-wrap"><input type="search" class="cs-search" id="cs-search-input" placeholder="Search…" aria-label="Search by name, scene, date or label" value="${esc(this.q)}"><button type="button" id="cs-search-clear" class="cs-search-clear" data-action="clear-search" aria-label="Clear search" title="Clear search" style="display:${this.q ? "inline-flex" : "none"};">&times;</button></span>
              <select id="cs-sort-select">
                ${options(SORTS, this.sort)}
              </select>
              <span class="cs-count" id="cs-count-span"></span>
            </div>
          </div>
          <div id="cs-list-body"></div>
        </div>
      `;
    }

    attachMasterEvents() {
      this.box.addEventListener("mousedown", (e) => {
        if (e.target.closest('[data-action="rename-canc"], [data-action="rename-save"]')) {
          e.preventDefault();
        }
      });
      this.box.addEventListener("pointerdown", () => {
        this.released = new Promise((res) => {
          const done = () => setTimeout(res); // after the click has been delivered
          window.addEventListener("pointerup", done, { once: true });
          window.addEventListener("pointercancel", done, { once: true });
        });
      });

      this.box.addEventListener("pointerdown", (e) => {
        if (e.pointerType !== "touch") return;
        const titleEl = e.target.closest?.(".cs-title-span");
        if (!titleEl) return;
        const row = titleEl.closest(".cs-row");
        const rid = row?.dataset.id;
        if (!rid || this.editId === rid) return;
        this.clearLongPress();
        this.longPressStart = { x: e.clientX || 0, y: e.clientY || 0, rid };
        this.longPressTimer = setTimeout(() => {
          this.longPressTimer = null;
          this.longPressStart = null;
          this.suppressClickUntil = now() + 400;
          this.startInlineRename(rid);
        }, 500);
      });

      this.box.addEventListener("pointermove", (e) => {
        if (!this.longPressStart || !this.longPressTimer) return;
        const dx = Math.abs((e.clientX || 0) - this.longPressStart.x);
        const dy = Math.abs((e.clientY || 0) - this.longPressStart.y);
        if (dx > 10 || dy > 10) this.clearLongPress();
      });

      ["pointerup", "pointercancel"].forEach((evt) => {
        this.box.addEventListener(evt, () => this.clearLongPress());
      });

      this.box.addEventListener("contextmenu", (e) => {
        if (
          e.target.closest?.(".cs-title-span") &&
          (this.longPressTimer || now() < this.suppressClickUntil)
        ) {
          e.preventDefault();
        }
      });

      this.box.addEventListener("dblclick", (e) => {
        const titleEl = e.target.closest?.(".cs-title-span");
        if (!titleEl) return;
        const rid = titleEl.closest(".cs-row")?.dataset.id;
        if (!rid) return;
        e.preventDefault();
        this.startInlineRename(rid);
      });

      this.box.addEventListener("focusout", (e) => {
        if (!e.target.classList?.contains("cs-rename-inp")) return;
        const rid = e.target.closest(".cs-row")?.dataset.id;
        if (!rid || this.editId !== rid) return;
        if (e.relatedTarget?.closest?.('[data-action="rename-canc"]')) {
          this.cancelInlineRename();
          return;
        }
        this.commitInlineRename(rid, e.target.value);
      });

      this.box.addEventListener("click", async (e) => {
        if (
          now() < this.suppressClickUntil &&
          e.target.closest?.(".cs-title-span, .cs-rename-inp")
        ) {
          return;
        }
        const t = e.target;
        const action = t.dataset.action || t.closest("[data-action]")?.dataset.action;
        const r = t.closest(".cs-row");
        const rid = r?.dataset.id;

        const box = this.box;
        const b = (s) => box.querySelector(s);
        const showBar = (name) =>
          ["main", "save", "export"].forEach((n) => {
            b(`#cs-${n}-bar`).style.display = n === name ? "flex" : "none";
          });
        const target = this.rows.find((x) => x.id === rid);

        try {
          switch (action) {
            case "close":
              this.close();
              break;
            case "more":
              this.toggleMenu(t.closest(".cs-more"));
              break;
            case "show-save":
              showBar("save");
              b("#cs-save-name-inp").focus();
              break;
            case "canc-bar":
              showBar("main");
              b("#cs-save-name-inp").value = "";
              break;
            case "clear-search": {
              const inp = b("#cs-search-input");
              inp.value = "";
              this.search("");
              inp.focus();
              break;
            }
            case "save-conf":
              await this.mgr.create(b("#cs-save-name-inp").value);
              toast("Saved");
              showBar("main");
              b("#cs-save-name-inp").value = "";
              await this.refreshView();
              break;
            case "show-export":
              showBar("export");
              break;
            case "exp-curr": {
              const { records, gameName: name } = await this.mgr.exportCurrent();
              exportFile(records, "curr", name);
              showBar("main");
              break;
            }
            case "exp-sel":
            case "exp-all": {
              const sel = action === "exp-sel";
              if (sel && !this.sel.size) {
                toast("None selected");
                break;
              }
              const records = sel ? this.rows.filter((x) => this.sel.has(x.id)) : this.rows;
              exportFile(records, sel ? "sel" : "all", gameName(), gameName());
              showBar("main");
              break;
            }
            case "import":
              pickJson(async (file) => {
                const info = this.mgr.parseImport(await file.text());
                if (info.foreignCount) {
                  const ok = confirm(
                    `This backup contains ${info.foreignCount} save(s) from different game(s): ${info.foreignLabels.join(", ")}.\n\nActive game: ${info.activeLabel}\nTotal valid saves to import: ${info.candidates.length}\n\nImport and reassign them to the active game?`
                  );
                  if (!ok) {
                    toast("Import cancelled");
                    return;
                  }
                }
                const res = await this.mgr.import(info);
                const notes = [
                  [res.skippedLz, "with LZ-String compression skipped"],
                  [res.skippedIncompatible, "incompatible skipped"],
                  [res.skippedInvalid, "invalid skipped"],
                ].flatMap(([n, label]) => (n ? [`${n} ${label}`] : []));
                if (!notes.length) toast(`Imported ${res.imported} save(s).`);
                else {
                  toast(
                    `${[`Imported ${res.imported}`, ...notes].join(", ")}. See docs/convert-v1-saves.user.js for LZ saves.`,
                    6000
                  );
                }
                await this.refreshView();
              });
              break;
            case "comp-file":
              pickJson((file) => recodeFile(file, t.dataset.on === "1"));
              break;
            case "comp-saves": {
              const compress = t.dataset.on === "1";
              const { changed, legacy, failed } = await this.mgr.recodeAll(compress);
              toast(
                `${compress ? "Compressed" : "Decompressed"} ${changed} save(s).` +
                  (legacy ? ` ${legacy} v1 save(s) need the converter.` : "") +
                  (failed ? ` ${failed} failed (see console).` : ""),
                5000
              );
              await this.refreshView();
              break;
            }
            case "del-sel": {
              if (!this.sel.size) break;
              const allGameSelected =
                this.rows.length > 0 && this.rows.every((x) => this.sel.has(x.id));
              const msg = allGameSelected
                ? `Delete ALL ${this.sel.size} save(s) for this game?`
                : `Delete ${this.sel.size} selected save(s)?`;
              if (confirm(msg)) {
                await this.mgr.db.deleteMany([...this.sel]);
                this.sel.clear();
                syncQuickButtons();
                toast("Deleted");
                await this.renderList(true);
              }
              break;
            }
            case "toggle-set":
              this.setOpen = !this.setOpen;
              b("#cs-settings-panel").style.display = this.setOpen ? "flex" : "none";
              if (!this.setOpen && this.gamesViewOpen) await this.setGamesView(false);
              break;
            case "toggle-games-view":
              if (this.gamesViewOpen) await this.setGamesView(false);
              else await this.showGamesStorage({ quotaWarning: false });
              break;
            case "game-exp-all": {
              const entry = this.getGameEntry(t);
              if (!entry) break;
              const label = displayGameLabel(entry);
              const saves = await this.mgr.db.list(entry.game);
              exportFile(saves, "all", label, entry.gameName);
              toast(`Exported ${saves.length} save(s) for ${label}.`);
              break;
            }
            case "game-del-all": {
              const entry = this.getGameEntry(t);
              if (!entry) break;
              const label = displayGameLabel(entry);
              if (!confirm(`Delete all ${entry.count} save(s) for "${label}"?`)) break;
              await this.mgr.db.deleteGame(entry.game);
              if (entry.game === gameId()) {
                this.sel.clear();
                this.rows = [];
                syncQuickButtons();
              }
              toast(`Deleted all saves for ${label}.`);
              await this.renderGamesStorage();
              break;
            }
            case "delete-all-data": {
              const ok = confirm(
                `This will permanently delete ALL settings in localStorage (${SETTINGS_KEY}) and ALL saves across ALL games on this site in IndexedDB (${DB_NAME}).\n\nThis action cannot be undone. Continue?`
              );
              if (!ok) break;
              const typed = prompt('Type "delete all data" to confirm permanent deletion:');
              if (typed === null) break;
              if (typed.trim().toLowerCase() !== "delete all data") {
                toast("Confirmation text did not match. Nothing was deleted.");
                break;
              }
              await purgeEngineSlots(true); // first: it may need the game list
              await this.mgr.db.deleteDatabase();
              try {
                localStorage.removeItem(SETTINGS_KEY);
                localStorage.removeItem(PURGED_KEY);
              } catch {}
              settings = defaultSettings();
              document.getElementById("cs-controls")?.remove();
              ensureButtons();
              this.setOpen = false;
              this.sort = "newest";
              this.rows = [];
              this.gamesList = [];
              // Don't reopen the manager: listing saves would recreate the database.
              this.close();
              toast("All data deleted.");
              break;
            }
            case "load": {
              const mgr = this.mgr;
              this.close();
              await mgr.load(rid);
              break;
            }
            case "clone": {
              this.closeMenu();
              await this.mgr.clone(rid);
              toast("Cloned");
              await this.renderList(true);
              break;
            }
            case "overwrite": {
              this.closeMenu();
              if (target && isLegacyLz(target)) {
                toast(FMT1_ERROR_MSG, 6000);
                break;
              }
              const name = target?.meta?.name || "this save";
              if (confirm(`Overwrite "${name}" with current game state?`)) {
                await this.mgr.overwrite(rid);
                toast("Overwritten");
                await this.renderList(true);
              }
              break;
            }
            case "del": {
              this.closeMenu();
              const name = target?.meta?.name || "this save";
              if (confirm(`Delete "${name}"?`)) {
                await this.mgr.db.delete(rid);
                this.sel.delete(rid);
                this.rows = this.rows.filter((x) => x.id !== rid);
                syncQuickButtons();
                toast("Deleted");
                this.renderList();
              }
              break;
            }
            case "rename":
              this.startInlineRename(rid);
              break;
            case "rename-canc":
              this.cancelInlineRename();
              break;
            case "rename-save": {
              const inp = r?.querySelector(".cs-rename-inp");
              await this.commitInlineRename(rid, inp ? inp.value : "");
              break;
            }
          }
        } catch (err) {
          await handleSaveError(err);
          console.error(err);
        }

        if (t.classList.contains("cs-cb")) {
          t.checked ? this.sel.add(rid) : this.sel.delete(rid);
          this.syncCb();
        }
      });

      this.box.addEventListener("change", (e) => {
        if (e.target.id === "cs-set-pos") {
          settings.buttons.position = e.target.value;
          this.apply();
        } else if (e.target.id === "cs-set-date-fmt") {
          settings.dateFormat = e.target.value;
          this.apply();
          if (this.gamesViewOpen) this.renderGamesStorage();
          else this.renderList();
        } else if (e.target.id === "cs-select-all") {
          const rows = this.visibleRows();
          rows.forEach((r) => (e.target.checked ? this.sel.add(r.id) : this.sel.delete(r.id)));
          this.box
            .querySelectorAll(".cs-row:not([hidden]) .cs-cb")
            .forEach((cb) => (cb.checked = e.target.checked));
          this.syncCb(rows);
        } else if (e.target.id === "cs-sort-select") {
          this.sort = e.target.value;
          this.closeMenu();
          this.reorder();
        } else if (TOGGLES[e.target.id]) {
          const [group, key] = TOGGLES[e.target.id];
          toggleTarget(group)[key] = e.target.checked;
          this.apply();
        }
      });

      this.box.addEventListener("input", (e) => {
        if (e.target.id === "cs-search-input") this.search(e.target.value);
      });

      this.box.addEventListener("keydown", (e) => {
        if (e.isComposing) return;
        if (e.target.classList?.contains("cs-rename-inp")) {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            const rid = e.target.closest(".cs-row")?.dataset.id;
            if (rid) this.commitInlineRename(rid, e.target.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            this.cancelInlineRename();
          }
        } else if (e.key === "Escape" && e.target.id === "cs-save-name-inp") {
          e.stopPropagation(); // keep the manager open
          this.box.querySelector('#cs-save-bar [data-action="canc-bar"]').click();
        } else if (e.key === "Escape" && e.target.id === "cs-search-input" && e.target.value) {
          // With an empty box, Escape still closes the manager.
          e.preventDefault();
          e.stopPropagation();
          this.box.querySelector("#cs-search-clear").click();
        } else if (e.key === "Enter" && e.target.id === "cs-save-name-inp") {
          this.box.querySelector('[data-action="save-conf"]').click();
        }
      });
    }

    syncCb(visibleRows = this.visibleRows()) {
      const delBtn = this.box.querySelector("#cs-del-sel-btn");
      if (delBtn) {
        const count = this.sel.size;
        const all = count > 0 && this.rows.every((r) => this.sel.has(r.id));
        delBtn.textContent = all ? "Delete All" : `Delete (${count})`;
        delBtn.classList.toggle("cs-btn-danger", all);
        delBtn.classList.toggle("cs-btn-del", !all);
        delBtn.classList.toggle("cs-hidden-slot", !count);
        delBtn.disabled = !count;
      }

      const cb = this.box.querySelector("#cs-select-all");
      if (!cb) return;
      const checkedCount = visibleRows.filter((r) => this.sel.has(r.id)).length;
      cb.disabled = !visibleRows.length;
      cb.checked = checkedCount > 0 && checkedCount === visibleRows.length;
      cb.indeterminate = checkedCount > 0 && checkedCount < visibleRows.length;
    }

    async renderList(fetch = false) {
      if (fetch) {
        this.rows = await this.mgr.db.list(gameId());
        const validIds = new Set(this.rows.map((r) => r.id));
        for (const id of this.sel) {
          if (!validIds.has(id)) this.sel.delete(id);
        }
      }
      if (!this.box) return;
      this.closeMenu();
      this.haystacks = new WeakMap(); // the date format may have changed
      // Every save gets a row, in sort order; filterRows() hides the non-matches.
      const rows = this.sortRows(),
        tbody = this.box.querySelector("#cs-list-body");
      tbody.style.setProperty(
        "--cs-date-w",
        settings.dateFormat === "mm/dd/yyyy" ? "19ch" : "16ch"
      );

      const legacyCount = this.rows.filter(isLegacyLz).length;
      const notice = legacyCount
        ? `<div class="cs-notice">${legacyCount} legacy v1 (LZ-String) save(s) can't be loaded until converted. Nothing was deleted. <a href="${MIGRATION_URL}" target="_blank" rel="noopener noreferrer">Migration guide</a></div>`
        : "";

      tbody.innerHTML =
        notice +
        rows
          .map((r) => {
            const ed = this.editId === r.id;
            const legacy = isLegacyLz(r);
            const label = esc(r.meta?.name || r.meta?.scene || "Unknown");
            return `
          <div class="cs-row${ed ? " cs-row-edit" : ""}" data-id="${esc(r.id)}">
            <div class="cs-row-left">
              <input type="checkbox" class="cs-cb" ${this.sel.has(r.id) ? "checked" : ""}>
              <div class="cs-info">
                <div class="cs-name-line">
                  ${ed ? editHtml(r) : titleHtml(r)}
                  <span class="cs-badges">${legacy ? `<span class="cs-legacy-badge" title="Needs conversion to v2">LEGACY</span>` : ""}${r.meta?.quick != null ? `<span class="cs-quick-badge cs-quick-${this.dark ? "dark" : "light"}">QUICK</span>` : ""}</span>
                </div>
                <div class="cs-meta-span"><span class="cs-scene" title="${esc(r.meta?.scene)}">${esc(r.meta?.scene) || "-"}</span>${dateSpans(r.meta.ts)}</div>
              </div>
            </div>
            <div class="cs-acts">
              <button data-action="load">Load</button><button data-action="del" class="cs-btn-del cs-row-del-inline">Delete</button><button data-action="more" class="cs-more" aria-label="More actions for ${label}" aria-expanded="false">&#8942;</button>
            </div>
          </div>`;
          })
          .join("") +
        `<div class="cs-empty" hidden>No saves match.</div>`;

      this.filterRows();
    }

    filterRows() {
      this.closeMenu();
      const rows = this.visibleRows();
      const shown = new Set(rows.map((r) => r.id));
      const q = (s) => this.box.querySelector(s);
      this.box.querySelectorAll(".cs-row").forEach((el) => (el.hidden = !shown.has(el.dataset.id)));
      const count = q("#cs-count-span");
      count.textContent = `${rows.length} / ${this.rows.length}`;
      count.style.width = `${String(this.rows.length).length * 2 + 3}ch`;
      q(".cs-empty").hidden = rows.length > 0;
      const notice = q(".cs-notice");
      if (notice) notice.hidden = !rows.length;
      this.syncCb(rows);
    }

    search(text) {
      const list = this.box.querySelector(".cs-list-container");
      // Hold the current height while searching, so the modal doesn't jump.
      list.style.height = text ? list.style.height || `${list.offsetHeight}px` : "";
      this.q = text;
      this.box.querySelector("#cs-search-clear").style.display = text ? "inline-flex" : "none";
      if (this.editId) this.cancelInlineRename();
      this.filterRows();
    }
  }

  /* === BOOTSTRAP === */
  const ensureRoot = () => {
    let r = document.getElementById("cs-root");
    if (r) return r;
    r = Object.assign(document.createElement("div"), {
      id: "cs-root",
      style: "position:fixed;top:0;left:0;z-index:99998",
    });
    return (document.documentElement.appendChild(r), r);
  };

  let syncQuickButtons = () => {};
  const mgr = new SaveManager(() => syncQuickButtons()),
    modal = new Modal(mgr);

  const handleSaveError = async (err) => {
    if (isQuotaError(err)) {
      toast(QUOTA_ERROR_MSG, 7000);
      await modal.showGamesStorage({ quotaWarning: true });
      return;
    }
    toast(err?.message || String(err), 5000);
  };

  const setBtnDisabled = (el, disabled) => el && (el.disabled = disabled);

  const runSaveAction = async (fn, okMsg = "") => {
    try {
      await fn();
      if (okMsg) toast(okMsg);
    } catch (err) {
      await handleSaveError(err);
      console.error(err);
    }
  };

  syncQuickButtons = async () => {
    const loadLastBtn = document.getElementById("cs-btn-load-last");
    const quickLoadBtn = document.getElementById("cs-btn-quick-load");
    if (!loadLastBtn && !quickLoadBtn) return;
    try {
      const saves = await mgr.db.list(gameId());
      setBtnDisabled(loadLastBtn, !saves.some((r) => r.meta?.quick == null));
      setBtnDisabled(quickLoadBtn, !saves.some((r) => r.meta?.quick != null));
    } catch {
      setBtnDisabled(loadLastBtn, true);
      setBtnDisabled(quickLoadBtn, true);
    }
  };

  const ensureButtons = () => {
    if (document.getElementById("cs-controls")) return;
    const w = Object.assign(document.createElement("div"), {
      id: "cs-controls",
      className: `cs-controls cs-pos-${settings.buttons.position}`,
    });
    const btn = (id, t, f) => {
      const el = Object.assign(document.createElement("button"), {
        id,
        textContent: t,
        onclick: f,
      });
      w.appendChild(el);
      return el;
    };

    if (settings.buttons.save)
      btn("cs-btn-save", "Save", () => runSaveAction(() => mgr.create(), "Saved"));
    if (settings.buttons.quickSave)
      btn("cs-btn-quick-save", "Quick Save", () => runSaveAction(() => mgr.quick(), "Quick saved"));
    if (settings.buttons.loadLast)
      setBtnDisabled(
        btn("cs-btn-load-last", "Load Last", () => runSaveAction(() => mgr.loadLatest(false))),
        true
      );
    if (settings.buttons.quickLoad)
      setBtnDisabled(
        btn("cs-btn-quick-load", "Quick Load", () => runSaveAction(() => mgr.loadLatest(true))),
        true
      );
    btn("cs-btn-manager", "Manager", () => modal.show());
    ensureRoot().appendChild(w);
    syncQuickButtons();
  };

  let shortcutsInstalled = false;
  const installShortcuts = () => {
    if (shortcutsInstalled) return;
    shortcutsInstalled = true;
    window.addEventListener("keydown", (e) => {
      if (!settings.shortcuts.saveAndQuick) return;
      if (document.getElementById("cs-modal") || e.repeat) return;
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      if (e.code === "KeyS") {
        e.preventDefault();
        runSaveAction(() => mgr.create(), "Saved");
      } else if (e.code === "KeyX") {
        e.preventDefault();
        runSaveAction(() => mgr.quick(), "Quick saved");
      }
    });
  };

  let didBoot = false,
    bootTries = 0;
  const boot = () => {
    if (didBoot) return;
    if (!getCSApi()) {
      if (bootTries++ < 100) setTimeout(boot, 100); // ~10s max wait for game API
      return;
    }
    didBoot = true;
    // Scene may be defined slightly after the persistence API; retry briefly (~10s).
    const tryHook = (n = 0) => {
      if (!installCheckpointHook() && n < 50) setTimeout(() => tryHook(n + 1), 200);
    };
    tryHook();
    injectStyles();
    installShortcuts();
    ensureButtons();
    nativeStore(getCSApi()); // lets ChoiceScript open its store before we look inside
    purgeEngineSlots();
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
