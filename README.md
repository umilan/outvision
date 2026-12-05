# outVision

A Chrome extension that records your browsing as screenshots and exports a clickable,
InVision-style HTML prototype you can host anywhere.

## Install

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → pick the `outVision/` folder.
3. Pin the extension to the toolbar.

## Record

1. Open the site, click the extension icon → **Start recording** (or `Alt+Shift+R`). The icon shows a red `REC` badge.
2. Browse normally. The extension captures:
   - **Clicks** – the screen right before the click (so hover menus and typed text are visible) with a hotspot on the clicked element, plus the resulting screen ~1 s later (or after page load).
   - **Scrolls** – each time scrolling stops, a screenshot of the new position. Screenshots of the
     same page are **stitched into one tall page** that scrolls naturally in the prototype.
     Fixed/sticky headers and footers are detected, cut out of the stitched slices and kept
     pinned to the top/bottom, just like on the real site. Scrolling inside a nested scroll
     area (not the page itself) still creates a separate screen with a slide transition.
     Web apps that scroll a large inner element instead of the page (app header + sidebar +
     scrolling content) are stitched too: the area around that element stays fixed.
   - **Dropdowns, menus and popovers** – when a click opens one, only the dropdown is cropped out
     of the screenshot and shown as an overlay on the same page (not a whole new screen).
     Clicking outside it in the prototype closes it; items you clicked are hotspots on it.
     Found two ways: the page's DOM (menus, listboxes, popovers…) and a **before/after diff** – the
     screen right before the click is compared with the result, and only the part that changed is
     stored. A change next to the click that floats above the page becomes a dropdown; any other
     partial change (tab panel, toggle, accordion item) becomes an in-place state on the same page.
   - **Native `<select>` lists** – Chrome draws these outside the page, so screenshots can't see
     them. The options are recorded and redrawn as a menu; the option you chose links onward.
   - **Carousels / sliders** – clicking a carousel's arrows or dots saves just the carousel as a new
     state on the same page (no new screen). Horizontal swipes/scrolls in a carousel do the same and
     are reached in the prototype through a pink › strip on that edge. Range sliders
     (`<input type=range>`) are recorded as clicks, labelled with the chosen value.
   - **Links opening in a new tab** – recording follows the new tab.
   - **Address-bar / back-button navigation** – a new screen with no hotspot (reachable with ← →).
   While recording, an on-page guide (never in the screenshots) shows what's left to capture:
   - **red stripes** over the parts of the screen not captured yet – wait until they disappear,
   - a **page map** on the right edge: pink = captured, red = missing, white box = where you are,
   - hints at the top: **Slow down**, **Hold still — capturing…**, **Captured**.
3. **Pause** / **Resume** from the popup when you need to do something that shouldn't be recorded
   (badge shows ❚❚). **Stop** (popup or `Alt+Shift+R`) ends the session and opens the review page.
   **Discard** (click twice to confirm) throws the whole recording away and resets everything to
   defaults, without opening the review page.

## Review & export

Popup → **Review & export…** opens a page listing every screen with its hotspots and links.
Delete junk screens (links to a deleted screen are redirected to the following one),
**Preview**, then **Export…**: the dialog asks for the prototype name and format:

- **HTML** – the clickable prototype (below).
- **PDF** – one page per prototype page (long pages stay in one piece), each dropdown / select menu /
  carousel state on its own page right after it. Hotspots are clickable links (optionally outlined in red),
  clicking outside a dropdown goes back, and the bookmarks list every page.

The export is a single self-contained `.html` file (screenshots embedded). Rename it to
`index.html` and drop it on any static host (GitHub Pages, Netlify, S3…).

## Using the prototype

The top bar works like a browser: back / forward / home (first page), the recorded page's URL with the page counter,
**Hints** (Hidden / Hover / Always-On; a dropdown in narrow windows), **Screens** (grid of all pages) and **Export** (download the
prototype again as HTML or PDF, under any name – works in the preview and in hosted copies).

| Action | Result |
| --- | --- |
| Click a hotspot | Go to the linked screen |
| Click anywhere else | Briefly flash all hotspots; if some are scrolled out of view, a round ↑/↓ arrow appears – click it to scroll to the nearest one |
| Mouse wheel / swipe / ↑ ↓ / Space | Scroll the stitched page (past its end: follow a nested-scroll link) |
| ← → (keys or bar arrows) | Previous / next page in recording order |
| `H` | Cycle Hints: Hidden → Hover → Always-On |
| `G` | Grid of all screens |
| Browser back | Previous screen (each screen has a `#id` URL) |

## Notes and limits

- Only the parts of a page you actually scrolled past are captured. If you scroll very fast,
  parts you skipped show as moving red stripes with the reason written on them. Scroll at a normal pace, with short pauses.
- A click that changes (almost) the whole screen starts a new page, even when the URL stays the same
  (modals with a backdrop, SPA route changes). Smaller changes are stored as crops on the same page.
- Chrome allows about 2 screenshots per second, so very fast click sequences may skip a frame.
- Only the top frame is watched: clicks inside iframes aren't recorded.
- `chrome://` pages and the Chrome Web Store can't be captured.
- Recordings are stored locally in the extension (`chrome.storage.local`); nothing leaves your machine.
- `sample/sample.html` is a tiny generated demo of the player.
