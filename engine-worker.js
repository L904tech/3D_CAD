// 3D_CAD engine worker: runs the SolidCraft engine off the main thread, so the headset keeps
// drawing smoothly while a part rebuilds.
//
// Messages in:  {type:'open', id, text, name}         a SolidCraft design file or a command script
//               {type:'new', id}                      an empty design
//               {type:'set', id, name, expression}    change one parameter, e.g. "2.5 mm"
//               {type:'tool', id, tool, picks, values} add a feature (see addFeature)
//               {type:'delete'|'suppress', id, feature}
//               {type:'undo'|'redo', id}
//               {type:'save', id}                     -> {type:'saved', text}
//               {type:'stl', id}                      -> {type:'stl', stl}  (binary STL, all bodies)
// Messages out: progress, ready, model, saved, stl, error, busy
//
// Every size a tool makes becomes a named user parameter (box1_length, hole1_d …), so it can be
// typed again later on the keypad, and the design opens in SolidCraft with the same names.
import init, { CadCore } from './pkg/cadxr_core.js';

let core = null;
const queue = [];
let busy = false;
let designName = 'design';
// Undo works in whole user actions: `levels` holds the engine's undo count after each action
// (the first entry is the state after opening), `redone` the counts that Redo can go back to.
let levels = [0], redone = [];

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
const inspect = () => JSON.parse(core.inspect());
const undoCount = () => inspect().undo || 0;
const clean = e => String(e && e.message || e).replace(/^Error: /, '').replace(/^invalid (input|parameters)[^:]*: /, '');

function allParams() {
  const list = exec('parameters.list').parameters || [];
  return list.map(p => ({
    name: p.name, expression: p.expression, value: p.display_value ?? p.value, unit: p.unit || '', comment: p.comment || '',
    error: p.error, source: p.source, feature: p.feature || '', input: p.input || '',
  }));
}
const userParams = () => allParams().filter(p => p.source === 'user');

function problems(info) {
  const out = [];
  for (const t of info.timeline || []) if (t.error && !t.suppressed && !t.rolled_back) out.push(`${t.name}: ${t.error}`);
  return out;
}

function fresh(text, name) {
  const next = new CadCore();
  if (text == null) {
    core.free(); core = next;
    designName = name || 'New part';
  } else {
    const data = JSON.parse(text);
    if (Array.isArray(data.commands)) {
      // a command script, the format of SolidCraft's examples/*.json
      const old = core; core = next;
      try { core.run_script(JSON.stringify(data)); } catch (e) { core.free(); core = old; throw e; }
      old.free();
    } else if (data.format || data.features) {
      // a SolidCraft design file
      try { next.load_design_json(text); } catch (e) { next.free(); throw e; }
      core.free(); core = next;
    } else {
      next.free();
      throw new Error('not a SolidCraft design file or command script');
    }
    designName = (data.name && data.name !== 'Untitled' ? data.name : name || 'design').replace(/\.json$/i, '');
  }
  levels = [undoCount()]; redone = [];
}

// Undo the engine back to `count` (used to take back a half-built tool).
function rollBack(count) {
  for (let i = 0; i < 200 && undoCount() > count; i++) exec('edit.undo');
}
function done() { levels.push(undoCount()); redone = []; }

function set(name, expression) {
  const before = allParams().find(p => p.name === name);
  if (!before) throw new Error(`no parameter called ${name}`);
  const start = undoCount();
  let r;
  try { r = exec('parameters.change', { name, expression }); }
  catch (e) { throw new Error(`${label(before)} = ${expression}: ${clean(e)}`); }
  const info = inspect();
  const text = e => typeof e === 'string' ? e : e && (e.message || e.error) || JSON.stringify(e);
  const bad = [...(r.errors || []).map(text), ...problems(info)].map(clean);
  if (bad.length || !(info.bodies || []).length) {
    // the part can't be built at that size: put the old value back
    rollBack(start);
    throw new Error(`${label(before)} = ${expression} won't build (${bad[0] || 'no solid left'}). Kept ${before.expression}.`);
  }
  done();
}
const label = p => p.feature ? `${p.feature} ${p.input}` : p.name;

// ---------------- tools ----------------
// A name like box1, box2 … not yet used by any parameter.
function tag(base) {
  const taken = new Set(userParams().map(p => p.name.split('_')[0]));
  for (let n = 1; ; n++) if (!taken.has(base + n)) return base + n;
}
const mm = v => {
  const s = String(v).trim();
  if (!s) throw new Error('a value is missing');
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s) ? `${s} mm` : s;
};
function param(name, value) { exec('parameters.add', { name, expression: mm(value) }); return name; }
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

// A sketch on the picked face, with the picked point in the sketch's own x, y.
function faceSketch(face, name) {
  exec('sketch.create', { plane: { face: face.point }, name });
  const sk = exec('sketch.inspect');
  const { origin, x_dir, y_dir } = sk.plane;
  const d = sub(face.point, origin);
  return [dot(d, x_dir), dot(d, y_dir)];
}

