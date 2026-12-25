# Upgrading your saves from version 1

**Your old saves have not been deleted.** Some just need converting once before the new Save Manager can open them.

## Do I need to do this?

Open your game, then open **Manager**.

- **Some saves show an orange LEGACY label:** yes. Follow **Option A**.
- **No LEGACY labels:** no. You're done.
- **You have a backup file from version 1** and importing it says saves were skipped: follow **Option B**.

You'll use a small helper add-on called the **converter** (version 1.1.0). You only need it once.

---

## Option A: Upgrade the saves in your browser

1. **Install the converter:** open [this link](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/main/docs/convert-v1-saves.user.js) and click **Install**.
2. **Open or reload your game.** A box titled **Save converter (v1 → v2)** appears in the bottom-left corner.
3. Click **Upgrade saves in this browser**, then **OK**.
4. A backup file downloads first. Its name starts with `cs-saves-backup-before-v2`. **Keep it** until you've checked your saves.
5. Wait until the box says **Done**.
6. **Reload the page**, open **Manager** and try loading one of your saves.
7. **Turn off or remove the converter** in your userscript manager.

One run converts the saves of every game on that website. If you play on more than one website, repeat steps 2 to 5 on each one before step 7.

---

## Option B: Upgrade a backup file

1. **Install the converter** (step 1 above) and open or reload any game on `choiceofgames.com`.
2. In the converter box, click **Upgrade a backup file…** and choose your old `.json` file.
3. A new file ending in **`-v2.json`** downloads. Your original file isn't changed.
4. Open the game the saves belong to, open **Manager**, click **Import** and choose the new file.
5. **Turn off or remove the converter.**

If a save with the same name and time is already in the list, importing updates it instead of adding a second copy.

---

## If something goes wrong

- **The converter box doesn't appear:** check that the converter is switched on in your userscript manager, then reload the game. In Chrome or Edge, also check that **Allow User Scripts** is on (see the [install steps](https://github.com/cxcp/choicescript-save-manager#install-about-2-minutes)).
- **It says "No v1 saves found":** there is nothing to convert on this website. Check you're on the same website, browser and device where you made the saves.
- **It says some saves failed:** those saves are left as they were. Keep your backup files and [report the problem](https://github.com/cxcp/choicescript-save-manager/issues).
- **You play on a site other than `choiceofgames.com`:** if you added an extra `@match` line to the Save Manager, add the same line to the converter.

---

## I'd rather stay on version 1

1. In your userscript manager, **turn off automatic updates** for the Save Manager.
2. If it has already updated, reinstall [version 1.0.0](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/v1.0.0/choicescript-save-manager.user.js).

Version 1.0.0 gets no more fixes, so its bugs will stay as-is, including one where loading a save leaves leftover data behind that isn't cleared out. It also cannot open saves made or converted in version 2.

---

## Technical details

- Version 1.0.0 compressed saves with `LZ-String` (`enc: "lz"`, `meta.fmt: 1`). Version 2 uses the browser's `CompressionStream` (`enc: "gzip"`, `meta.fmt: 2`).
- The converter turns `lz` saves into `gzip` (or plain where the browser lacks gzip). Uncompressed saves stay uncompressed. Version 2 saves are left untouched.
- It has to run as a userscript because browser storage is private to each website, so an outside web page cannot reach your saves.