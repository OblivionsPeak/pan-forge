// Pan Forge render engine — turns a static screenshot into a panning shot.
//
// The pipeline, in order, because the order is what makes it convincing:
//
//   1. clean plate   — inpaint over the car so the blur has no car pixels to
//                      smear. Skipping this is what produces the ghost halo
//                      that makes faked pans obvious.
//   2. sweep blur    — accumulate N rotated (or translated) copies of the
//                      clean plate. Rotation about a pivot is what a real pan
//                      does; straight-line blur reads as a filter.
//   3. depth ramp    — near ground streaks hardest, distant background least.
//                      Approximated from vertical position in frame.
//   4. car layer     — the sharp car composited back, optionally softened a
//                      touch because perfectly sharp reads as CG.
//   5. wheel spin    — rotational blur per wheel. The single biggest tell:
//                      a sim screenshot has frozen wheels, a real pan doesn't.
//
// Everything is canvas draw calls rather than per-pixel loops so the browser
// keeps it on the GPU — a 5120x1440 export stays interactive.

export const DEFAULTS = {
  streak: 42,        // sweep strength
  mode: 'arc',       // 'arc' | 'linear'
  angle: 0,          // linear mode, degrees
  pivotX: 0.5,       // arc centre, fraction of width
  pivotY: 0.62,      // slightly below middle — where a trackside pan sits
  depth: 55,         // how much harder the foreground streaks
  carSoft: 6,        // blur on the car itself
  feather: 3,        // mask edge softness
  wheelSpin: 55,     // rotational blur inside wheel circles
  samples: 28,       // accumulation steps
};

const c2d = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
};

/* ---------------- mask ---------------- */

// Feathered mask canvas: white = car, black = background.
export function buildMask(maskSource, w, h, feather) {
  const m = c2d(w, h);
  const ctx = m.getContext('2d');
  ctx.drawImage(maskSource, 0, 0, w, h);
  if (feather > 0) {
    const blurred = c2d(w, h);
    const bctx = blurred.getContext('2d');
    bctx.filter = `blur(${feather}px)`;
    bctx.drawImage(m, 0, 0);
    return blurred;
  }
  return m;
}

/* ---------------- clean plate ---------------- */

// Pyramid push-pull fill: repeatedly halve the image ignoring masked pixels,
// then pull the result back up. Cheap, and since the region gets heavily
// blurred afterwards it only has to be plausible, not perfect.
export function cleanPlate(img, mask, w, h) {
  // start with the image, car region punched out to transparent
  const base = c2d(w, h);
  const bctx = base.getContext('2d');
  bctx.drawImage(img, 0, 0, w, h);
  bctx.globalCompositeOperation = 'destination-out';
  bctx.drawImage(mask, 0, 0, w, h);
  bctx.globalCompositeOperation = 'source-over';

  // push: build a pyramid of progressively smaller versions. Transparent
  // (masked) pixels contribute nothing, so neighbours bleed inward.
  const levels = [base];
  let cw = w, ch = h;
  while (cw > 4 && ch > 4) {
    cw = Math.max(1, cw >> 1);
    ch = Math.max(1, ch >> 1);
    const lvl = c2d(cw, ch);
    const lctx = lvl.getContext('2d');
    lctx.imageSmoothingQuality = 'high';
    lctx.drawImage(levels[levels.length - 1], 0, 0, cw, ch);
    levels.push(lvl);
  }

  // pull: composite coarse levels underneath finer ones, filling the holes
  const out = c2d(w, h);
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  for (let i = levels.length - 1; i >= 0; i--) {
    octx.drawImage(levels[i], 0, 0, w, h);
  }
  // the smallest level is fully opaque, so `out` has no holes left
  return out;
}

/* ---------------- sweep blur ---------------- */

// Accumulate rotated/translated copies. Each copy at 1/n alpha averages them,
// which is exactly what a long exposure does.
function sweep(src, w, h, opts) {
  const { mode, streak, angle, pivotX, pivotY, samples } = opts;
  const out = c2d(w, h);
  const ctx = out.getContext('2d');
  if (streak <= 0) { ctx.drawImage(src, 0, 0); return out; }

  const n = Math.max(2, Math.round(samples));
  const px = pivotX * w, py = pivotY * h;
  // streak is a percentage; convert to a sweep angle / pixel distance that
  // stays sane across image sizes
  const totalRot = (streak / 100) * 0.22;              // radians swept
  const totalShift = (streak / 100) * w * 0.16;        // px travelled
  const rad = angle * Math.PI / 180;

  // Rotating or shifting the plate would drag transparent gaps in from the
  // edges, leaving a dark rim on the finished frame. Overscan so every sample
  // still covers the canvas: enough to hide the largest displacement used.
  const reach = mode === 'arc'
    ? Math.abs(totalRot) * Math.hypot(w, h)
    : Math.abs(totalShift);
  const over = 1 + (reach / Math.min(w, h)) + 0.02;
  const ow = w * over, oh = h * over;
  const ox = (w - ow) / 2, oy = (h - oh) / 2;

  ctx.globalAlpha = 1 / n;
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) - 0.5;                     // -0.5 .. 0.5
    ctx.save();
    if (mode === 'arc') {
      ctx.translate(px, py);
      ctx.rotate(totalRot * t);
      ctx.translate(-px, -py);
    } else {
      ctx.translate(Math.cos(rad) * totalShift * t, Math.sin(rad) * totalShift * t);
    }
    ctx.drawImage(src, ox, oy, ow, oh);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  return out;
}

