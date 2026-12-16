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
//               {type:'template', id, template}       a new design from templates.js
//               {type:'which', id, point}             -> {type:'which', feature}  the placed feature at a point on the part
//               {type:'check', id, bed:[x,y,z], nozzle, down?:[x,y,z]}  -> {type:'check', items:[{label, value, ok}]}
//               {type:'export', id, format:'stl'|'3mf', down?:[x,y,z]}  -> {type:'export', bytes, size}
//               {type:'rename', id, name}
// Messages out: progress, ready, model, saved, stl, face, error, busy
//
// Every size a tool makes becomes a named user parameter (box1_length, hole1_d …), so it can be
// typed again later on the keypad, and the design opens in SolidCraft with the same names.
import init, { CadCore } from './pkg/cadxr_core.js';
import { build as buildTemplate } from './templates.js';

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

// ---------------- point to select ----------------
// The placed feature (pocket, block, cut, boss or hole) at a point on the part: the point lies inside
// the feature's outline on its sketch plane and within its depth or height. The smallest one wins.
function which(point) {
  const found = [];
  const feats = new Set((inspect().timeline || []).filter(f => !f.suppressed).map(f => f.name));
  const val = n => { const q = userParams().find(p => p.name === n); return q ? num(q.value) : NaN; };
  for (const name of feats) {
    const m = /^(pocket|block|cut|boss)\d+$/.exec(name);
    if (!m || !feats.has(`${name} sketch`)) continue;
    let sk; try { sk = exec('sketch.inspect', { sketch: `${name} sketch` }); } catch { continue; }
    const pts = (sk.curves || []).filter(c => !c.link && !c.construction).flatMap(c => c.center_at && c.radius ? [[c.center_at[0] - c.radius, c.center_at[1] - c.radius], [c.center_at[0] + c.radius, c.center_at[1] + c.radius]] : c.start_at ? [c.start_at, c.end_at] : []);
    if (!pts.length) continue;
    const { origin: o, x_dir: X, y_dir: Y } = sk.plane, N = cross(X, Y), d = sub(point, o);
    const u = dot(d, X), v = dot(d, Y), w = dot(d, N);
    const [u0, u1, v0, v1] = [Math.min(...pts.map(q => q[0])), Math.max(...pts.map(q => q[0])), Math.min(...pts.map(q => q[1])), Math.max(...pts.map(q => q[1]))];
    const up = val(`${name}_height`), down = Number.isFinite(val(`${name}_depth`)) ? val(`${name}_depth`) : 1e4;
    const lo = Number.isFinite(up) ? -0.6 : -down - 0.6, hi = Number.isFinite(up) ? up + 0.6 : 0.6;
    if (u >= u0 - 0.6 && u <= u1 + 0.6 && v >= v0 - 0.6 && v <= v1 + 0.6 && w >= lo && w <= hi) found.push([name, (u1 - u0) * (v1 - v0)]);
  }
  try {
    for (const h of exec('inspect.holes', {}).holes || []) {
      const name = h.source_feature && h.source_feature.name;
      if (!name || !/^hole\d+$/.test(name)) continue;
      const d = sub(point, h.center), along = dot(d, h.axis), r = Math.hypot(...sub(d, h.axis.map(a => a * along)));
      if (r <= h.diameter / 2 + 0.6 && along >= -0.6 && along <= h.depth + 0.6) found.push([name, h.diameter * h.diameter]);
    }
  } catch {}
  found.sort((a, b) => a[1] - b[1]);
  return found.length ? found[0][0] : null;
}

