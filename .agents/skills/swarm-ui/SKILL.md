---
name: swarm-ui
description: Review SwarmBeat artwork, browser UI and DSH slot changes. Reproduce theme, lifecycle, keyboard and accessibility checks in the Playground and installed Web or Desktop client.
---

# SwarmBeat UI review

Record the commit, browser or app build, viewport, scale, locale and theme. For host checks include the DSH version, profile, installation source and candidate tarball SHA-256. Use disposable profiles and synthetic conversations. Keep credentials, personal paths and conversations out of screenshots. Do not change daily settings or upload evidence.

## Reproduce locally

1. From the repository root run `pnpm exec vitest run tests/client tests/playground`, then `pnpm run dev:playground`. Open the printed local address, normally `http://localhost:4174`.
2. Capture `/brand.html?theme=light` and `/brand.html?theme=dark` at 752 and 320 CSS pixels wide, 100% zoom. Check 720 × 150 and 288 × 60 lettering, the two wings, open eye, two curved gold stripes, transparent margins and contrast at 13, 14, 16 and 36 px. Compare the empty board, Stall Recovery (workers waiting, coordination active) and finished Default Delivery. Open the active board and expand the finished session.
3. On `/`, switch English and Chinese, light and dark. Select Stall and Default. Exercise loading, retry, reconnect and empty overview with the selectors. An empty overview can derive content from existing posts. Use Tab, Shift+Tab, Enter and Space to reach and activate controls. Check visible focus, arrow keys and Home/End across tabs, and graph replay back to the selected board message. Repeat with reduced motion.
4. Run `pnpm run check` and `pnpm pack --ignore-scripts --pack-destination "$(mktemp -d)"`. Inspect the printed archive with `tar -tzf`. The manifest and both subplugin icon paths must resolve to the shipped SVG. Keep review pictures, market PNG and Playground outside the package. For the static market PNG, fill a 180 × 180 canvas with `#fff3cc` and draw the light SVG at 187 × 187 centered on it. Check the circular crop at 16 and 40 px on both themes. The installed SVG keeps its transparent margins.

## Verify installed slots

Use an isolated Web or Desktop installation for each target build. Inspect the bundle, tools and commands rows for decoded artwork in both themes. Check that the session activity icon follows the installed theme. In a fresh root session run `/swarmit` with a disposable two-worker task. Expect no empty dock before workers start. Check the `/swarmit` slash menu icon (`conversation.input.overlay`, confirming `/beat` is not registered), inline `/swarmit` command pill alignment (and verified nonexclusive historical `/beat` pills on legacy transcripts), waiting hint, wake notice, input dock, single uncounted Swarm session-panel summary row and island badge (clicking opens the Board), Graph message signal animation (including reduced motion), Board, Members, and Overview. At completion the dock disappears and historical navigation remains. Reopen after restart and check for duplicate slots. Repeat keyboard checks inside the host.

Record pass, failure, blocked or untested per environment with sanitized screenshots and first failing action. A passing Playground run covers fixtures only. The jsdom axe helper excludes contrast, so inspect it in a browser. For a failed image, compare the packed bytes with the manifest and check browser decode. For host-only failures record the slot and runtime version. Keep missing host evidence open on the active local ticket.
