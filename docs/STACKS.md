# Stacks: Recents, Downloads, Screenshots and the Trash

## What the user asked for

Recovered from the project tickets and the session history (2026-10-11, 2026-10-31); quoted verbatim.

- hyperdock#6, comment of 2026-10-11 13:30 (the original wish):
  «Давай сделаем недавние, загрузки и скриншоты в виде стопок, чтобы было видно что это не один элемент а несколько. недавние таким образом тоже будут сгруппированы и пусть находятся слева от загрузок за тем же разделителем
  стопки должны быть динамические, состоять из того что там на самом деле»
- the same ticket, 13:32:
  «и recent-apps-count=3 по умолчанию надо будет сдеалть таким же как у загрузок и скриншотов, 20?»
- ubuntu-tweaks session, 2026-10-10 15:08 (the dock spec): «док на ubuntu работает полностью как на маке но опенсорсный и гибкий. по умолчанию есть папки загрузки и скриншоты справа.»
- 2026-10-31: «почини работу с выпадушками в доке, например в Downloads ничего не кликается и не сделано пачками как я ранее просил (поищи ворктри и задачи) так же не сделано пачками недавние процессы и не объединены в одну группу с загрузками скриншотами и корзиной.»

"Пачками" is the same wish as "в виде стопок": the stack should look like several things, not one, and be made of what is really in it.

## How it is done

| Requirement | Where |
|---|---|
| A stack's dock icon is a visible pile of the newest real items (up to three overlapping, rotated pictures, type cards or app icons), redrawn when the folder or the app list changes | `stackModel.js` (`pileLayers`), `apps/stack-pile.js` (drawn in a separate process, like the glass Trash), `stackPile.js`; "Display as Stack" (the default for Downloads, Screenshots and Recents) |
| Dropdowns list the items in batches under headers: by date (Today, Yesterday, Previous 7 Days, Previous 30 Days, Earlier) or by kind (Folders, Images, Movies, Music, Documents, Archives, Applications, Other) | `stackModel.js` (`groupItems`), `stackPanel.js`; "Group by" in the stack menu, `downloads-stack-group` (default date), `group` in a `folder-stacks` entry |
| Recents are a stack too: the recently closed apps, in a pile, opening as a fan, grid or list of app icons; a click starts the app | `services.js` (`setupRecentsStack`), `stackSources.js` (`recentItems`), `recents-stack-view`, `recents-stack-display`; "Clear Recents" in its menu |
| Recents, Downloads, Screenshots (and other stacks), the minimized-window tiles and the Trash are one group behind one separator, Recents first | `stackDock.js`, `stackModel.js` (`clusterOrder`); the old "recent apps among the apps" section is gone |
| Screenshots is a stack by default | `stackSources.js` (`folderStackSpecs`): `<Pictures>/<Screenshots>` once that folder exists (`screenshots-icon`); a `folder-stacks` entry for the same folder takes it over |
| `recent-apps-count` as many as the other stacks | default 20 (was 0, range 0..50); an explicit value in dconf is kept |

### Choices where the wish was ambiguous

- Batches in the dropdown follow the macOS "Group By" idea (date added or kind). Recents has no timestamps (the list is ordered by when an app closed), so it stays one batch.
- The fan view is an arc of at most N items; batches apply to the Grid and List views.
- The built-in Screenshots stack appears once `<Pictures>/Screenshots` exists when the stacks are set up (enable, or a stack setting changes); a folder GNOME creates with the first screenshot is picked up at the next such rebuild. List the folder in `folder-stacks` to have it from the start.
- The default grouping is by date; "None" restores the flat list.

## Why the dropdown ignored clicks

Root cause, reproduced in a nested shell with a virtual pointer (`tools/stacks-shell.sh`): GNOME 50's `St.Button` is a click gesture and is cancelled when an ancestor handles the press. `StackPanel` returned `Clutter.EVENT_STOP` from `button-press-event` on both its popover and its full-monitor backdrop, so the press never completed a click: `pressed` went true then false and `clicked` was never emitted. The Downloads setting "Automatic" opens the Grid when there are more files than the fan holds, so Downloads was affected the moment it had more than a handful of files. Only a press outside the popover is handled (and closes the panel) now.

## Why the Grid was crooked

