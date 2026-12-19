# ChoiceScript Save Manager

Adds a multi-slot save/load system to ChoiceScript games with quick saves and portable backups.

ChoiceScript titles normally rely on autosave and do not provide manual save slots.  
This userscript injects a minimal-overhead, in-browser save manager that allows multiple named saves, quick save rotation, and export/import of save data.

> **Warning (Upgrading from v1.0.0):** Legacy compressed v1 saves are no longer supported directly in v2.0.0. Uncompressed v1 saves continue to work as-is. See the [migration guide in `docs/`](docs/migrate-v1-to-v2.md) to convert older saves.

---

## Features

- Multiple manual save slots
- Quick save rotation
- Rename and delete saves
- Import / export save backups (JSON)
- Per-game save isolation
- Local browser storage (IndexedDB)
- Native browser gzip compression (`CompressionStream`, enabled by default)
- Fallback checkpoint support for games without native persistence
- Minimal-overhead UI overlay
- Compatible with official and hosted ChoiceScript games

---

## Installation

1. Install a userscript manager:
   - Tampermonkey
   - Violentmonkey
   - Greasemonkey

2. Install the script:
   - **GreasyFork:** https://greasyfork.org/en/scripts/567296-choicescript-save-manager
   - **Direct (GitHub):** https://raw.githubusercontent.com/cxcp/choicescript-save-manager/main/choicescript-save-manager.user.js

---

## Usage

When a ChoiceScript game loads, a floating control panel appears.

Buttons:

- **Save**: create a new named save
- **Quick Save**: rotate through quick slots
- **Manager**: open save manager UI

Manager allows:

- load
- rename
- delete
- export
- import
- search and sort

---

## Data Storage

- Saves are stored locally in your browser (IndexedDB)
- No network requests or external services
- Saves are isolated per game
- Export produces portable JSON backups

---

## Compatibility

Works with:

- Choice of Games titles
- Hosted ChoiceScript games
- Self-hosted ChoiceScript builds

Optional matches (disabled by default, add them to the script's metadata block to enable):

```js
// @match *://*.itch.zone/*
// @match *://cogdemos.ink/play/*
```

(`itch.zone` covers itch.io embedded games.)

`cogdemos.ink` is off by default because it already provides its own save system, which can conflict with this one. If you add extra matches, add the same lines to the [v1 to v2 converter](docs/migrate-v1-to-v2.md) too, since saves are stored per site.

---

## Changelog

### v2.0.0
- Replaced external compression dependency with native browser `CompressionStream` / `DecompressionStream` (`gzip`).
- Added fallback checkpoint support for games without native persistence.
- Retained compatibility with uncompressed v1 saves; legacy compressed v1 saves require conversion via `docs/`.
- Improved import validation and partial import handling for mixed backups: corrupted or undecodable saves are skipped at import time instead of failing later on load.
- Legacy v1 saves are now flagged with a `LEGACY` badge and a link to the migration guide in the manager; long notices stay on screen longer.
- Checkpoint hook now retries if the game engine finishes loading after the script.
- Converter (`docs/`): downloads a backup before converting in place, keeps unconvertible entries in converted JSON backups instead of dropping them, and matches `*.choiceofgames.com` by default.

### v1.0.0
- Initial release with multi-slot saves, quick save rotation, IndexedDB storage, and JSON export/import.

---

## License

MIT License

Copyright (c) 2026 cxcp

---

## Acknowledgments

Inspired by earlier community save plugins:

ChoiceScriptSavePlugin (CJW / ChoiceScriptIDE)

- https://github.com/ChoicescriptIDE/ChoiceScriptSavePlugin
- https://forum.choiceofgames.com/t/choicescript-saving-plugin-update-sept-2019/983

ChoiceScriptSavePluginInjector (AbrahamAriel)

- https://gist.githubusercontent.com/AbrahamAriel/7a8d7cea1d8cbcd82700d67a09942a47/
- https://www.reddit.com/r/choiceofgames/comments/ovo3eh/choicescriptsaveplugininjector_add_save_system_to/

This project is an independent implementation using IndexedDB and modern userscript architecture.

---

## Repository

Source and issues:
https://github.com/cxcp/choicescript-save-manager