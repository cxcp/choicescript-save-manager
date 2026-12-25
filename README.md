# ChoiceScript Save Manager

A free add-on that adds save slots to Choice of Games, Hosted Games and other ChoiceScript games. These games usually only autosave. With this, you can keep several saves and load any of them later.

> **Coming from version 1.0.0?** If some of your saves now show an orange **LEGACY** label, they need a one-time upgrade. Nothing has been deleted. Follow the [upgrade guide](https://github.com/cxcp/choicescript-save-manager/blob/main/docs/migrate-v1-to-v2.md).

---

## Install

**Step 1: Add a userscript manager to your browser.** This is a browser extension that runs add-ons like this one.

- **Chrome or Edge:** [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/)
- **Firefox:** [Tampermonkey](https://www.tampermonkey.net/), [Violentmonkey](https://violentmonkey.github.io/) or [Greasemonkey](https://www.greasespot.net/)

**Step 2 (Chrome and Edge only): Allow it to run scripts.**

1. Right-click the Tampermonkey or Violentmonkey icon and choose **Manage extension**.
2. Switch on **Allow User Scripts**. If you don't see that switch, turn on **Developer mode** on the browser's Extensions page instead.

**Step 3: Install the Save Manager** from one of these pages, then click **Install**.

- [GreasyFork](https://greasyfork.org/en/scripts/567296-choicescript-save-manager)
- [Direct from GitHub](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/main/choicescript-save-manager.user.js)

**Step 4: Open your game**, or reload it if it was already open. You should see **Save**, **Quick Save** and **Manager** buttons in the top-right corner.

---

## Using it

### The buttons on the game screen

| Button | What it does |
|---|---|
| **Save** | Makes a new save. |
| **Quick Save** | Saves in one click. Keeps your 5 newest quick saves and replaces the oldest. |
| **Manager** | Opens the list of your saves. |
| **Load Last** | Loads your newest normal save. Hidden until you turn it on in Settings. |
| **Quick Load** | Loads your newest quick save. Hidden until you turn it on in Settings. |

On the very first page of a game there is nothing to save yet. Make your first choice, then save.

### Your list of saves

Open **Manager**, then:

- **Load** a save with its **Load** button.
- **Delete** a save with its **Delete** button (under more options on mobile).
- **More options:** the **⋮** button lets you **Rename**, **Clone** (copy) or **Overwrite** (replace with where you are now).
- **Rename quickly:** double-click the name, or press and hold it on a touch screen.
- **Search:** type a name, chapter (scene), date, time, `quick` or `legacy`.
- **Sort:** by newest, oldest, name or scene.
- **Delete several:** tick them, then press **Delete**.

---

## Keep a backup

Your saves live **only in this browser, on this device**. They are never sent anywhere. That also means you can lose them if you:

- clear your browsing data or "cookies and site data",
- use a private or incognito window,
- reinstall your browser or switch to a new device.

**To make a backup:** open **Manager**, press **Export**, then **All**. A file is downloaded. Keep it somewhere safe. Each game is backed up separately.

**To restore a backup, or move saves to another device:** open the same game, open **Manager**, press **Import** and choose the file.

---

## Settings

Open **Manager**, then **Settings**.

- **Buttons:** choose which buttons appear on the game screen, and which corner they sit in.
- **Shortcuts:** turn on `Alt+S` (Save) and `Alt+X` (Quick Save).
- **Date format:** choose how dates are shown.
- **Compression…:** saves are compressed to take up less space. You can turn this off for new saves, or compress and decompress your saves or a backup file. Most people never need this.
- **Games Storage…:** see how much space each game on this website uses, and export or delete its saves.
- **Delete All Data…:** removes every save and setting for this website. **This cannot be undone**, so it asks you to type `delete all data` first.

---

## If something isn't working

- **No buttons on the game screen:** check that both the userscript manager and this script are switched on, check Step 2 above, then reload the page.
- **My saves are gone:** saves are kept separately for each website. Make sure you're on the same site, browser and device as before.
- **A save says LEGACY:** see the [upgrade guide](https://github.com/cxcp/choicescript-save-manager/blob/main/docs/migrate-v1-to-v2.md).
- **Still stuck?** [Report a problem](https://github.com/cxcp/choicescript-save-manager/issues) and include your browser and the game's web address.

---

## Where it works

It works on `choiceofgames.com` out of the box.

Other sites need one extra line in the script. In your userscript manager, edit the script and add the line you need under the other `@match` lines:

```js
// @match        *://*.itch.zone/*       (games embedded on itch.io)
// @match        *://cogdemos.ink/play/* (WIPs and demos on cogdemos.ink)
```

Copy only the part before the bracket. A script update may remove lines you added by hand; many userscript managers also have a setting for extra sites that survives updates.

---

## What's new

### 2.1.0

**New**
- Overwrite, clone and rename saves in-line.
- Search by name, scene, date, time or label, and sort by scene.
- Adjustments to the desktop layout; rework of the Settings menu.
- A layout made for phones.
- Optional **Load Last** and **Quick Load** buttons and keyboard shortcuts.
- **Games Storage…**, **Delete All Data…** and a date format setting.
- Compression tools in **Settings**.
- A warning before importing saves from a different game.

**Faster**
- The save list opens and searches more quickly, especially with many saves.

**Fixed**
- Hidden leftover copies of saves from earlier versions are cleaned up automatically.
- Importing another game's backup no longer moves its saves.
- Quick Save no longer removes more saves than it should.
- Loading a damaged save no longer wipes your current progress.
- Key presses no longer reach the game while the Manager is open.

### 2.0.0
- Uses the browser's built-in compression. Compressed version 1 saves need a one-time [upgrade](https://github.com/cxcp/choicescript-save-manager/blob/main/docs/migrate-v1-to-v2.md).
- Damaged entries are skipped during import.

### 1.0.0
- First release.

---

## License and credits

MIT License. Copyright (c) 2026 cxcp.

Inspired by [ChoiceScriptSavePlugin](https://github.com/ChoicescriptIDE/ChoiceScriptSavePlugin) by CJW / ChoiceScriptIDE ([forum thread](https://forum.choiceofgames.com/t/choicescript-saving-plugin-update-sept-2019/983)) and [ChoiceScriptSavePluginInjector](https://gist.githubusercontent.com/AbrahamAriel/7a8d7cea1d8cbcd82700d67a09942a47/) by AbrahamAriel ([Reddit post](https://www.reddit.com/r/choiceofgames/comments/ovo3eh/choicescriptsaveplugininjector_add_save_system_to/)). This project is an independent implementation.