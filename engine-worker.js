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
//               {type:'face', id, point}              -> {type:'face', origin, x_dir, y_dir, normal, outline, bounds, at}
//               {type:'facefor', id, feature}         -> the same, for the face a placed feature sits on
//               {type:'edit', id, feature, tool, values, picks}  change a placed feature (one undo step)
// Messages out: progress, ready, model, saved, stl, face, error, busy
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
function param(name, value, comment) { exec('parameters.add', { name, expression: mm(value), ...(comment ? { comment } : {}) }); return name; }
// The x parameter of a placed feature remembers the face it was put on, so it can be edited later.
const faceNote = (p, n) => `face ${p.map(r3).join(',')} n ${n.map(r3).join(',')}`;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const num = v => { const n = Number(String(v).trim().replace(/\s*mm$/, '')); return Number.isFinite(n) ? n : NaN; };
const r3 = x => Math.round(x * 1000) / 1000;
const lin = (base, terms) => {   // "base mm + k*param …", leaving out zero terms
  let s = `${r3(base)} mm`;
  for (const [k, p] of terms) if (Math.abs(k) > 1e-9) s += ` ${k < 0 ? '-' : '+'} ${Math.abs(k) === 1 ? '' : r3(Math.abs(k)) + '*'}${p}`;
  return s;
};

// Open a sketch on the face at `point` and describe the face in the sketch's x, y:
// frame, outline (as polylines) and the outline's extent. The sketch stays open.
function openFaceSketch(point, name) {
  try { exec('sketch.create', { plane: { face: point }, name }); }
  catch (e) { throw new Error(/plan|flat/i.test(clean(e)) ? 'pick a flat face' : clean(e)); }
  const sk = exec('sketch.inspect');
  const { origin, x_dir, y_dir } = sk.plane;
  const outline = [];
  for (const c of sk.curves || []) {
    if (!c.link || c.construction) continue;
    if (c.type === 'line') outline.push([c.start_at, c.end_at]);
    else if (c.center_at && c.radius) {
      const [cx, cy] = c.center_at, r = c.radius;
      let a0 = 0, a1 = 2 * Math.PI;
      if (c.start_at && c.end_at) {
        a0 = Math.atan2(c.start_at[1] - cy, c.start_at[0] - cx); a1 = Math.atan2(c.end_at[1] - cy, c.end_at[0] - cx);
        if (a1 <= a0) a1 += 2 * Math.PI;
      }
      const n = Math.max(8, Math.ceil((a1 - a0) / (Math.PI / 24))), pts = [];
      for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
      outline.push(pts);
    } else if (c.start_at && c.end_at) outline.push([c.start_at, c.end_at]);
  }
  const all = outline.flat();
  const bounds = all.length ? [Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[1]))] : [-50, 50, -50, 50];
  const d = sub(point, origin);
  return { origin, x_dir, y_dir, normal: cross(x_dir, y_dir), outline, bounds: bounds.map(r3), at: [r3(dot(d, x_dir)), r3(dot(d, y_dir))] };
}

// The face a sketch tool or hole goes on, for the page to draw its grid and outline.
function faceJob(point) {
  const start = undoCount();
  try { return openFaceSketch(point, 'probe'); }
  finally { try { exec('sketch.finish'); } catch {} rollBack(start); }
}

// A shape on a face, placed by its centre's distance from the face's left and bottom edges
// (`t_x`, `t_y`, parameters, so it can be moved later), then pulled out or pushed in.
function sketchShape(tool, picks, v) {
  const face = picks.find(p => p.kind === 'face');
  if (!face) throw new Error('pick a flat face first');
  const dist = num(v.distance), thru = v.through === 'yes';
  if (!thru && !(Math.abs(dist) > 0)) throw new Error('type a height (+ adds material) or a depth (− cuts)');
  const cut = thru || dist < 0;
  const t = tag(tool === 'rect' ? (cut ? 'pocket' : 'block') : (cut ? 'cut' : 'boss'));
  const f = openFaceSketch(face.point, `${t} sketch`);
  const [u0, , v0] = f.bounds;
  const x = param(`${t}_x`, v.x, faceNote(face.point, f.normal)), y = param(`${t}_y`, v.y);
  const centre = [`${r3(u0)} mm + ${x}`, `${r3(v0)} mm + ${y}`];
  const cu = u0 + (num(v.x) || 0), cv = v0 + (num(v.y) || 0);
  let curves;
  if (tool === 'rect') {
    const r = exec('sketch.rectangle.center', { center: centre, corner: [cu + (num(v.length) / 2 || 5), cv + (num(v.width) / 2 || 5)], connect: false });
    exec('sketch.dimension', { entities: [r.sides.bottom], type: 'length', value: `${t}_length = ${mm(v.length)}` });
    exec('sketch.dimension', { entities: [r.sides.left], type: 'length', value: `${t}_width = ${mm(v.width)}` });
    curves = Object.values(r.sides);
  } else {
    const c = exec('sketch.circle.center', { center: centre, diameter: num(v.diameter) || 5, connect: false });
    exec('sketch.dimension', { entities: [c.curves[0]], type: 'diameter', value: `${t}_d = ${mm(v.diameter)}` });
    curves = c.curves;
  }
  exec('sketch.finish');
  const extent = thru ? { through_all: true } : { distance: param(cut ? `${t}_depth` : `${t}_height`, String(Math.abs(dist))) };
  exec('solid.extrude', { ...extent, direction: cut ? 'negative' : 'positive', operation: cut ? 'cut' : 'join', profiles: [{ curves }], name: t });
  return t;
}