/* ---------------- depth ramp ---------------- */

// Blend hard-blurred over soft-blurred using a vertical gradient: ground near
// the camera (bottom of frame) sweeps furthest, distant scenery least.
function applyDepth(hard, soft, w, h, depth) {
  if (depth <= 0) return hard;
  const out = c2d(w, h);
  const ctx = out.getContext('2d');
  ctx.drawImage(soft, 0, 0);

  const layer = c2d(w, h);
  const lctx = layer.getContext('2d');
  lctx.drawImage(hard, 0, 0);
  lctx.globalCompositeOperation = 'destination-in';
  const g = lctx.createLinearGradient(0, 0, 0, h);
  const k = depth / 100;
  // horizon-ish third stays calm, foreground goes to full strength
  g.addColorStop(0, `rgba(0,0,0,${1 - k})`);
  g.addColorStop(0.45, `rgba(0,0,0,${1 - k * 0.75})`);
  g.addColorStop(1, 'rgba(0,0,0,1)');
  lctx.fillStyle = g;
  lctx.fillRect(0, 0, w, h);
  lctx.globalCompositeOperation = 'source-over';

  ctx.drawImage(layer, 0, 0);
  return out;
}

/* ---------------- wheels ---------------- */

// Rotational blur confined to a circle. Wheels are the giveaway: a sim
// screenshot freezes them, a real 1/125 pan does not.
function spinWheels(carLayer, w, h, wheels, amount) {
  if (!wheels.length || amount <= 0) return carLayer;
  const out = c2d(w, h);
  const ctx = out.getContext('2d');
  ctx.drawImage(carLayer, 0, 0);

  for (const wheel of wheels) {
    const cx = wheel.x * w, cy = wheel.y * h, r = wheel.r * w;
    if (r < 2) continue;

    // accumulate rotations of the whole layer about this wheel centre
    const spun = c2d(w, h);
    const sctx = spun.getContext('2d');
    const n = 16;
    const total = (amount / 100) * 0.9;                // radians
    sctx.globalAlpha = 1 / n;
    for (let i = 0; i < n; i++) {
      const t = (i / (n - 1)) - 0.5;
      sctx.save();
      sctx.translate(cx, cy);
      sctx.rotate(total * t);
      sctx.translate(-cx, -cy);
      sctx.drawImage(carLayer, 0, 0);
      sctx.restore();
    }
    sctx.globalAlpha = 1;

    // keep only the wheel disc, soft-edged so it blends into the bodywork
    sctx.globalCompositeOperation = 'destination-in';
    const g = sctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = g;
    sctx.beginPath();
    sctx.arc(cx, cy, r, 0, Math.PI * 2);
    sctx.fill();
    sctx.globalCompositeOperation = 'source-over';

    ctx.drawImage(spun, 0, 0);
  }
  return out;
}

/* ---------------- full render ---------------- */

export function render(img, maskSource, w, h, opts, plateOverride) {
  const o = { ...DEFAULTS, ...opts };
  const mask = buildMask(maskSource, w, h, o.feather * (w / 1600));

  // a real background plate (two-shot mode) beats any inpaint
  const plate = plateOverride
    ? (() => { const c = c2d(w, h); c.getContext('2d').drawImage(plateOverride, 0, 0, w, h); return c; })()
    : cleanPlate(img, mask, w, h);

  const hard = sweep(plate, w, h, o);
  const soft = sweep(plate, w, h, { ...o, streak: o.streak * 0.35 });
  const bg = applyDepth(hard, soft, w, h, o.depth);

  // car layer: original, masked to the car
  let car = c2d(w, h);
  const cctx = car.getContext('2d');
  if (o.carSoft > 0) cctx.filter = `blur(${o.carSoft * (w / 1600) * 0.18}px)`;
  cctx.drawImage(img, 0, 0, w, h);
  cctx.filter = 'none';
  cctx.globalCompositeOperation = 'destination-in';
  cctx.drawImage(mask, 0, 0, w, h);
  cctx.globalCompositeOperation = 'source-over';

  car = spinWheels(car, w, h, o.wheels || [], o.wheelSpin);

  const out = c2d(w, h);
  const octx = out.getContext('2d');
  octx.drawImage(bg, 0, 0);
  octx.drawImage(car, 0, 0);
  return out;
}

/* ---------------- two-shot mask ---------------- */

// Difference two frames from the same static replay camera. Anything that
// changed is the car. Far better than segmentation, and free.
export function maskFromDifference(withCar, without, w, h, threshold = 26) {
  const a = c2d(w, h), b = c2d(w, h);
  a.getContext('2d').drawImage(withCar, 0, 0, w, h);
  b.getContext('2d').drawImage(without, 0, 0, w, h);
  const da = a.getContext('2d').getImageData(0, 0, w, h);
  const db = b.getContext('2d').getImageData(0, 0, w, h);
  const out = new ImageData(w, h);

  for (let i = 0; i < da.data.length; i += 4) {
    const d = Math.abs(da.data[i] - db.data[i])
            + Math.abs(da.data[i + 1] - db.data[i + 1])
            + Math.abs(da.data[i + 2] - db.data[i + 2]);
    const on = d > threshold * 3 ? 255 : 0;
    out.data[i] = out.data[i + 1] = out.data[i + 2] = 255;
    out.data[i + 3] = on;
  }
  const m = c2d(w, h);
  m.getContext('2d').putImageData(out, 0, 0);
  return m;
}
