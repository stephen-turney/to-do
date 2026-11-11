# TO DO

A small, browser-based to-do list. Built with plain HTML, CSS, and JavaScript.

[Open the private app](https://stephen-turney-to-do.siriusxm-ent-9544.chatgpt.site).

## Run locally

```sh
npm start
```

Open [localhost:5173](http://localhost:5173). Node.js 20 or newer is recommended. The app itself has no runtime dependencies or build step; `app/dist` can also be served by any static web server.

## Use

- Type an item and press Enter or click the arrow button.
- Drag an item by its handle (or its text with a mouse) to reorder it. The lifted item stays visible and snaps into position on release. Drag between Today and Later to change sections.
- Right-click an item, or use its three-dot button, to choose **Now!**, **Today**, or **Later**. Now! items stay highlighted at the top.
- Check an item to complete it. Use its menu to delete it.
- With a drag handle focused, use Up/Down or Home/End to reorder, Right to move to Later, and Left to move to Today. Escape cancels a drag or closes the menu.

Items are saved in this browser's local storage. They are not synced between browsers or devices. Reduced-motion preferences are respected.

## Verify

```sh
npm install
npm test
npx playwright install firefox
npm run test:browser
```

The browser suite uses Firefox and covers task entry, priorities, persistence, completion, deletion, keyboard menus, drag-and-drop, and narrow layouts.
