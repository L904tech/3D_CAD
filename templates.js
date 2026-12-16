// 3D_CAD templates: ready-made parts for common print jobs. Each one is built from SolidCraft
// commands with named parameters, so after opening it you just type new sizes on the Sizes page
// and the part rebuilds. Usual print clearances are built in (3.2 mm for an M3 screw to pass,
// 0.2 mm gap round a push-on lid).
//
// build(exec, id) runs the commands on an empty design; `exec(command, params)` is the engine.

export const TEMPLATES = [
  { id: 'enclosure', name: 'Enclosure with lid', about: 'A box and a push-on lid with a lip, side by side. Inner sizes, wall, lid fit.' },
  { id: 'lbracket', name: 'L-bracket', about: 'An L-bracket with two M3 holes in each leg.' },
  { id: 'standoff-m2', name: 'Standoff M2', about: 'A round standoff with a 1.6 mm hole for an M2 screw to tap into.' },
  { id: 'standoff-m25', name: 'Standoff M2.5', about: 'A round standoff with a 2.1 mm hole for an M2.5 screw to tap into.' },
  { id: 'standoff-m3', name: 'Standoff M3', about: 'A round standoff with a 2.5 mm hole for an M3 screw to tap into.' },
  { id: 'pcbplate', name: 'PCB mount plate', about: 'A base plate with four M3 standoffs at your board\'s hole spacing.' },
  { id: 'cableclip', name: 'Cable clip', about: 'A push-in clip for one cable, with a screw tab (M3).' },
];

