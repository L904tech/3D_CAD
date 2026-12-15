# 3D_CAD

A simple parametric CAD tool for WebXR (Meta Quest 3) and desktop browsers, for designing small
3D-printed parts with exact dimensions in millimetres.

It is built on the open-source SolidCraft engine (https://github.com/tangency-labs/solidcraft),
used under its MIT / Apache-2.0 licence. 3D_CAD is an independent project and is not affiliated
with or endorsed by SolidCraft. Designs use SolidCraft's design-file format, so they open in
SolidCraft with their timeline and parameters intact.

## Phase 2: modelling (this version)

Open the page, wait for the engine to download (about 63 MB the first time; the browser keeps it
after that), and the open-box example appears at true size. `?new` in the address starts with an
empty part instead, and `?example=bracket` opens the bracket.

**Tools**

| Tool | Pick | Sizes (mm) |
|---|---|---|
| Box | a face to build on, or nothing for a new part on the grid | length, width, height |
| Cylinder | a face to build on, or nothing for a new part on the grid | diameter, height |
| Pocket | the centre, on a flat face | length, width, depth (0 = right through) |
| Round cut | the centre, on a flat face | diameter, depth (0 = right through) |
| Hole | where it goes, on a face | diameter, depth (0 = right through) |
| Shell | the face(s) to leave open | wall |
| Fillet | the edge(s) to round | radius |
| Chamfer | the edge(s) to bevel | size |

- Picks on faces square to an axis snap to a 1 mm grid; **Snap** switches to 0.5 mm or off.
  Picking a face or edge again takes it off the list.
- Every size a tool makes becomes a named parameter (`box1_length`, `pocket1_depth`, `hole1_d` …),
  so you can change it later and the part rebuilds. If a value can't be built, the old value is
  put back and the reason is shown.
- **Timeline** lists the features. Choose one to change its sizes, switch it off and on
  (suppress), or delete it (its sketch and unused parameters go with it).
- **Undo / Redo** work in whole steps (one tool, one change).
- **Save design** writes a SolidCraft design file, which opens in SolidCraft with its timeline and
  parameters; **STL** downloads the part for your slicer, named with its size.
- You can still open or drop a SolidCraft design (`.json`) or a command script in the format of
  SolidCraft's `examples/*.json`, and add features to it.

**On a PC:** choose a tool, click the part to pick, type the sizes, then **Add** (or Enter).
A drag still turns the view. Ctrl+Z / Ctrl+Shift+Z undo and redo.

**On the Quest 3** (**Enter VR** or **Passthrough (AR)**)

- The part appears about 40 cm in front of you. The size label floats above it and always faces you.
- **Wrist keypad** on your left hand, with three pages: **Sizes** (the parameters), **Tools** and
  **Timeline**. Point with the right controller and pull the trigger to press.
- With a tool chosen, point the right controller at the part: a white ring or line shows what
  you'd pick, and the trigger picks it (green). Type each size and press **Enter** (it moves on
  to the next size); Enter with nothing typed, or **Add**, builds it.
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
