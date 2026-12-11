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
- Click a task's checklist icon, or choose **Add sub-item** from its menu, to add an indented checklist inside it. Press Enter to save and add another; press Escape or click Cancel to finish. Check sub-items independently, click their text to edit, or use their trashcan to delete them. Sub-items stay with the parent through moves, completion, and History; each task supports up to 100.
- When a task has two or more sub-items, drag the open space on a sub-item’s line to reorder it. Click its text to edit. Press Escape or release outside the checklist to cancel a drag. To reorder with the keyboard, Tab to the line and use Up, Down, Home, or End.
- Double-click or double-tap an item's text to edit it (or focus the item and press F2). Press Enter or click the checkmark to save; press Escape or click the cancel icon to discard the edit.
- Click and hold an item's text or open space, then drag to reorder it. On a touchscreen, drag from the item's text. The lifted item stays visible and snaps into position on release. Drag between Today and Later to change sections.
- Right-click an item, or use its three-dot button, to choose **Now!**, **Today**, or **Later**. Now! items stay highlighted at the top.
- Check an item to move it into **Done**, below Today. Uncheck it to return it to its previous Today or Later priority. Use its menu to delete it.
- Click the **Done**, **Later**, or **History** heading to hide or show its tasks. Done opens expanded; Later and History start collapsed each time the site loads.
- At **5 a.m. America/Chicago time** each day, completed tasks move from Done into History, below Later. The server runs this rollover even when the site is closed. History keeps completed tasks from previous days, including their notes and attachments.
- Click the **+** beside an item's paperclip to add a multiline note, or edit its text directly while expanded. Choose **Save note** to keep changes or **Cancel** to discard the draft. Click the indented **Note** heading to collapse or expand it; this view preference is remembered in that browser. Click the trashcan beside the expanded heading to delete only the note.
- When a note overflows, drag its lower-right corner or use the **Height** buttons above it. The card grows with the field, and the browser remembers each note’s height.
- Click an item's paperclip to attach files. Select multiple files at once, then expand the indented **Attachments** heading to see them. This view preference is remembered in that browser. Click a text, PDF, or image file to preview it in a popup with a download icon; other file types download directly. Use the remove button beside a file to delete it. Each item supports up to 10 files, with a maximum of 25 MB per file.
- Click a task's text or empty space to collapse its expanded Note and Attachments sections. Unsaved note drafts remain available when reopened. Editing controls and file links keep their usual actions.
- With an item focused, use Up/Down or Home/End to reorder, Right to move to Later, and Left to move to Today. Escape cancels a drag or closes the menu.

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
