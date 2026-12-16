# 3D_CAD

A simple parametric CAD tool for WebXR (Meta Quest 3) and desktop browsers, for designing small
3D-printed parts with exact dimensions in millimetres.

It is built on the open-source SolidCraft engine (https://github.com/tangency-labs/solidcraft),
used under its MIT / Apache-2.0 licence. 3D_CAD is an independent project and is not affiliated
with or endorsed by SolidCraft. Designs use SolidCraft's design-file format, so they open in
SolidCraft with their timeline and parameters intact.

## Phase 3: print workflow (this version)

The wrist keypad now has five pages: **Sizes**, **Tools**, **Timeline**, **Print** and **Files**.

**Saving and coming back**
- **Save** (keypad, or **Save design** on a PC) keeps the design in the browser under **My designs**.
  A design still called "New part" gets a name like "Part 1"; rename it in the name box on a PC.
  Saving again under the same name replaces the earlier copy.
- **Files → My designs** lists them with the date. Choose one, then **Open** or **Delete** (Delete
  needs a second press). Opening asks for a second press if the design you have open has changes
  that aren't saved. **Download** saves the SolidCraft design file (.json) to Downloads for your PC.
- The page still autosaves after every change and carries on from there next time.

**Templates** (Files → Templates, or "New from a template…" on a PC), each with named sizes to type:
enclosure with a push-on lid (0.2 mm gap), L-bracket with M3 holes, standoffs for M2, M2.5 and M3
screws to tap into, a PCB mount plate with four M3 standoffs at your board's hole spacing, and a
cable clip with a screw tab. M3 clearance holes are 3.2 mm.

**Point to select:** with no tool chosen, point at a hole, pocket or added shape and pull the
trigger (or click it on a PC). It opens for editing on its face, as Timeline → Edit does.

**Print page**
- **Bed width, depth, max height and nozzle**: type them once; they're kept in the browser.
- **Check**: does it fit the bed; thinnest wall (flagged under twice the nozzle); holes under 2 mm
  (they may close up); and overhangs over 45° that may need support.
- **Lay flat**: then point at the face that should sit on the bed (a blue ring marks it). STL, 3MF
  and the checks then use the part turned onto that face. Press it again to clear it.
- **STL** and **3MF** download the part, named with its size.
- **Snapshot** (Print and Files pages, and the main row) downloads a clean picture of the part on a
  plain background with its name and size.

## Phase 2: modelling

Open the page, wait for the engine to download (about 63 MB the first time; the browser keeps it
after that), and the open-box example appears at true size. `?new` in the address starts with an
empty part instead, and `?example=bracket` opens the bracket.

**Drawing on a face, then pushing or pulling** (Rectangle, Circle, Hole)

1. Choose the tool and pick a flat face. A grid appears on that face, with the face's edges
   outlined, and the shape's outline sits where you pointed.
2. Move it: drag it on the face (mouse, or hold the trigger in VR), snapping to the grid, or type
   **From left** and **From bottom**: the distance of its centre from the face's left and bottom
   edges, shown on the face as X and Y.
   For fine positioning, the **X − / X + / Y − / Y +** buttons (on the keypad and the PC panel), the
   left thumbstick in VR, or the arrow keys on a PC move it one grid step at a time (1 mm, or
   0.5 mm with snap at 0.5). Dragging in VR is smoothed to take out hand tremble.
3. Set the size and **Pull + / push −**: a positive number pulls the shape out (adds material, shown
   green), a negative one pushes it in (cuts, shown red). **Cut right through** cuts through the
   whole part. In VR the right thumbstick up/down pulls or pushes 1 mm a step.
4. **Add**. The position is kept as parameters too (`pocket1_x`, `pocket1_y` …).

**Changing it later:** on the **Timeline** page choose the feature (e.g. `hole1`) and press **Edit**
(on a PC, the **Edit** button beside it). It goes back on its face with the grid and preview, so you
can drag or nudge it, change its sizes, turn a cut into an add, or press **Other face** to move it to
a different face, then **Update**. It's one undo step. You can also just type new values on the
Timeline or Sizes page.

**Saving:** **Save design** (on the keypad's middle row, or the PC panel) downloads a SolidCraft design
file to Downloads; open it again with **Open…** (or in SolidCraft). The page also keeps your latest
design in the browser after every change, and carries on from it next time you open the page
(`?new` or `?example=…` in the address start fresh instead).

| Tool | Pick | Sizes (mm) |
|---|---|---|
| Rectangle | a flat face | from left, from bottom, length, width, pull/push or right through |
| Circle | a flat face | from left, from bottom, diameter, pull/push or right through |
| Hole | a flat face | from left, from bottom, diameter, depth or right through |
| Box | nothing: a separate block on the grid, beside the part | length, width, height |
| Cylinder | nothing: a separate cylinder on the grid, beside the part | diameter, height |
| Shell | the face(s) to leave open | wall |
| Fillet | the edge(s) to round | radius |
| Chamfer | the edge(s) to bevel | size |

- **Snap** switches between 1 mm, 0.5 mm and off. For Shell, Fillet and Chamfer, picking a face or
  edge again takes it off the list.
- **New design** clears everything, so it needs pressing twice.
- Every size a tool makes becomes a named parameter, so you can change it later and the part
  rebuilds. If a value can't be built, the old value is put back and the reason is shown.
- **Timeline** lists the features. Choose one to change its sizes or position, switch it off and
  on (suppress), or delete it (its sketch and unused parameters go with it).
- **Undo / Redo** work in whole steps (one tool, one change).
- **Save design** writes a SolidCraft design file, which opens in SolidCraft with its timeline and
  parameters; **STL** downloads the part for your slicer, named with its size.
- You can still open or drop a SolidCraft design (`.json`) or a command script in the format of
  SolidCraft's `examples/*.json`, and add features to it.

**On a PC:** choose a tool, click the part to pick, type the sizes, then **Add** (or Enter).
A drag on the shape's face moves the shape; a drag anywhere else turns the view. Ctrl+Z / Ctrl+Shift+Z undo and redo.

**On the Quest 3** (**Enter VR** or **Passthrough (AR)**)

- The part appears about 40 cm in front of you. The size label floats above it and always faces you.
- **Wrist keypad** on your left hand, with three pages: **Sizes** (the parameters), **Tools** and
  **Timeline**. Point with the right controller and pull the trigger to press.
- With a tool chosen, point the right controller at the part: a white ring or line shows what
  you'd pick, and the trigger picks it. For Rectangle, Circle and Hole, hold the trigger on the face
  to drag the shape about. Type each size and press **Enter** (it moves on
  to the next size); Enter with nothing typed, or **Add**, builds it.
- **Zoom:** the **− / +** buttons at the top right of the keypad (×0.5 up to ×16), or hold both
  grips and pull your hands apart (bigger) or together (smaller). Sizes and the label stay in real mm;
  the label shows the zoom. On a PC, use the mouse wheel.
- **Grip** (either hand): grab the part. **Right thumbstick:** turn it. **Bring here** puts it back
  in front of you.

The engine runs in a background worker (`engine-worker.js`), so the view never freezes while a part
rebuilds. The view mesh comes straight from the engine (`model.mesh`), which is much quicker than
the STL exporter; STL is made only when you download it.

## Building the engine

`core/` holds the wrapper crate. Put it in a SolidCraft checkout as `apps/cadxr-core`
(tested at SolidCraft commit d1fa49d5, version 0.65.0), then:

```sh
cargo build -j1 -p cadxr-core --target wasm32-unknown-unknown --profile web-release
python3 core/strip_custom.py target/wasm32-unknown-unknown/web-release/cadxr_core.wasm stripped.wasm
wasm-bindgen --target web --no-typescript --out-dir pkg stripped.wasm   # wasm-bindgen-cli 0.2.129
gzip -9 -c pkg/cadxr_core.wasm > pkg/cadxr_core.wasm.gz
```

The build needs about 8 GB of memory, plus more than 10 GB for wasm-bindgen.

## Licences

The wrapper code in `core/` is MIT OR Apache-2.0. The engine in `pkg/` is built from SolidCraft.
Its licences, NOTICE and third-party licences are in `licences/solidcraft/`.