Reproduced on the real Screenshots folder and on a fixture of 1200 + 700 files (`D2DA_STACKS_BIG=1 tools/stacks-shell.sh`, scenario `stackopen`; the grid's rectangles are read back from the actors). Every batch (Today, Previous 7 Days, ...) was its own `Clutter.GridLayout` with `column_homogeneous`, which shares the batch's whole width among the columns it *uses*: a batch of one file sat in the middle of the row, a batch of two had its files 240 px apart, and only batches of five or more lined up with each other. Long names were cut in the middle to one line (`Screen…15.png`, the same for every screenshot).

![Downloads on a left dock: before (left), after (right)](images/stack-grid-before-after.png)

Now the Grid is one column grid for the whole dropdown (`stackLayout.js`, pure and tested): each batch starts a new row under a header that spans the full width and fills the same columns from the left; the scrollbar has its own lane; a name takes two lines and a long one keeps its start over its end (`Screenshot…` over `16-10-04.png`); the column count follows the work area's width (at most five).

## Why the dropdown opened slowly

Measured in the nested shell, main-loop stalls while opening (timer jitter) on the same fixture, bottom dock, 1200x800:

| | before (click to first frame, longest stall) | after |
|---|---|---|
| Downloads, 1200 files (old code listed 200) | 6.0 s, 6.0 s stalled (4.4 s on the second open) | 35-43 ms, 28-54 ms stalled |
| Screenshots, 700 PNGs of 2560x1440 | 7.8 s (6.7 s) | 34-46 ms, 25-36 ms stalled |
| my real Screenshots folder, 33 PNGs | 1.9 s (1.9 s) | 33 ms, 28 ms stalled |
| listing 1200 files after a change | 379 ms in one piece | 102 ms in chunks, 7 ms longest stall |

Files that never had a thumbnail (a fresh screenshot, a photo just copied in) are the slow case that remains: the first frame is there at once with type icons (43-142 ms, the first open after login pays for the code being loaded), and the pictures follow as the worker makes them: a first page of 6 pictures (12 MP photos and 2560x1440 screenshots) took 0.7-1.5 s, a page of PNGs about 0.4-1.5 s; the dropdown never waits for them. After the first open they are in the thumbnail cache. Scrolling over files that have thumbnails costs one 60-100 ms step at most.

Root causes, each shown by timestamps around the calls (`GdkPixbuf.Pixbuf.get_file_info` took 2453 of the 2542 ms the panel needed for 60 pictures):

1. For every picture the panel asked gdk-pixbuf for the size of the **file itself** on the main loop: 20-40 ms per 2560x1440 PNG or 12 MP JPEG (gdk-pixbuf 2.44 loads through a sandboxed loader). 150 screenshots stalled the shell for 3.3 s.
2. It built the cell of **every** file (up to 200) before the first frame.
3. The thumbnail lookup knew only the `large` and `normal` cache folders (GNOME writes `x-large` on a 4K screen) and then decoded the whole screenshot.
4. Listing a folder was a synchronous `enumerate_children`/`next_file` loop plus an icon-theme lookup per file, on every change of the folder (379 ms for 1200 files).

What happens now:

| Concern | Where |
|---|---|
| The folder is listed in chunks without blocking the loop, newer listing cancels the older; a file's icon is looked up once per kind; the entry carries GIO's `thumbnail::path` (a current thumbnail, any size folder) | `stackFolder.js`, `services.js` (`checkFolderStack`) |
| Only the cells near the scroll window exist; the rest of the files are rectangles | `stackContent.js`, `stackLayout.js` (`visibleSlice`) |
| A picture with no thumbnail is made by another process (`apps/thumbnailer.js`, freedesktop cache, two workers, three files per run, what the open dropdown shows first, the first 40 files of a stack are made ahead after the folder is listed) and replaces the type icon when it is ready; nothing is decoded on the main loop | `stackThumbs.js`, `thumbQueue.js` |
| The fan uses the same pictures (it also asked for the file's size synchronously) | `dockItemMenu.js` |
| The model is kept between opens and relisted when the folder changes (file monitor, debounced) | `services.js` (`_watchStack`), unchanged |

Up to 1000 files of a stack are listed (it was 200); opening costs the same for ten files and for a thousand.

## Folders inside a Grid dropdown

A sub-folder cell of a Grid shows the folder as a pile of its newest items (up to three, drawn by the same renderer as the dock's piles) with the number of items inside in its corner (`99+` above 99; an empty folder keeps the plain folder icon and says `0`). A click goes into the folder: the title becomes its name, a back button appears at the left of the header, Backspace and Alt+Left go back, and *Open in Files* opens the folder the dropdown is in itself, not its parent with the folder selected. A sub-folder that cannot be listed (no permission) still opens in Files. Esc leaves the dropdown, not the folder level. The List and the Fan do not walk into folders (a folder there opens in Files); expanding a List row in place is ticketed separately.

| Concern | Where |
|---|---|
| The levels of the dropdown as an immutable path stack (`enter`, `back`; a path already on the way jumps back to that level), the count badge text, which key presses go back, the explorer command that opens a folder | `stackNav.js` (pure) |
| The listing of every open level, kept so Back is instant; a newer click or Back wins over work still running; a symlink that leads back up is told from the folders on the way by device and inode (read asynchronously) and jumps back to that level; the levels are not re-read while the dropdown is open | `stackNavigator.js` |
| Item count and newest items of each sub-folder: names, hidden flags, types and dates only, read until 100 visible entries are seen (at most 5000 entries of any kind), three folders at a time, a folder read once per dropdown | `stackFolderPeek.js` |
| The queue both of those share: bounded, one run per key, and a cell that is destroyed (scrolled far away, the level left) withdraws its question so a job nobody waits for is dropped before it starts | `stackJobQueue.js` |
| The pile pictures: `apps/stack-pile.js`, two processes at a time, one picture per folder per dropdown, killed when the dropdown closes; the plain icon shows until a picture arrives | `stackFolderPile.js`, `stackPile.js` (`pileCommand`) |
| Which cell a point is on and the sub-folder under it (what dropping into a sub-folder cell needs) | `stackHit.js` (`cellAt`, `folderAt`) |
| Opening costs the same for ten sub-folders and for a hundred: only the cells near the window exist, counts and piles fill in a few at a time | `stackContent.js`, `stackPanel.js` |

## Rubber band in the Grid

Pressing on the empty background of the Grid (a batch header, the unused end of a row) and dragging draws a band; the cells it touches are selected, with Ctrl they are added to the selection the press found, shrinking the band gives cells back, Escape puts the selection back, and a band held at the top or bottom edge of the view scrolls it. A press on a cell is not a band (it is the cell's click and, once the drag-out lands, its file drag); a click on the background changes nothing.

| Concern | Where |
|---|---|
| The rectangle, which cells it touches (a binary search on the layout, so a thousand files cost what ten do), the selection it gives, the edge scroll speed | `stackRubberBand.js` (pure) |
| The press, the pointer followed through the panel's capture phase, the band actor, Escape | `stackBand.js`, `stackContent.js` (`layoutPoint`, `scrollBy`, `setBand`) |

## Testing

- Pure rules: `tests/stack_*_check.js`, `tests/thumb_queue_check.js` (run by `make test`): batches, the grid's rectangles, which cells are on screen, the thumbnail queue, the listing of a real folder (`stackFolder.js`).
- Real input: `tools/stacks-shell.sh` boots a nested headless shell on a scratch data dir, clicks the stack items and the entries of their dropdowns with a virtual pointer (a stub `xdg-open` and stub app launchers prove the click arrived), checks the batch headers, the group's order and the single separator, and saves screenshots to `stacks-out/shots`.
- `D2DA_STACKS_BIG=1 D2DA_STACKS_SCENARIO=stackopen tools/stacks-shell.sh` times the opening (click to first frame, click to all pictures, longest main-loop stall) on Downloads and Screenshots with a fixture of hundreds of files and real full-size PNGs (`tools/stacks-fixture.py`); `D2DA_STACKS_POSITION` (0 bottom, 1 left, 2 right, 3 top) and `D2DA_STACKS_MONITOR` (WxH) vary the dock and the screen.
- `D2DA_STACKS_SCENARIO=stackint-nav,stackint-band,stackint-piles tools/stacks-shell.sh` drives the folder levels, the rubber band and the sub-folder piles with the real pointer and keyboard (virtual devices): the badges, the title and the back button, Backspace, Alt+Left, Esc, Open in Files through a stub `nautilus`, the band's cells worked out by hand, a band held at the edge, and a hundred sub-folders opening within the grid-speed budget; screenshots land in `stacks-out/shots`.
