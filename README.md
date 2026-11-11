# TO DO

A shared to-do list with a plain HTML/CSS/JavaScript interface, a Cloudflare Worker, and one SQLite-backed Durable Object. Every device sees the same list, with live updates over WebSockets.

## Run locally

```sh
npm install
npm start
```

Open [localhost:5173](http://localhost:5173). Use a current Node.js LTS release supported by Wrangler. The local Worker includes the API, WebSocket connection, and persistent development storage in the ignored `.wrangler` directory. It does not access your production list. A static-only web server cannot run the shared-list backend.

## Deploy to Cloudflare

The root `wrangler.jsonc` declares the Worker entry point, static files in `app/dist`, and a SQLite-backed `SharedList` Durable Object bound as `TODO_LIST`. Cloudflare provisions its persistent storage on the first deployment; no separate database or manual database ID is required.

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
- With a drag handle focused, use Up/Down or Home/End to reorder, Right to move to Later, and Left to move to Today. Escape cancels a drag or closes the menu.

Items, completion, priority, and ordering are saved on Cloudflare and broadcast to other open devices. The status says **Saved to site** after edits are acknowledged by the server. While disconnected, edits remain queued locally and retry when the connection returns. Local cache and pending edits are a convenience; the Durable Object holds the shared list.

When upgrading from the browser-only version, open the updated site first in the browser that contains your existing items. If the shared list has never been changed, that browser imports its old list once. Existing shared data is never replaced by an old browser snapshot. The old local list remains untouched as a backup. Browser data on a different domain (including the original private preview) is separate and cannot be imported automatically.

This is one shared list with no authentication or user accounts. Anyone who can reach the deployed site can read and edit it. Reduced-motion preferences are respected.

## Verify

```sh
npm test
npx playwright install firefox
npm run test:browser
```

The Firefox suite runs against a local Worker with isolated development storage. It covers the list interactions and synchronization between separate browser sessions. Tests clean up tasks through the normal local API; there is no production reset endpoint.
