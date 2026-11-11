# TO DO

A shared to-do list with a plain HTML/CSS/JavaScript interface, a Cloudflare Worker, and one SQLite-backed Durable Object. Every device sees the same list, with live updates over WebSockets.

## Run locally

```sh
npm install
npm start
```

Open [localhost:5173](http://localhost:5173). Use a current Node.js LTS release supported by Wrangler. The local Worker includes the API, WebSocket connection, and persistent development storage in the ignored `.wrangler` directory. It does not access your production list. A static-only web server cannot run the shared-list backend.

## Deploy to Cloudflare

The root `wrangler.jsonc` declares the Worker entry point, static files in `app/dist`, a SQLite-backed `SharedList` Durable Object bound as `TODO_LIST`, and an R2 bucket bound as `ATTACHMENTS`. Wrangler provisions and retains these resources during deployment; no database or bucket ID needs to be copied into the repository.

R2 must be enabled on your Cloudflare account. If you have not used it before, complete the one-time setup under **Storage & databases → R2 → Overview** before deploying. Keep the `ATTACHMENTS` binding stable so future deployments use the same bucket.

For Git-connected Workers Builds, use:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | `/` |
| Build command | Leave blank |
| Deploy command | `npx wrangler deploy` |

The Worker name is `to-do`. Pushes to `main` deploy through your existing Cloudflare connection. You can also deploy from an authenticated local environment with `npm run deploy`.

Keep the Worker name, `SharedList` class name, and the `shared-list` instance name stable to retain the same production data. Ordinary code deployments preserve the list.

## Use

- Type an item and press Enter or click the arrow button.
- Drag an item by its handle (or its text with a mouse) to reorder it. The lifted item stays visible and snaps into position on release. Drag between Today and Later to change sections.
- Right-click an item, or use its three-dot button, to choose **Now!**, **Today**, or **Later**. Now! items stay highlighted at the top.
- Check an item to complete it. Use its menu to delete it.
- Click the **+** beside an item's paperclip to add or edit a multiline note. Choose **Save note** to keep it or **Cancel** to discard the draft. Click the indented **Note** heading to collapse or expand it; this view preference is remembered in that browser.
- Click an item's paperclip to attach files. Select multiple files at once, download them from the filenames below the item, or use the remove button beside a file. Each item supports up to 10 files, with a maximum of 25 MB per file.
- With a drag handle focused, use Up/Down or Home/End to reorder, Right to move to Later, and Left to move to Today. Escape cancels a drag or closes the menu.

Items, notes, completion, priority, and ordering are saved on Cloudflare and broadcast to other open devices. Save progress and connection issues appear below the lists; the status clears after edits are acknowledged by the server. While disconnected, saved edits remain queued locally and retry when the connection returns. Local cache and pending edits are a convenience; the Durable Object holds the shared list.

Attachment contents are stored in R2 and their metadata is kept with the shared list. Uploading and removing files requires a connection. Deleting a file or its task removes the stored contents; temporary storage cleanup failures are retried in the background. Downloads preserve the original filename.

When upgrading from the browser-only version, open the updated site first in the browser that contains your existing items. If the shared list has never been changed, that browser imports its old list once. Existing shared data is never replaced by an old browser snapshot. The old local list remains untouched as a backup. Browser data on a different domain (including the original private preview) is separate and cannot be imported automatically.

This is one shared list with no authentication or user accounts. Anyone who can reach the deployed site can read and edit it. Reduced-motion preferences are respected.

## Verify

```sh
npm test
npx playwright install firefox
npm run test:browser
```

The Firefox suite runs against a local Worker with isolated development storage. It covers the list interactions and synchronization between separate browser sessions. Tests clean up tasks through the normal local API; there is no production reset endpoint.
