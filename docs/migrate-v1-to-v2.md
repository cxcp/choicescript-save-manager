# Upgrading Saves from v1.0.0 to v2.0.0

Starting in **v2.0.0**, ChoiceScript Save Manager uses your browser's built-in compression instead of an external library.

* **Uncompressed v1 saves** continue to work automatically—no action needed.

* **Compressed v1 saves** need a quick one-time conversion before v2.0.0 can load or import them.

Your existing saves are **not** deleted when you update.

If you prefer to stay on v1 rather than migrating, disable automatic updates for the script in your userscript manager (Tampermonkey, Violentmonkey, or Greasemonkey) so it does not pull v2.0.0, and reinstall from the pinned [v1.0.0 tag](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/v1.0.0/choicescript-save-manager.user.js) if you already updated. Note that v1.0.0 will not receive future fixes or compatibility updates, and saves created or converted in v2 cannot be loaded back into v1.

## Option 1: Convert your saves directly in your browser (Recommended)

1. **Install the temporary converter script:**

   * Click to install [`convert-v1-saves.user.js`](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/main/docs/convert-v1-saves.user.js).

   * *Custom sites:* Saves are stored per website, so the converter must run on the same sites as the save manager. By default it matches `*.choiceofgames.com`. If you added extra `@match` rules to the main save manager (for example, `itch.zone`, `cogdemos.ink`, or a self-hosted game), add those same `@match` lines to the converter script so it appears there too, and run it once on each site.

2. **Open any ChoiceScript game** on a site where you used the save manager (for example, a game on `choiceofgames.com`).

3. Look for the small **CS Save v1 → v2 Converter** box in the **bottom-left** corner of the screen.

4. Click **Upgrade saves**, read the short confirmation prompt, and confirm.

   * A JSON backup of all saves stored on that site is downloaded automatically before anything is changed. Keep it until you have checked your converted saves.

5. Wait until the status text says **`Done:`**.

6. **Disable or uninstall** the converter script in your userscript manager—you no longer need it.

## Option 2: Convert an exported JSON backup file

Use this if you have a `.json` backup exported from v1.0.0:

1. Install [`convert-v1-saves.user.js`](https://raw.githubusercontent.com/cxcp/choicescript-save-manager/main/docs/convert-v1-saves.user.js) and open any supported ChoiceScript page.

2. In the **CS Save v1 → v2 Converter** box, click **Convert backup JSON…**.

3. Select your v1 `.json` backup file.

4. A new file ending in **`-v2.json`** will download automatically.

   * If the status text reports entries that could not be converted, they are kept unchanged in the new file (v2 will skip them on import). Keep your original backup in that case and check the browser console for details.

5. Open the **v2.0.0 Save Manager**, click **Import**, and select the new `-v2.json` file.

   * *Note:* Re-importing a converted backup is safe—saves with matching IDs update in place instead of creating duplicates.

6. **Disable or uninstall** the converter script when finished.

## Technical Details

* **Why conversion is needed:** v1.0.0 used `LZ-String` (`enc: "lz"`, `meta.fmt: 1`) loaded from an external CDN to compress save payloads. v2.0.0 removes that dependency in favor of the browser-native `CompressionStream` / `DecompressionStream` API (`enc: "gzip"`, `meta.fmt: 2`), falling back to `enc: "plain"` when unavailable.

* **What the converter changes:** It reads records from the `CS_SaveMgr` IndexedDB database (or an exported JSON array), leaves existing `fmt: 2` records untouched, decodes `enc: "lz"` payloads using `LZ-String`, re-encodes them as `gzip` (or `plain`), and bumps `meta.fmt` to `2` while preserving `id`, `game`, and `meta`.

* **One-way format change:** v1.0.0 scripts cannot read `fmt: 2` / `gzip` saves. Keep an exported v1 JSON backup if you ever plan to roll back.

* **Why a separate userscript:** IndexedDB storage is isolated per website origin, so an external static converter page cannot directly read or update saves stored on `choiceofgames.com` (or any other game site). Running a temporary converter userscript gives same-origin access without keeping `LZ-String` inside the main script.