// 3D_CAD engine worker: runs the SolidCraft engine off the main thread, so the headset keeps
// drawing smoothly while a part rebuilds.
//
// Messages in:  {type:'open', id, text, name}         a SolidCraft design file or a command script
//               {type:'set', id, name, expression}    change one parameter, e.g. "2.5 mm"
//               {type:'undo'|'redo', id}
//               {type:'save', id}                     -> {type:'saved', text}
// Messages out: progress, ready, model, saved, error
import init, { CadCore } from './pkg/cadxr_core.js';

let core = null;
const queue = [];
let busy = false;
let designName = 'design';
let baseUndo = 0;  // undo steps that belong to opening the design, which Undo shouldn't take apart

async function load() {
  const t0 = performance.now();
  // The engine ships gzip-compressed (GitHub's file size limit); decompress it here.
  const res = await fetch(new URL('./pkg/cadxr_core.wasm.gz', import.meta.url));
  if (!res.ok) throw new Error(`engine download failed: ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 63e6;
  let got = 0, lastPct = -1;
  const counted = res.body.pipeThrough(new TransformStream({ transform(chunk, ctl) {
    got += chunk.length;
    const pct = Math.min(100, Math.floor(100 * got / total));
    if (pct !== lastPct) { lastPct = pct; postMessage({ type: 'progress', pct }); }
    ctl.enqueue(chunk);
  } }));
  const wasm = new Response(counted.pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': 'application/wasm' } });
  await init({ module_or_path: wasm });
  core = new CadCore();
  return performance.now() - t0;
}

const exec = (cmd, params = {}) => JSON.parse(core.execute(cmd, JSON.stringify(params)));

function userParams() {
  const list = exec('parameters.list').parameters || [];
  return list.filter(p => p.source === 'user').map(p => ({
    name: p.name, expression: p.expression, value: p.display_value ?? p.value, unit: p.unit || '', comment: p.comment || '', error: p.error,
  }));
}

function problems(info) {
  const out = [];
  for (const t of info.timeline || []) if (t.error && !t.suppressed && !t.rolled_back) out.push(`${t.name}: ${t.error}`);
  return out;
}

function open(text, name) {
  const data = JSON.parse(text);
  const fresh = new CadCore();
  if (Array.isArray(data.commands)) {
    // a command script, the format of SolidCraft's examples/*.json
    const old = core; core = fresh;
    try { core.run_script(JSON.stringify(data)); } catch (e) { core.free(); core = old; throw e; }
    old.free();
  } else if (data.format || data.features) {
    // a SolidCraft design file
    try { fresh.load_design_json(text); } catch (e) { fresh.free(); throw e; }
    core.free(); core = fresh;
  } else {
    fresh.free();
    throw new Error('not a SolidCraft design file or command script');
  }
  baseUndo = JSON.parse(core.inspect()).undo || 0;
  designName = (data.name && data.name !== 'Untitled' ? data.name : name || 'design').replace(/\.json$/i, '');
}

function set(name, expression) {
  const before = userParams().find(p => p.name === name);
  if (!before) throw new Error(`no parameter called ${name}`);
  let r;
  try { r = exec('parameters.change', { name, expression }); }
  catch (e) { throw new Error(`${name} = ${expression}: ${String(e).replace(/^Error: /, '')}`); }
  const info = JSON.parse(core.inspect());
  const text = e => typeof e === 'string' ? e : e && (e.message || e.error) || JSON.stringify(e);
  const bad = [...(r.errors || []).map(text), ...problems(info)].map(m => m.replace(/^invalid input: /, ''));
  if (bad.length || !(info.bodies || []).length) {
    // the part can't be built at that size: put the old value back
    exec('parameters.change', { name, expression: before.expression });
    throw new Error(`${name} = ${expression} won't build (${bad[0] || 'no solid left'}). Kept ${before.expression}.`);
  }
}

function model(id, rebuild) {
  const t1 = performance.now();
  const stl = core.stl();
  const mesh = performance.now() - t1;
  const info = JSON.parse(core.inspect());
  const bodies = (info.bodies || []).filter(b => b.visible !== false).map(b => ({ name: b.name, bbox: b.bbox, volume: b.volume_mm3 }));
  postMessage({ type: 'model', id, name: designName, params: userParams(), bodies, problems: problems(info),
                undo: Math.max(0, (info.undo || 0) - baseUndo), redo: info.redo || 0, rebuild, mesh, stl }, [stl.buffer]);
}

function pump() {
  if (busy || !core || !queue.length) return;
  busy = true;
  const job = queue.shift();
  const t0 = performance.now();
  let changed = false;
  try {
    if (job.type === 'open') { open(job.text, job.name); changed = true; }
    else if (job.type === 'set') { set(job.name, job.expression); changed = true; }
    else if (job.type === 'undo' || job.type === 'redo') {
      if (job.type === 'undo' && (JSON.parse(core.inspect()).undo || 0) <= baseUndo) throw new Error('nothing to undo');
      exec(`edit.${job.type}`); changed = true;
    }
    else if (job.type === 'save') postMessage({ type: 'saved', id: job.id, name: designName, text: core.design_json() });
  } catch (e) {
    postMessage({ type: 'error', id: job.id, job: job.type, message: String(e.message || e).replace(/^Error: /, '') });
  }
  // Mesh only when nothing else that changes the part is waiting, so fast typing doesn't pile up.
  const more = queue.some(j => j.type !== 'save');
  if (changed && !more) {
    try { model(job.id, performance.now() - t0); }
    catch (e) { postMessage({ type: 'error', id: job.id, message: 'mesh: ' + String(e.message || e) }); }
  } else if (changed) postMessage({ type: 'busy', pending: queue.length });
  busy = false;
  setTimeout(pump, 0); // let newer messages arrive before choosing the next job
}

onmessage = ({ data }) => {
  if (data.type === 'set') {
    // a newer value for the same parameter replaces one still waiting
    const i = queue.findIndex(j => j.type === 'set' && j.name === data.name);
    if (i >= 0) queue.splice(i, 1);
  }
  if (data.type === 'open') queue.length = 0; // a new design makes pending edits moot
  queue.push(data);
  pump();
};

load().then(ms => { postMessage({ type: 'ready', loadMs: ms }); pump(); })
      .catch(e => postMessage({ type: 'error', message: 'engine: ' + e }));