// A hole placed the same way: hole_x, hole_y from the face's left and bottom edges.
function hole(picks, v) {
  const face = picks.find(p => p.kind === 'face');
  if (!face) throw new Error('pick a flat face first');
  const start = undoCount();
  let f;
  try { f = openFaceSketch(face.point, 'probe'); } finally { try { exec('sketch.finish'); } catch {} rollBack(start); }
  const t = tag('hole');
  const x = param(`${t}_x`, v.x, faceNote(face.point, f.normal)), y = param(`${t}_y`, v.y);
  const [u0, , v0] = f.bounds;
  const position = [0, 1, 2].map(i => lin(f.origin[i] + f.x_dir[i] * u0 + f.y_dir[i] * v0, [[f.x_dir[i], x], [f.y_dir[i], y]]));
  const p = { position, diameter: param(`${t}_d`, v.diameter), direction: f.normal.map(n => -r3(n)), name: t };
  if (v.through !== 'yes' && num(v.depth) > 0) p.depth = param(`${t}_depth`, v.depth);
  exec('solid.hole', p);
  return t;
}

// Where a new standalone part goes: on the grid, beside anything already there.
function besideX() {
  const bodies = inspect().bodies || [];
  return bodies.length ? Math.max(...bodies.map(b => b.bbox.max[0])) + 10 : null;
}

