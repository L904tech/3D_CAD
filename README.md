# 3D_CAD

A simple parametric CAD tool for WebXR (Meta Quest 3) and desktop browsers, for designing small
3D-printed parts with exact dimensions in millimetres.

It is built on the open-source SolidCraft engine (https://github.com/tangency-labs/solidcraft),
used under its MIT / Apache-2.0 licence. 3D_CAD is an independent project and is not affiliated
with or endorsed by SolidCraft. Designs use SolidCraft's design-file format, so they open in
SolidCraft with their timeline and parameters intact.

## Phase 1: viewer and millimetre keypad (this version)

Open the page, wait for the engine to download (about 63 MB the first time; the browser keeps it
after that), and a part appears at true size.

**On a PC**

- **Open design…** or drag a file onto the page: a SolidCraft design file (`.json`) or a
  command script in the format of SolidCraft's `examples/*.json`. **Examples** has a bracket and an
  open box. `?example=open-box` in the address opens that example first.
- The design's named parameters are listed. Type a value and press Enter: a plain number uses the
  parameter's unit (`2.5` means 2.5 mm), and expressions such as `width/2` work too.
- If a value can't be built (say a wall thicker than the box), the old value is put back and the
  reason is shown.
- **Undo / Redo**, **Save design** (SolidCraft design file, opens in SolidCraft with its timeline)
  and **Download STL** (named with the part's size).

**On the Quest 3** (**Enter VR** or **Passthrough (AR)**)

- The part appears about 40 cm in front of you, with its size in mm above it and a 1 cm grid.
- **Wrist keypad** on your left hand. Point with the right controller and pull the trigger to
  press: pick a parameter, type the value, press **Enter**. ▲/▼ scroll long parameter lists.
  **Bring here** puts the part back in front of you; **STL** downloads it.
- **Grip** (either hand): grab the part and hold it up against the real thing it has to fit.
- **Right thumbstick:** turn the part.

The engine runs in a background worker (`engine-worker.js`), so the view never freezes while a part
rebuilds.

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
