# outVision – roadmap

Planned features, with notes on how they'd fit the current design
(screens → pages of stitched slices, hotspots, single-file HTML player).

## Planned

### 1. Inner scrolling areas
Today, scrolling a nested container (sidebar, modal body, app layout with a scrolling `<div>`)
becomes a separate screen with a slide transition, instead of being stitched.
- Content script: identify the scroller (stable selector path) and report its rect + `scrollTop`
  with each measure, like the page-level `sy`.
- Background: group slices per (page, scroller); store the scroller's rect in viewport coords.
- Player: render the scroller region as its own nested scrollable box positioned over the page,
  stitched from the crops of that region only.
- Also handle horizontal scrollers (carousels) the same way.

### 2. Hover states
Capture what buttons/menus look like on hover and show it in the prototype.
- Content script: on `pointerover` of an interactive element (dwell ~300 ms), request a capture
  and send the element rect.
- Store as a per-hotspot "hover image" crop (just the element's rect, plus some padding), so it
  stays small.
- Player: on hotspot `mouseenter`, overlay the crop at the hotspot position.
- Hover-opened menus (dropdowns that appear on hover) could become their own "hover page" state.
- Watch the ~2 captures/sec limit: hover captures must not delay click captures.

### 3. HTML capture mode (alternative to screenshots)
Record the final rendered DOM instead of (or as well as) screenshots: crisp at any zoom,
text is selectable, much smaller files for long pages.
- Snapshot with inlined computed styles / stylesheets, images converted to data URLs,
  scripts removed, forms frozen to their current values (rrweb-snapshot–style serialization).
- Full page in one snapshot, so stitching isn't needed and nothing is missed by scrolling fast.
- Hotspots map onto real elements (store a selector + rect).
- Risks: cross-origin fonts/images/CSS, canvas/video/WebGL content, shadow DOM, iframes.
  Fall back to a screenshot for those regions.
- Recording mode chosen in the popup: Screenshots / HTML.

### 4. Replay mode with a timeline
Play the recording back like a video, next to the click-through mode.
- Record timestamps for every event (already have `t` per screen; add timestamps for clicks,
  scrolls, and pointer positions sampled at ~10–20 Hz).
- Player: bottom timeline with play/pause, scrubber, event markers (clicks, page changes),
  playback speed. Animate the cursor, show click ripples, and smoothly scroll the stitched page.
- **Skip silences**: setting "skip inactivity longer than N s" (e.g. 2 s, adjustable).
  Idle gaps are compressed to a short pause and shown as collapsed segments on the timeline.
- Toggle in the player bar: Prototype ⇄ Replay.

### 5. Export to universal formats (PDF, PowerPoint, …)
For people who just want a file to open, without hosting anything.
- ~~**PDF**~~ – **done in 1.1.0**: one tall page per prototype page, overlays as extra pages, hotspots as
  internal links, bookmarks. Later: option to split long pages to A4 / 16:9.
- **PPTX / Keynote / Google Slides**: one slide per screen (long pages split into several), hotspots
  as slide hyperlinks so it still clicks through in presentation mode; notes = page URL/title
  (later: voice-over transcript).
- **Images**: ZIP of PNGs (one per page, full stitched height) + a simple index.
- **Video / GIF**: from replay mode (item 4).
- Generate in the review page (pure JS, no network: PDF is a small built-in writer; PPTX could use PptxGenJS) so it works offline.

### 6. DOM-based recording + live guided walkthroughs
Record the flow as steps on the real DOM (not only pixels), so it can be replayed **on the live
website** as a guided tour: highlight where to click next, what to pick in a dropdown, what to type.
- Each step stores: robust element locator (several strategies: `data-testid`/id, ARIA role +
  accessible name, text, CSS path, position as fallback), action (click / select option / type /
  scroll), expected page, and the screenshot crop of the target for visual matching.
- Guide mode (same extension, or a small script sites can embed): spotlight + pink pulse on the
  target element, tooltip "Click *Pricing*" / "Choose *Hungary*", auto-advance when the user does it,
  "I'm lost" → back to the last matched step.
- Tolerate change: if the locator fails, try the others, then visual matching; flag broken steps
  in the editor.
- Same recording can still produce the screenshot prototype; guide mode is an extra output.

### 7. Logged-in apps and pages without stable URLs
Related to 6: authenticated apps (dashboards, admin panels, SPAs) often have the same URL for
different screens, or URLs with session-specific IDs.
- Identify a page by a **fingerprint**, not just the URL: URL pattern with IDs/tokens wildcarded
  (`/orders/:id`), page title, main heading, active nav item, landmark structure, key element
  locators.
- Match steps by "best fingerprint match", so a guide recorded on one account works on another.
- Never record or export credentials: mask password fields and inputs marked sensitive, option
  to blur personal data in screenshots (emails, names, numbers) before export.
- Guide mode starts from wherever the user is: detect the current step by fingerprint, or show
  "log in first" when it lands on a login screen.

## To consider (future)

### 8. Voice-over
- Record the microphone during the session (popup toggle; offscreen document for `getUserMedia`
  in MV3), with the same timeline as the events.
- Transcribe to text (speech-to-text) so the user can edit the script per segment.
- Re-generate narration from the edited text with a generative AI voice, aligned to the
  timeline segments; keep the original audio as an option.
- Export: audio embedded in the HTML (or alongside as files); captions shown in replay mode.
- Needs: API keys / provider choice, cost and privacy notes, timing alignment when the new
  narration is longer or shorter than the original.