// ---------------- printing ----------------
// The whole model as triangles (mm), from SolidCraft's own STL exporter, optionally turned so the
// face pointing `down` lies on the bed (z = 0), centred over the origin.
function triangles(down) {
  const b = core.stl(), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const n = dv.getUint32(80, true), pos = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) pos[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
  if (down) {
    // rotation taking `down` to -Z (Rodrigues), then onto the bed
    const a = down.map(x => x / Math.hypot(...down)), t = [0, 0, -1], c = dot(a, t), ax = cross(a, t), sn = Math.hypot(...ax);
    let R;
    if (sn < 1e-9) R = c > 0 ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
    else {
      const k = ax.map(x => x / sn), K = [[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]];
      const KK = K.map((row, i) => [0, 1, 2].map(j => row[0] * K[0][j] + row[1] * K[1][j] + row[2] * K[2][j]));
      R = [0, 1, 2].map(i => [0, 1, 2].map(j => (i === j ? 1 : 0) + sn * K[i][j] + (1 - c) * KK[i][j]));
    }
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      for (let r = 0; r < 3; r++) pos[i + r] = R[r][0] * x + R[r][1] * y + R[r][2] * z;
    }
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let r = 0; r < 3; r++) { min[r] = Math.min(min[r], pos[i + r]); max[r] = Math.max(max[r], pos[i + r]); }
  if (down) {
    const off = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]];
    for (let i = 0; i < pos.length; i += 3) for (let r = 0; r < 3; r++) pos[i + r] += off[r];
    for (let r = 0; r < 3; r++) { min[r] += off[r]; max[r] += off[r]; }
  }
  return { pos, size: max.map((m, i) => m - min[i]) };
}
function stlBytes(pos) {
  const n = pos.length / 9, out = new ArrayBuffer(84 + n * 50), dv = new DataView(out);
  const head = '3D_CAD (SolidCraft engine)'; for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50, p = i => [pos[t * 9 + i * 3], pos[t * 9 + i * 3 + 1], pos[t * 9 + i * 3 + 2]];
    const nn = cross(sub(p(1), p(0)), sub(p(2), p(0))), l = Math.hypot(...nn) || 1;
    for (let k = 0; k < 3; k++) dv.setFloat32(o + k * 4, nn[k] / l, true);
    for (let k = 0; k < 9; k++) dv.setFloat32(o + 12 + k * 4, pos[t * 9 + k], true);
  }
  return new Uint8Array(out);
}
// 3MF: a zip holding the mesh as XML in millimetres, vertices shared between triangles.
function threeMf(pos, name) {
  const key = new Map(), verts = [], tris = [];
  const vid = i => { const k = `${pos[i].toFixed(4)},${pos[i + 1].toFixed(4)},${pos[i + 2].toFixed(4)}`;
    let v = key.get(k); if (v === undefined) { v = verts.length; key.set(k, v); verts.push(`<vertex x="${+pos[i].toFixed(4)}" y="${+pos[i + 1].toFixed(4)}" z="${+pos[i + 2].toFixed(4)}"/>`); } return v; };
  for (let t = 0; t < pos.length; t += 9) { const a = vid(t), b = vid(t + 3), c = vid(t + 6); if (a !== b && b !== c && a !== c) tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`); }
  const esc = x => String(x).replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[ch]));
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-GB" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n<metadata name="Application">3D_CAD (SolidCraft engine)</metadata>\n<resources><object id="1" name="${esc(name)}" type="model"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object></resources>\n<build><item objectid="1"/></build>\n</model>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
    ['3D/3dmodel.model', model],
  ]);
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {   // stored (uncompressed) zip
  const enc = new TextEncoder(), parts = [], central = []; let offset = 0;
  for (const [name, text] of files) {
    const data = enc.encode(text), nm = enc.encode(name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0, 2], [8, 0, 2], [10, 0, 2], [12, 0x21, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, nm.length, 2], [28, 0, 2]]
      .forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0, 2], [10, 0, 2], [12, 0, 2], [14, 0x21, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, nm.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
      .forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
    parts.push(new Uint8Array(h.buffer), nm, data); central.push(new Uint8Array(c.buffer), nm);
    offset += 30 + nm.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0), end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4], [20, 0, 2]]
    .forEach(([o, v, n]) => n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true));
  const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let at = 0; for (const a of all) { out.set(a, at); at += a.length; }
  return out;
}

// Print checks: size against the bed, thin walls, small holes and overhangs needing support.
function check(job) {
  const items = [], nozzle = num(job.nozzle) || 0.4, bed = (job.bed || [220, 220, 250]).map(num);
  const { size } = triangles(job.down);
  const fitsFlat = (size[0] <= bed[0] && size[1] <= bed[1]) || (size[1] <= bed[0] && size[0] <= bed[1]);
  const fits = fitsFlat && size[2] <= bed[2];
  items.push({ label: fits ? 'Fits the bed' : 'Too big for the bed', value: `${size.map(v => fmt1(v)).join('×')} mm`, ok: fits });
  const minWall = 2 * nozzle;
  try {
    const t = exec('inspect.thickness', { min: `${minWall} mm` });
    const thin = (t.bodies || []).reduce((a, b) => a + (b.below_min || 0), 0), th = t.thinnest && t.thinnest.thickness;
    items.push({ label: 'Thinnest wall', value: th == null ? 'not measured' : `${fmt1(th)} mm${thin ? ` < ${fmt1(minWall)}` : ''}`, ok: !thin });
    exec('inspect.thickness', { clear: true });
  } catch (e) { items.push({ label: 'Thinnest wall', value: 'not measured', ok: true }); }
  try {
    const holes = exec('inspect.holes', {}).holes || [], small = holes.filter(h => h.diameter < 2);
    items.push({ label: small.length ? 'Small holes may close' : 'Holes', value: !holes.length ? 'none' : small.length ? `${small.length} under 2 mm` : `${holes.length}, min ${fmt1(Math.min(...holes.map(h => h.diameter)))} mm`, ok: !small.length });
  } catch { items.push({ label: 'Holes', value: 'not checked', ok: true }); }
  try {
    const up = job.down ? job.down.map(x => -x) : [0, 0, 1];
    const o = exec('inspect.overhang.report', { direction: up, angle: 45 });
    const area = o.total_area_mm2 || 0;
    items.push({ label: area < 1 ? 'Overhangs' : 'Needs support', value: area < 1 ? 'none over 45°' : `${fmt1(area / 100)} cm² over 45°`, ok: area < 1 });
  } catch { items.push({ label: 'Overhangs', value: 'not checked', ok: true }); }
  return items;
}
const fmt1 = v => (Math.round(v * 10) / 10).toString();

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
    else if (job.type === 'save') {
      // the design file carries the name it was saved under
      let text = core.design_json();
      try { const d = JSON.parse(text); d.name = designName; text = JSON.stringify(d); } catch {}
      postMessage({ type: 'saved', id: job.id, auto: !!job.auto, store: !!job.store, download: !!job.download, name: designName, text });
    }
    else if (job.type === 'face') {
      try { postMessage({ type: 'face', id: job.id, point: job.point, ...faceJob(job.point) }); }
      catch (e) { postMessage({ type: 'face', id: job.id, point: job.point, error: clean(e) }); }
    }
    else if (job.type === 'stl') { const stl = core.stl(); postMessage({ type: 'stl', id: job.id, name: designName, stl }, [stl.buffer]); }
    else if (job.type === 'template') {
      const next = new CadCore(), old = core; core = next;
      try { designName = buildTemplate(exec, job.template); old.free(); }
      catch (e) { core = old; next.free(); throw new Error(`template: ${clean(e)}`); }
      levels = [undoCount()]; redone = []; changed = true; extra.opened = true;
    }
    else if (job.type === 'which') postMessage({ type: 'which', id: job.id, feature: which(job.point) });
    else if (job.type === 'check') postMessage({ type: 'check', id: job.id, items: check(job) });
    else if (job.type === 'export') {
      const { pos, size } = triangles(job.down);
      const bytes = job.format === '3mf' ? threeMf(pos, designName) : stlBytes(pos);
      postMessage({ type: 'export', id: job.id, format: job.format, name: designName, size, bytes }, [bytes.buffer]);
    }
    else if (job.type === 'rename') { designName = String(job.name || '').trim().slice(0, 60) || designName; changed = true; extra.renamed = true; }
  } catch (e) {
    postMessage({ type: 'error', id: job.id, job: job.type, message: clean(e) });
  }
  // Mesh only when nothing else that changes the part is waiting, so fast typing doesn't pile up.
  const more = queue.some(j => !['save', 'stl', 'face', 'facefor', 'which', 'check', 'export'].includes(j.type));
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
  if (data.type === 'open' || data.type === 'new' || data.type === 'template') queue.length = 0; // a new design makes pending edits moot
  queue.push(data);
  pump();
};

load().then(ms => { postMessage({ type: 'ready', loadMs: ms }); pump(); })
      .catch(e => postMessage({ type: 'error', message: 'engine: ' + e }));