export function build(exec, id) {
  const p = (name, value, comment) => exec('parameters.add', { name, expression: value, ...(comment ? { comment } : {}) });
  switch (id) {
    case 'enclosure': {
      p('inner_length', '60 mm', 'inside of the box');
      p('inner_width', '40 mm', 'inside of the box');
      p('inner_height', '25 mm', 'inside of the box, to the rim');
      p('wall', '2 mm', 'walls and floor');
      p('lid_thickness', '2 mm');
      p('lip_height', '4 mm', 'how far the lid\'s lip goes into the box');
      p('lid_gap', '0.2 mm', 'clearance all round the lip, for a push fit');
      // the box: a solid block, hollowed out with the top left open
      exec('solid.box', { length: 'inner_length + 2*wall', width: 'inner_width + 2*wall', height: 'inner_height + wall',
                          center: [0, 0, '(inner_height + wall)/2'], name: 'box', body_name: 'Box' });
      exec('solid.shell', { faces: [[0, 0, 27]], thickness: 'wall', name: 'hollow' });
      // the lid beside it, lying flat as it prints, with the lip on top
      const lx = 'inner_length + 2*wall + 10 mm + (inner_length + 2*wall)/2';
      exec('solid.box', { length: 'inner_length + 2*wall', width: 'inner_width + 2*wall', height: 'lid_thickness',
                          center: [lx, 0, 'lid_thickness/2'], name: 'lid', body_name: 'Lid' });
      exec('solid.box', { length: 'inner_length - 2*lid_gap', width: 'inner_width - 2*lid_gap', height: 'lip_height + 0.5 mm',
                          center: [lx, 0, 'lid_thickness + lip_height/2 - 0.25 mm'], operation: 'join', targets: ['Lid'], name: 'lip' });
      exec('solid.box', { length: 'inner_length - 2*lid_gap - 2*wall', width: 'inner_width - 2*lid_gap - 2*wall', height: 'lip_height + 0.5 mm',
                          center: [lx, 0, 'lid_thickness + lip_height/2 + 0.25 mm'], operation: 'cut', targets: ['Lid'], name: 'lip hollow' });
      return 'Enclosure';
    }
    case 'lbracket': {
      p('leg_length', '30 mm', 'base leg, from the corner');
      p('leg_height', '30 mm', 'upright leg, from the floor');
      p('bracket_width', '20 mm');
      p('thickness', '3 mm');
      p('hole_d', '3.2 mm', 'M3 screw passes through');
      exec('solid.box', { length: 'leg_length', width: 'bracket_width', height: 'thickness',
                          center: ['leg_length/2', 0, 'thickness/2'], name: 'base leg', body_name: 'Bracket' });
      exec('solid.box', { length: 'thickness', width: 'bracket_width', height: 'leg_height',
                          center: ['thickness/2', 0, 'leg_height/2'], operation: 'join', targets: ['Bracket'], name: 'upright leg' });
      for (const [i, y] of [[1, '-bracket_width/4'], [2, 'bracket_width/4']]) {
        exec('solid.hole', { position: ['thickness + (leg_length - thickness)/2', y, 'thickness'], diameter: 'hole_d', direction: [0, 0, -1], name: `base hole ${i}` });
        exec('solid.hole', { position: ['thickness', y, 'thickness + (leg_height - thickness)/2'], diameter: 'hole_d', direction: [-1, 0, 0], name: `upright hole ${i}` });
      }
      return 'L-bracket';
    }
    case 'standoff-m2': case 'standoff-m25': case 'standoff-m3': {
      const [od, hole, screw] = { 'standoff-m2': ['4.5 mm', '1.6 mm', 'M2'], 'standoff-m25': ['5.5 mm', '2.1 mm', 'M2.5'], 'standoff-m3': ['6 mm', '2.5 mm', 'M3'] }[id];
      p('outside_d', od);
      p('height', '10 mm');
      p('hole_d', hole, `${screw} screw taps into it (3.2 / 2.7 / 2.2 mm lets M3 / M2.5 / M2 pass through)`);
      exec('solid.cylinder', { diameter: 'outside_d', height: 'height', base: [0, 0, 0], name: 'standoff', body_name: 'Standoff' });
      exec('solid.hole', { position: [0, 0, 'height'], diameter: 'hole_d', direction: [0, 0, -1], name: 'screw hole' });
      return `Standoff ${screw}`;
    }
    case 'pcbplate': {
      p('hole_spacing_x', '50 mm', 'between your board\'s mounting holes, along');
      p('hole_spacing_y', '30 mm', 'between your board\'s mounting holes, across');
      p('margin', '6 mm', 'plate beyond the standoffs');
      p('plate_thickness', '2 mm');
      p('standoff_height', '6 mm', 'above the plate');
      p('standoff_d', '6 mm');
      p('hole_d', '2.5 mm', 'M3 screw taps into it');
      exec('solid.box', { length: 'hole_spacing_x + 2*margin', width: 'hole_spacing_y + 2*margin', height: 'plate_thickness',
                          center: [0, 0, 'plate_thickness/2'], name: 'plate', body_name: 'Plate' });
      const corners = [['-hole_spacing_x/2', '-hole_spacing_y/2'], ['hole_spacing_x/2', '-hole_spacing_y/2'], ['hole_spacing_x/2', 'hole_spacing_y/2'], ['-hole_spacing_x/2', 'hole_spacing_y/2']];
      corners.forEach(([x, y], i) => exec('solid.cylinder', { diameter: 'standoff_d', height: 'standoff_height + 0.5 mm',
        base: [x, y, 'plate_thickness - 0.5 mm'], operation: 'join', targets: ['Plate'], name: `standoff ${i + 1}` }));
      corners.forEach(([x, y], i) => exec('solid.hole', { position: [x, y, 'plate_thickness + standoff_height'], diameter: 'hole_d',
        depth: 'standoff_height + plate_thickness - 1 mm', direction: [0, 0, -1], name: `screw hole ${i + 1}` }));
      return 'PCB mount plate';
    }
    case 'cableclip': {
      p('cable_d', '6 mm', 'the cable it holds');
      p('clip_wall', '2 mm');
      p('clip_width', '8 mm', 'along the cable');
      p('opening', '4.8 mm', 'gap the cable pushes through (about 80% of the cable)');
      p('tab_length', '12 mm');
      p('tab_thickness', '3 mm');
      p('hole_d', '3.2 mm', 'M3 screw passes through');
      // ring round the cable (cable runs up the Z axis), the tab flat against the wall at the back
      exec('solid.cylinder', { diameter: 'cable_d + 2*clip_wall', height: 'clip_width', base: [0, 0, 0], name: 'ring', body_name: 'Clip' });
      exec('solid.box', { length: 'tab_length + 1 mm', width: 'tab_thickness', height: 'clip_width',
                          center: ['-(cable_d/2 + clip_wall + tab_length/2) + 0.5 mm', '-(cable_d/2 + clip_wall) + tab_thickness/2', 'clip_width/2'],
                          operation: 'join', targets: ['Clip'], name: 'tab' });
      exec('solid.cylinder', { diameter: 'cable_d', height: 'clip_width + 2 mm', base: [0, 0, '-1 mm'], operation: 'cut', targets: ['Clip'], name: 'cable space' });
      exec('solid.box', { length: 'opening', width: 'cable_d/2 + clip_wall + 1 mm', height: 'clip_width + 2 mm',
                          center: [0, '(cable_d/2 + clip_wall + 1 mm)/2', 'clip_width/2'], operation: 'cut', targets: ['Clip'], name: 'opening' });
      exec('solid.hole', { position: ['-(cable_d/2 + clip_wall + tab_length/2)', '-(cable_d/2 + clip_wall) + tab_thickness', 'clip_width/2'],
                           diameter: 'hole_d', direction: [0, -1, 0], name: 'screw hole' });
      return 'Cable clip';
    }
  }
  throw new Error(`no template called ${id}`);
}