function rectangle(face, t, length, width, sketchName) {
  const [u, v] = faceSketch(face, sketchName);
  const r = exec('sketch.rectangle.center', { center: [u, v], corner: [u + (Number(length) / 2 || 5), v + (Number(width) / 2 || 5)], connect: false });
  exec('sketch.dimension', { entities: [r.sides.bottom], type: 'length', value: `${t}_length = ${mm(length)}` });
  exec('sketch.dimension', { entities: [r.sides.left], type: 'length', value: `${t}_width = ${mm(width)}` });
  // pin the centre, so a new size grows evenly round the point you picked
  const centre = exec('sketch.inspect').points.find(p => r.created.points.includes(p.id) && near(p.at, [u, v]));
  if (centre) exec('sketch.constraint.fix', { entity: centre.id, fixed: true });
  exec('sketch.finish');
  return Object.values(r.sides);
}

function circle(face, t, diameter, sketchName) {
  const [u, v] = faceSketch(face, sketchName);
  const c = exec('sketch.circle.center', { center: [u, v], diameter: Number(diameter) || 5, connect: false });
  exec('sketch.dimension', { entities: [c.curves[0]], type: 'diameter', value: `${t}_d = ${mm(diameter)}` });
  exec('sketch.constraint.fix', { entity: `${c.curves[0]}.center`, fixed: true });
  exec('sketch.finish');
  return c.curves;
}

const through = v => { const s = String(v ?? '').trim(); return !s || /^(0+\.?0*|through)$/i.test(s); };

function addFeature(tool, picks, v) {
  const face = picks.find(p => p.kind === 'face');
  const faces = picks.filter(p => p.kind === 'face').map(p => p.point);
  const edges = picks.filter(p => p.kind === 'edge').map(p => p.point);
  const need = (what, ok) => { if (!ok) throw new Error(`pick ${what} first`); };
  let t;
  switch (tool) {
    case 'box': {
      t = tag('box');
      if (!face) {
        const [l, w, h] = [param(`${t}_length`, v.length), param(`${t}_width`, v.width), param(`${t}_height`, v.height)];
        // centred on the origin, standing on the grid
        exec('solid.box', { length: l, width: w, height: h, center: [0, 0, `${h}/2`], name: t, body_name: 'Part' });
      } else {
        const curves = rectangle(face, t, v.length, v.width, `${t} sketch`);
        exec('solid.extrude', { distance: param(`${t}_height`, v.height), direction: 'positive', operation: 'join', profiles: [{ curves }], name: t });
      }
      break;
    }
    case 'cylinder': {
      t = tag('cyl');
      if (!face) {
        const [d, h] = [param(`${t}_d`, v.diameter), param(`${t}_height`, v.height)];
        exec('solid.cylinder', { diameter: d, height: h, base: [0, 0, 0], name: t, body_name: 'Part' });
      } else {
        const curves = circle(face, t, v.diameter, `${t} sketch`);
        exec('solid.extrude', { distance: param(`${t}_height`, v.height), direction: 'positive', operation: 'join', profiles: [{ curves }], name: t });
      }
      break;
    }
    case 'pocket': case 'roundcut': {
      need('a flat face', face);
      t = tag(tool === 'pocket' ? 'pocket' : 'cut');
      const curves = tool === 'pocket' ? rectangle(face, t, v.length, v.width, `${t} sketch`) : circle(face, t, v.diameter, `${t} sketch`);
      const extent = through(v.depth) ? { through_all: true } : { distance: param(`${t}_depth`, v.depth) };
      exec('solid.extrude', { ...extent, direction: 'negative', operation: 'cut', profiles: [{ curves }], name: t });
      break;
    }
    case 'hole': {
      need('a point on a face', face);
      t = tag('hole');
      const p = { position: face.point, diameter: param(`${t}_d`, v.diameter), name: t };
      if (!through(v.depth)) p.depth = param(`${t}_depth`, v.depth);
      exec('solid.hole', p);
      break;
    }
    case 'shell': {
      need('the face(s) to leave open', faces.length);
      t = tag('shell');
      exec('solid.shell', { faces, thickness: param(`${t}_wall`, v.wall), name: t });
      break;
    }
    case 'fillet': case 'chamfer': {
      need('one or more edges', edges.length);
      t = tag(tool);
      if (tool === 'fillet') exec('solid.fillet', { edges, radius: param(`${t}_r`, v.radius), name: t });
      else exec('solid.chamfer', { edges, distance: param(`${t}_size`, v.size), name: t });
      break;
    }
    default: throw new Error(`unknown tool ${tool}`);
  }
  return t;
}

function tool(job) {
  const start = undoCount();
  let t;
  try {
    t = addFeature(job.tool, job.picks || [], job.values || {});
    const info = inspect();
    const bad = problems(info);
    if (bad.length) throw new Error(bad[0]);
    if (!(info.bodies || []).length) throw new Error('no solid left');
  } catch (e) {
    rollBack(start);
    throw new Error(`${job.tool}: ${clean(e)}`);
  }
  done();
  return t;
}

