# Wearlog

Wearlog helps you remember how many times you've worn your clothes since washing them. Add a photo of each garment, tap **+1 Wear** when you put it on, and record a wash when it's ready for a fresh start.

Install it on your phone as a progressive web app. Wears save immediately on the device, work offline, and sync across devices automatically whenever the app is open with an internet connection.

[![Checks](https://github.com/martinkozle/wearlog/actions/workflows/checks.yml/badge.svg)](https://github.com/martinkozle/wearlog/actions/workflows/checks.yml)

![Wearlog wardrobe with garment photos and current wear counts](docs/images/wardrobe-desktop.png)

<p>
  <img src="docs/images/wardrobe-mobile.png" width="280" alt="Wearlog on a phone, showing a demo wardrobe and wear counts">
  <img src="docs/images/batch-import.png" width="280" alt="Batch photo import with a crop preview, progress counter, and Save and next button">
</p>

Screenshots use a demo wardrobe. [Photo credits and screenshot generation](docs/images/CREDITS.md).

## Wardrobes

Name your first wardrobe after signing in. Swipe right from near the left edge to open Wardrobes. Swipe left across the drawer to close it, or tap outside. A short pull returns it to its starting position. Open the **Wardrobes** menu to create another wardrobe or switch the garments you see and wash. Offline entries sync back to the wardrobe where you logged them.

Under **Manage** next to a wardrobe, any member can share a single-use invite by link or QR code. It expires in seven days. The recipient signs in through Cloudflare Access and confirms which wardrobe to join. In the installed app, choose **Join with an invite** and scan the QR code, paste the link, or enter the eight-character code to use the app’s existing session. Members can invite others, log wears and washes, and add or delete garments. History shows who logged each entry. When someone leaves, their past entries stay. The final member can confirm deletion of the wardrobe and its history.

## Everyday use

Tap a photo and choose **Edit** to change the name, wash group or photo. You can crop the saved square image again. Choose the original from your gallery if you need more of the frame. Under **Manage garment**, archiving sets a garment aside with its notes and wear history intact. Restore it from **Archived garments** in the side menu.

Open **Activity** in the side menu to undo an action across any wash group in the current wardrobe. A shared wash appears once. Review all affected garments before undoing the load. Changes apply to everyone sharing the wardrobe.

Wearlog follows your device’s dark mode and reduced motion preferences.

- **Add a garment:** choose or paste a photo, drag and zoom to crop it, and select an existing wash group or create one. Names are optional.
- **Add several:** select multiple gallery photos, choose a group, and crop each with **Save & next**. Skip unwanted photos or stop whenever you like; saved garments are kept.
- **Log a wear:** tap **+1 Wear** for regular use or **+1 Light** for a short outing. Counts stay separate. Least and most worn sorting use half weight for light wears. The last-worn label uses the latest known wear date since washing. Washed garments show Fresh.
- **Catch up:** open a garment to add several past wears, with an optional date.
- **Forgot the count?** Open the photo, select **Add past wears**, then **I don’t know how many wears**. Optionally choose **Also mark for wash**. The total shows as unknown until washing or undo. Known entries stay in History. Both wear-count sorts put unknown totals last within each section.
- **Navigate on mobile:** swipe down on the handle to close the entire sheet, even from an editor. A short pull springs back. Use Back to return to the parent screen. Tapping outside or pressing Escape goes back one level. The × closes the main sheet.
- **Check history:** open **History** to undo a wear, status change, note edit or wash. Undoing a shared load affects every item in it. Find deleted pieces in **Settings → Deleted garments**.
- **Mark for wash:** move a garment to Ready for wash even if you missed every wear. **Make available** returns it to rotation without adding a wear and clears any stain flag and stain note.
- **Keep notes:** tap a garment photo to add a lasting garment note, such as a small hole. Use the separate stain editor to flag a garment for pretreatment and optionally describe the stain. Notes are shared with wardrobe members. Clearing a note removes it from view. Previous entries remain in the event log and backups.
- **Wash a load:** choose a group and open **Wash a load**. Marked pieces are selected, with stains and pretreatment notes first. Add individual worn garments or **Select all worn**. A wash resets both counts and clears the wash flag and stain note. Undo restores them.

Wearlog shows the current count so you can decide when to wash. Photos are saved as cropped 640×640 JPEGs.

## Daily reminders

Choose **Settings → Daily reminder** on the device you want to notify. Choose a quarter-hour and enable notifications. On iPhone and iPad, open the installed Home Screen app on iOS or iPadOS 16.4 or later. Use the same screen to change the time, update the saved time zone after travel, or turn off reminders.

A regular or light wear dated today and synced under your account in any current wardrobe suppresses the reminder. Other members’ wears, undone entries and undated entries do not count. Unsynced activity is invisible to the server. Delivery depends on your network, browser and device notification settings. The lock screen message contains no garment details.

## Hosting

Wearlog runs on Cloudflare:

| Service | Stores or serves |
| --- | --- |
| Worker with Static Assets | The PWA and API |
| D1 | Wardrobes, memberships, invites, garments and wear/wash history |
| Private R2 bucket | Garment photos |
| Access | Sign-in and the user allowlist |
| IndexedDB on your device | Offline photos, records, and pending entries |

Code deployments preserve the database and photo bucket. See [deployment setup](DEPLOYMENT.md) for provisioning, access policies, and CI configuration.

## Install on iPhone

Open your hosted Wearlog URL in Safari, sign in, and choose **Share → Add to Home Screen**. Open the installed app online and wait for **Saved** before using it offline.

When your session expires, entries stay on the device. Tap **Sign in to sync**, complete sign-in, and the app resumes syncing. Changes sync after each action, when you return to the app, and every 30 seconds while it is open. Failed requests retry automatically. Cached records remain available offline on the device after a cloud session expires.

## Local development

Requires Node.js 22.18+ and npm. The Cloudflare CLI and local runtime are pinned in the lockfile.

```sh
git clone https://github.com/martinkozle/wearlog.git
cd wearlog
npm ci
npm run dev
```

Local development uses simulated storage and accepts local requests without cloud sign-in. The development server binds to loopback. Production API requests require a valid Cloudflare Access assertion.

To build and test:

```sh
npm run build
npm test
```

Runtime tests exercise D1 and R2 behavior, duplicate retries, transactional conflicts, pagination, and valid/invalid/expired Access tokens. For mobile browser checks, install Python Playwright and Chromium at `/usr/bin/chromium`, then run `npm run test:browser`.

## Backups

**Settings → Export wardrobe backup** saves photos and history, including pending entries on that device. Import merges entries by their identifiers. A backup should be saved before clearing browser storage, since browsers can remove local data.

For cloud backups, export D1 and copy the R2 bucket using an S3-compatible tool. Keep both together: database records reference photos by their SHA-256 hashes. D1 also provides point-in-time recovery; retention depends on the account plan.

## API and synchronization

See [API.md](API.md). Wearlog stores immutable events with stable identifiers so retries are safe. Each wash references the wears included in that load; a delayed entry from another offline device remains available for the next wash. Past wears count toward the current wash cycle. Undoing a wash from history reverses the entire load.

Photos upload separately from records. Sync uses a server cursor to fetch new events in pages, and pending entries are removed only after acknowledgment and a successful local save.

Use **Settings → Update & reload** to download the current app without clearing garments or pending entries. The installed app version is shown in Settings. If an older cached interface is stuck, open `/update` on the same hostname for the recovery page.

Run `npm run build` and commit the generated files. The build ID comes from the app files and is independent of the date. Never edit the version by hand. The build versions the HTML, module imports, and offline shell together. New workers activate once their files download, and the app shows an update action while preserving unfinished forms.

To refresh the README screenshots using a temporary local demo wardrobe, run `python scripts/screenshots.py` after building. Photo sources and requirements are in [the image credits](docs/images/CREDITS.md).