function addFeature(tool, picks, v) {
  const faces = picks.filter(p => p.kind === 'face').map(p => p.point);
  const edges = picks.filter(p => p.kind === 'edge').map(p => p.point);
  const need = (what, ok) => { if (!ok) throw new Error(`pick ${what} first`); };
  let t;
  switch (tool) {
    case 'box': {
      t = tag('box');
      const [l, w, h] = [param(`${t}_length`, v.length), param(`${t}_width`, v.width), param(`${t}_height`, v.height)];
      const bx = besideX();
      exec('solid.box', { length: l, width: w, height: h, center: [bx === null ? 0 : `${r3(bx)} mm + ${l}/2`, 0, `${h}/2`], name: t });
      break;
    }
    case 'cylinder': {
      t = tag('cyl');
      const [d, h] = [param(`${t}_d`, v.diameter), param(`${t}_height`, v.height)];
      const bx = besideX();
      exec('solid.cylinder', { diameter: d, height: h, base: [bx === null ? 0 : `${r3(bx)} mm + ${d}/2`, 0, 0], name: t });
      break;
    }
    case 'rect': case 'circle': t = sketchShape(tool, picks, v); break;
    case 'hole': t = hole(picks, v); break;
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

// The face a placed feature sits on: from its note, or else a point just inside a corner of its sketch's face.
// The point you first picked may now be inside the hole or pocket, so look around it on the face.
function faceOf(feature) {
  const note = (userParams().find(p => p.name === `${feature}_x`) || {}).comment || '';
  const m = note.match(/^face (\S+) n (\S+)$/);
  if (m) {
    const p = m[1].split(',').map(Number), n = m[2].split(',').map(Number);
    const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = cross(n, a), l1 = Math.hypot(...e1); e1.forEach((x, i) => e1[i] = x / l1);
    const e2 = cross(n, e1);
    const tries = [p];
    for (const r of [3, 6, 10, 16, 25, 40]) for (let k = 0; k < 8; k++) {
      const c = Math.cos(k * Math.PI / 4) * r, d = Math.sin(k * Math.PI / 4) * r;
      tries.push([0, 1, 2].map(i => p[i] + e1[i] * c + e2[i] * d));
    }
    for (const q of tries) {
      try { const f = faceJob(q); if (dot(f.normal, n) > 0.999) return q; } catch {}
    }
  }
  try {
    const sk = exec('sketch.inspect', { sketch: `${feature} sketch` });
    const pts = (sk.curves || []).filter(c => c.link && c.start_at).flatMap(c => [c.start_at, c.end_at]);
    if (pts.length) {
      const u0 = Math.min(...pts.map(p => p[0])), v0 = Math.min(...pts.map(p => p[1]));
      const { origin: o, x_dir: X, y_dir: Y } = sk.plane;
      return [0, 1, 2].map(i => o[i] + X[i] * (u0 + 0.5) + Y[i] * (v0 + 0.5));
    }
  } catch {}
  throw new Error(`can't find the face ${feature} is on; change its values by typing instead`);
}

// Change a placed feature. Same kind (cut stays a cut, add stays an add): just new values.
// A different kind: the old one is replaced. Either way it is one undo step.
function edit(job) {
  const t = job.feature, v = job.values || {}, start = undoCount();
  const has = n => userParams().some(p => p.name === `${t}_${n}`);
  try {
    const wasCut = has('depth') || (!has('height') && !t.startsWith('hole')), isHole = t.startsWith('hole');
    const thru = v.through === 'yes', dist = num(v.distance);
    const nowCut = isHole || thru || dist < 0;
    // moved to another face, or changed between cut and add: replace it
    const sameKind = !job.newFace && (isHole ? has('depth') === (!thru && num(v.depth) > 0) : wasCut === nowCut && has('depth') === (nowCut && !thru));
    if (sameKind) {
      const changes = [['x', v.x], ['y', v.y], ['length', v.length], ['width', v.width], ['d', v.diameter],
                       ['depth', isHole ? v.depth : Math.abs(dist)], ['height', Math.abs(dist)]];
      for (const [k, val] of changes) {
        if (val === undefined || !has(k)) continue;
        const cur = userParams().find(p => p.name === `${t}_${k}`);
        if (cur.expression === mm(val)) continue;
        try { exec('parameters.change', { name: `${t}_${k}`, expression: mm(val) }); }
        catch (e) { throw new Error(`${k} = ${val}: ${clean(e)}`); }
      }
    } else {
      const names = new Set((inspect().timeline || []).map(f => f.name));
      exec('timeline.delete', { features: [t, `${t} sketch`].filter(n => names.has(n)) });
      for (const p of userParams()) if (p.name.startsWith(t + '_')) { try { exec('parameters.delete', { name: p.name }); } catch {} }
      addFeature(job.tool, job.picks || [], v);
    }
    const info = inspect(), bad = problems(info);
    if (bad.length) throw new Error(bad[0]);
    if (!(info.bodies || []).length) throw new Error('no solid left');
  } catch (e) { rollBack(start); throw new Error(`edit ${t}: ${clean(e)}`); }
  if (undoCount() !== start) done();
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
    else if (job.type === 'edit') { extra.edited = edit(job); changed = true; }
    else if (job.type === 'facefor') {
      try { const point = faceOf(job.feature); postMessage({ type: 'face', id: job.id, point, feature: job.feature, ...faceJob(point) }); }
      catch (e) { postMessage({ type: 'face', id: job.id, feature: job.feature, error: clean(e) }); }
    }
    else if (job.type === 'delete' || job.type === 'suppress') { featureOp(job.type, job.feature); changed = true; }
    else if (job.type === 'undo' || job.type === 'redo') { undoRedo(job.type); changed = true; }
    else if (job.type === 'save') postMessage({ type: 'saved', id: job.id, auto: !!job.auto, name: designName, text: core.design_json() });
    else if (job.type === 'face') {
      try { postMessage({ type: 'face', id: job.id, point: job.point, ...faceJob(job.point) }); }
      catch (e) { postMessage({ type: 'face', id: job.id, point: job.point, error: clean(e) }); }
    }
    else if (job.type === 'stl') { const stl = core.stl(); postMessage({ type: 'stl', id: job.id, name: designName, stl }, [stl.buffer]); }
  } catch (e) {
    postMessage({ type: 'error', id: job.id, job: job.type, message: clean(e) });
  }
  // Mesh only when nothing else that changes the part is waiting, so fast typing doesn't pile up.
  const more = queue.some(j => !['save', 'stl', 'face', 'facefor'].includes(j.type));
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
