---
"@squaredlemons/canvas-panels": minor
---

Give every Panel header Minimize, Maximize, and Restore controls, as on a
desktop window.

Maximize fills the Canvas with one Panel and reduces every other Panel to a
strip `--canvas-panel-minimized-width` wide, with its header turned on its side.
Restore on any Panel then returns them all to their normal width. Minimize works
one Panel at a time. A minimized body is hidden and `inert` but stays mounted, so
its state and scroll position survive. The layout is a Panel's **Window State**:
`normal`, `minimized`, or `maximized`. Any change to which Panels are open
returns every Panel to `normal`.

The layout is written to the URL. A stack in its default layout keeps its version 1
Navigation Document byte for byte, so existing links and addresses do not change.
A stack with any Panel minimized or maximized is written as document version 2,
which adds `windows`. A Window State change reports the `replace` Navigation
Intent, so it updates the address without adding a history entry. Back and
Forward bring each entry's layout back with its stack.

Additions:

- `engine.setWindowState({ target, state })` and
  `useNavigation().setWindowState(state, target?)`.
- `windows` on `restoreStack`, and on the decoded and restored document outcomes.
- `maximizedPanelId` and `minimizedPanelIds` on the engine snapshot.
- `windowState` on `usePanel`, `useStack`, and `usePresentation`, and as an
  option on `buildPanelReadModel` and `buildPresentation`.
- `windows` on `buildNavigationDocument`.
- Optional `windowControlLabel` and `windowStateChanged` announcement templates.
- The `windowControls` Workspace option.
- The `data-canvas-window` and `data-canvas-window-control` attributes.
- The `--canvas-panel-minimized-width` token.

What a consumer may notice:

- **The controls are on by default.** Each header gains two buttons before Close
  on the desktop presentation, whenever more than one Panel is showing. To keep
  the previous header, pass `windowControls={false}` to `Canvas.Workspace`.
- **Version 2 documents.** An older version of the package cannot read a version 2
  document, and falls back to its Recovery Panel. Rolling back therefore loses
  any address that was saved with a Panel minimized or maximized.
- **Tests that list header buttons.** A test that lists every button in a Panel
  header will now find `Minimize <title>` and `Maximize <title>` before
  `Close <title>`.
