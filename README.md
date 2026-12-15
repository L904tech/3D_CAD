# 3D_CAD

A simple parametric CAD tool for WebXR (Meta Quest 3) and desktop browsers, for designing small
3D-printed parts with exact dimensions in millimetres.

It is built on the open-source SolidCraft engine (https://github.com/tangency-labs/solidcraft),
used under its MIT / Apache-2.0 licence. 3D_CAD is an independent project and is not affiliated
with or endorsed by SolidCraft. Designs use SolidCraft's design-file format, so they open in
SolidCraft with their timeline and parameters intact.

## Phase 0: engine test (this version)

`index.html` loads the engine compiled to WebAssembly, builds SolidCraft's example bracket from
12 commands, and shows it at true size. Change Width or Thickness and it rebuilds.

On the Quest 3: open the page in the Quest browser, wait for the engine to download (about 63 MB
the first time), then press **Enter VR** or **Passthrough (AR)**.

- **Trigger:** cycle the bracket width through 40, 60, 80 and 100 mm. The engine runs in a
  background worker (`engine-worker.js`), so the view never freezes while a part rebuilds.
  The four widths are pre-built after loading, so presses are instant; any other size shows a
  stretched preview at once and the exact part as soon as it is built. The label shows the
  rebuild and mesh times.
- **Grip:** grab and move the part.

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