function featureOp(type, feature) {
  const start = undoCount();
  try {
    if (type === 'delete') {
      const names = new Set((inspect().timeline || []).map(t => t.name));
      const features = [feature, `${feature} sketch`].filter(n => names.has(n));
      exec('timeline.delete', { features });
      // the sizes the tool made go too, when nothing else uses them
      for (const p of userParams()) if (p.name.startsWith(feature + '_')) { try { exec('parameters.delete', { name: p.name }); } catch {} }
    }
    else exec('timeline.suppress', { feature });
  } catch (e) { rollBack(start); throw new Error(`${type} ${feature}: ${clean(e)}`); }
  done();
}

function undoRedo(type) {
  const now = undoCount();
  if (type === 'undo') {
    if (levels.length < 2) throw new Error('nothing to undo');
    const top = levels.pop();
    const target = levels[levels.length - 1];
    for (let i = 0; i < 200 && undoCount() > target; i++) exec('edit.undo');
    redone.push(top);
  } else {
    if (!redone.length) throw new Error('nothing to redo');
    const target = redone.pop();
    for (let i = 0; i < 200 && undoCount() < target; i++) { if (!(inspect().redo > 0)) break; exec('edit.redo'); }
    levels.push(undoCount());
  }
  if (undoCount() === now) throw new Error(`nothing to ${type}`);
}

// A light mesh for the view, straight from the engine (much quicker than going through STL).
// Falls back to the STL exporter for a body too big for model.mesh.
function viewMesh(body) {
  try {
    const m = exec('model.mesh', { body, tolerance: 0.08 });
    const positions = new Float32Array(m.positions.length * 3);
    m.positions.forEach((p, i) => positions.set(p, i * 3));
    const index = new Uint32Array(m.triangles.length * 3);
    m.triangles.forEach((t, i) => index.set(t, i * 3));
    return { body, positions, index };
  } catch (e) {
    return { body, ...stlMesh() };
  }
}
let stlCache = null;
function stlMesh() {
  if (stlCache) return stlCache;
  const b = core.stl(), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint32(80, true), positions = new Float32Array(n * 9), index = new Uint32Array(n * 3);
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) positions[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
  for (let i = 0; i < n * 3; i++) index[i] = i;
  // the STL holds every body: show it once, as the first body's mesh
  return (stlCache = { positions, index, all: true });
}

function model(id, rebuild, extra = {}) {
  stlCache = null;
  const info = inspect();
  const bodies = (info.bodies || []).filter(b => b.visible !== false).map(b => ({ name: b.name, bbox: b.bbox, volume: b.volume_mm3 }));
  let mesh = 0;
  const t1 = performance.now();
  const meshes = bodies.map(b => viewMesh(b.name));
  mesh = performance.now() - t1;
  const timeline = (info.timeline || []).map(t => ({ id: t.id, name: t.name, type: String(t.type || '').replace(/Feature$/, ''),
    error: t.error || null, warning: t.warning || null, suppressed: !!t.suppressed }));
  postMessage({ type: 'model', id, name: designName, params: userParams(), all: allParams(), bodies, timeline, problems: problems(info),
                undo: levels.length - 1, redo: redone.length, rebuild, mesh, meshes, ...extra },
              meshes.flatMap(m => [m.positions.buffer, m.index.buffer]));
}

function pump() {
  if (busy || !core || !queue.length) return;
  busy = true;
  const job = queue.shift();
  const t0 = performance.now();
  let changed = false, extra = {};
  try {
    if (job.type === 'open') { fresh(job.text, job.name); changed = true; extra.opened = true; }
    else if (job.type === 'new') { fresh(null, job.name); changed = true; extra.opened = true; }
    else if (job.type === 'set') { set(job.name, job.expression); changed = true; }
    else if (job.type === 'tool') { extra.added = tool(job); changed = true; }
    else if (job.type === 'delete' || job.type === 'suppress') { featureOp(job.type, job.feature); changed = true; }
    else if (job.type === 'undo' || job.type === 'redo') { undoRedo(job.type); changed = true; }
    else if (job.type === 'save') postMessage({ type: 'saved', id: job.id, name: designName, text: core.design_json() });
    else if (job.type === 'stl') { const stl = core.stl(); postMessage({ type: 'stl', id: job.id, name: designName, stl }, [stl.buffer]); }
  } catch (e) {
    postMessage({ type: 'error', id: job.id, job: job.type, message: clean(e) });
  }
  // Mesh only when nothing else that changes the part is waiting, so fast typing doesn't pile up.
  const more = queue.some(j => j.type !== 'save' && j.type !== 'stl');
  if (changed && !more) {
    try { model(job.id, performance.now() - t0, extra); }
    catch (e) { postMessage({ type: 'error', id: job.id, message: 'mesh: ' + clean(e) }); }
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
  if (data.type === 'open' || data.type === 'new') queue.length = 0; // a new design makes pending edits moot
  queue.push(data);
  pump();
};

load().then(ms => { postMessage({ type: 'ready', loadMs: ms }); pump(); })
      .catch(e => postMessage({ type: 'error', message: 'engine: ' + e }));
