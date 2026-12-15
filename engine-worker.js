// 3D_CAD engine worker: runs the SolidCraft engine off the main thread, so the headset keeps
// drawing smoothly while a part rebuilds. Requests are queued; urgent ones (a trigger press)
// jump ahead of background pre-builds.
import init, { CadCore } from './pkg/cadxr_core.js';

let core = null;
const urgent = [];      // user requests: only the newest matters
const background = [];  // pre-builds of likely next sizes
let busy = false;

function script(width, thickness) {
  // SolidCraft's own examples/bracket.json, driven by two parameters
  return { commands: [
    { command: 'parameters.change', params: { name: 'width', expression: `${width} mm` } },
    { command: 'parameters.change', params: { name: 'thickness', expression: `${thickness} mm` } },
    { command: 'sketch.create', params: { plane: 'XZ', name: 'Profile' } },
    { command: 'sketch.line', params: { points: [[0,0],[40,0],[40,6],[6,6],[6,30],[0,30]], closed: true, ids: ['a','b','c','d','e','f'] } },
    { command: 'sketch.finish', params: {} },
    { command: 'solid.extrude', params: { distance: 'width', direction: 'negative', body_name: 'Bracket' } },
    { command: 'solid.fillet', params: { edges: [[40, -30, -6]], radius: 2 } },
    { command: 'sketch.create', params: { plane: 'XY', name: 'Holes' } },
    { command: 'sketch.circle.center', params: { center: [25, -15], diameter: 8 } },
    { command: 'sketch.circle.center', params: { center: [25, -45], diameter: 8 } },
    { command: 'sketch.finish', params: {} },
    { command: 'solid.extrude', params: { distance: 'thickness', direction: 'negative', operation: 'cut' } },
  ] };
}

async function load() {
  const t0 = performance.now();
  // The engine ships gzip-compressed (GitHub's file size limit); decompress it here.
  const res = await fetch(new URL('./pkg/cadxr_core.wasm.gz', import.meta.url));
  if (!res.ok) throw new Error(`engine download failed: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 63e6;
  let got = 0, lastPct = -1;
  const counted = res.body.pipeThrough(new TransformStream({ transform(chunk, ctl) {
    got += chunk.length;
    const pct = Math.floor(100 * got / total);
    if (pct !== lastPct) { lastPct = pct; postMessage({ type: 'progress', pct }); }
    ctl.enqueue(chunk);
  } }));
  const wasm = new Response(counted.pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': 'application/wasm' } });
  await init({ module_or_path: wasm });
  const t1 = performance.now();
  core = new CadCore();
  return t1 - t0;
}

function build(width, thickness) {
  const t0 = performance.now();
  if (!core.__built) {
    core.run_script(JSON.stringify(script(width, thickness)));
    core.__built = true;
  } else {
    core.execute('parameters.change', JSON.stringify({ name: 'width', expression: `${width} mm` }));
    core.execute('parameters.change', JSON.stringify({ name: 'thickness', expression: `${thickness} mm` }));
  }
  const t1 = performance.now();
  const stl = core.stl();
  const t2 = performance.now();
  return { stl, rebuild: t1 - t0, mesh: t2 - t1 };
}

function pump() {
  if (busy || !core) return;
  const job = urgent.length ? urgent.pop() : background.shift();
  urgent.length = 0; // older urgent requests are superseded by the newest
  if (!job) return;
  busy = true;
  try {
    const r = build(job.width, job.thickness);
    postMessage({ type: 'built', id: job.id, width: job.width, thickness: job.thickness, urgent: job.urgent,
                  rebuild: r.rebuild, mesh: r.mesh, stl: r.stl }, [r.stl.buffer]);
  } catch (e) {
    postMessage({ type: 'error', id: job.id, message: String(e) });
  }
  busy = false;
  setTimeout(pump, 0); // let newer messages arrive before choosing the next job
}

onmessage = ({ data }) => {
  if (data.type === 'build') {
    (data.urgent ? urgent : background).push(data);
    if (data.urgent) {
      // a size the user wants now no longer needs pre-building
      for (let i = background.length - 1; i >= 0; i--)
        if (background[i].width === data.width && background[i].thickness === data.thickness) background.splice(i, 1);
    }
    pump();
  } else if (data.type === 'clear-background') {
    background.length = 0;
  }
};

load().then(ms => { postMessage({ type: 'ready', loadMs: ms }); pump(); })
      .catch(e => postMessage({ type: 'error', message: 'engine: ' + e }));
