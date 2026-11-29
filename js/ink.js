// Handwriting with Apple Pencil (or a finger, or a mouse).
// Strokes are saved as points, scaled to a page 1000 units wide, so a page looks the same on
// iPad, iPhone and Mac, stays small, and syncs quickly.

export const INK_COLORS = { ink: 'var(--ink)', pink: 'var(--pink)', green: 'var(--green)', blue: 'var(--blue)', amber: 'var(--amber)' };
const WIDTH = { pen: 3.2, marker: 14 };

const cssColor = (el, key) => {
  const v = INK_COLORS[key] || INK_COLORS.ink;
  const m = v.match(/^var\((--[\w-]+)\)$/);
  return m ? getComputedStyle(el).getPropertyValue(m[1]).trim() || '#2A3352' : v;
};

const newId = () => Math.random().toString(36).slice(2, 9);

function drawStroke(ctx, s, scale, el) {
  const p = s.p;
  if (!p || p.length < 2) return;
  ctx.save();
  ctx.strokeStyle = cssColor(el, s.c);
  ctx.globalAlpha = s.m ? 0.35 : 1;
  ctx.lineWidth = (s.w || WIDTH.pen) * scale;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(p[0] * scale, p[1] * scale);
  if (p.length === 2) ctx.lineTo(p[0] * scale + 0.1, p[1] * scale);
  // smooth through the midpoints
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2;
    const my = (p[i + 1] + p[i + 3]) / 2;
    ctx.quadraticCurveTo(p[i] * scale, p[i + 1] * scale, mx * scale, my * scale);
  }
  if (p.length >= 4) ctx.lineTo(p[p.length - 2] * scale, p[p.length - 1] * scale);
  ctx.stroke();
  ctx.restore();
}

/** A small read-only picture of a page, for month boxes. */
export function inkSvg(strokes, height = 600) {
  if (!strokes?.length) return '';
  const paths = strokes.map((s) => {
    const p = s.p;
    let d = `M${p[0]} ${p[1]}`;
    for (let i = 2; i < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`;
    if (p.length === 2) d += `l0.1 0`;
    return `<path d="${d}" style="stroke:${INK_COLORS[s.c] || INK_COLORS.ink}" stroke-width="${(s.w || WIDTH.pen) * 1.6}" ${s.m ? 'opacity=".35"' : ''}/>`;
  }).join('');
  return `<svg class="ink-thumb" viewBox="0 0 1000 ${height}" preserveAspectRatio="xMinYMin slice" aria-hidden="true"><g fill="none" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}

/**
 * Turn a <canvas> into a writing page.
 * get(): current strokes. set(strokes): save them. tools(): { color, tool: 'pen'|'marker'|'eraser', finger }.
 */
export function mountInk(canvas, { get, set, tools }) {
  if (canvas._ink) return canvas._ink;
  const ctx = canvas.getContext('2d');
  let scale = 1;
  let current = null;

  function size() {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    scale = (r.width / 1000) * dpr;
    redraw();
  }
  function redraw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of get()) drawStroke(ctx, s, scale, canvas);
    if (current) drawStroke(ctx, current, scale, canvas);
  }
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * 1000), Math.round(((e.clientY - r.top) / r.width) * 1000)];
  };
  function eraseAt([x, y]) {
    const strokes = get();
    const keep = strokes.filter((s) => {
      for (let i = 0; i < s.p.length; i += 2) if (Math.hypot(s.p[i] - x, s.p[i + 1] - y) < 18) return false;
      return true;
    });
    if (keep.length !== strokes.length) { set(keep); redraw(); }
  }
  const allowed = (e) => e.pointerType !== 'touch' || tools().finger;

  canvas.addEventListener('pointerdown', (e) => {
    if (!allowed(e) || e.button > 0) return;
    e.preventDefault();
    document.body.dataset.inking = '1';
    canvas.setPointerCapture?.(e.pointerId);
    const t = tools();
    const pt = point(e);
    if (t.tool === 'eraser') { current = { erasing: true }; eraseAt(pt); return; }
    current = { id: newId(), c: t.color, w: t.tool === 'marker' ? WIDTH.marker : WIDTH.pen, m: t.tool === 'marker' ? 1 : undefined, p: pt };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs.length ? evs : [e]) {
      const [x, y] = point(ev);
      if (current.erasing) { eraseAt([x, y]); continue; }
      const p = current.p;
      if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) >= 1.5) p.push(x, y);
    }
    if (!current.erasing) redraw();
  });
  const finish = () => {
    delete document.body.dataset.inking;
    if (!current) return;
    const s = current;
    current = null;
    if (!s.erasing) {
      if (!s.m) delete s.m;
      set([...get(), s]);
    }
    redraw();
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  // On iPad, Apple Pencil would otherwise scroll the page. Fingers still scroll unless finger writing is on.
  canvas.addEventListener('touchstart', (e) => {
    if ([...e.touches].some((t) => t.touchType === 'stylus') || tools().finger) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchmove', (e) => {
    if ([...e.touches].some((t) => t.touchType === 'stylus') || tools().finger) e.preventDefault();
  }, { passive: false });

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null;
  ro?.observe(canvas);
  size();
  canvas._ink = { redraw, size };
  return canvas._ink;
}
