'use strict';
// Pan / zoom / fit, animated camera moves and the minimap.
(function (AL) {
  const C = AL.camera = { x: 0, y: 0, k: 1, anim: null, justDragged: false };
  const MIN_K = 0.06, MAX_K = 4;

  C.apply = function () {
    AL.$('#viewport').setAttribute('transform', `translate(${C.x},${C.y}) scale(${C.k})`);
    C.updateMinimap();
  };

  // visible area of the stage, excluding the floating details panel in full screen
  C.area = function () {
    const st = AL.$('#stage');
    const r = { x: 0, y: 0, w: st.clientWidth, h: st.clientHeight };
    const app = AL.$('#app'), det = AL.$('#details');
    if (app.classList.contains('fullscreen') && !det.classList.contains('empty-details')) r.w = Math.max(200, r.w - det.offsetWidth - 28);
    return r;
  };

  C.targetFor = function (box, opts) {
    opts = opts || {};
    const a = C.area();
    if (opts.avoidLegend) {
      // keep the whole-map fit clear of the expanded vertical legend
      const lg = AL.$('#legend');
      if (lg && lg.classList.contains('vertical') && !lg.classList.contains('collapsed') && a.w > 700) { const lw = lg.offsetWidth + 16; a.x += lw; a.w -= lw; }
    }
    const pad = opts.pad == null ? 40 : opts.pad;
    const w = Math.max(box.w, 1), h = Math.max(box.h, 1);
    let k = Math.min((a.w - pad * 2) / w, (a.h - pad * 2) / h);
    k = AL.clamp(k, MIN_K, opts.maxK || 1.4);
    if (opts.minK) k = Math.max(k, opts.minK);
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    return { k, x: a.x + a.w / 2 - cx * k, y: a.y + a.h / 2 - cy * k };
  };

  C.set = function (t) { C.stop(); C.x = t.x; C.y = t.y; C.k = t.k; C.apply(); };
  C.stop = function () { if (C.anim) cancelAnimationFrame(C.anim); C.anim = null; };
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  C.animateTo = function (t, dur) {
    C.stop();
    dur = dur == null ? 650 : dur;
    if (!dur || document.hidden) return C.set(t);
    const s = { x: C.x, y: C.y, k: C.k }, t0 = performance.now();
    // interpolate in log-zoom space so zooming feels even
    const lk0 = Math.log(s.k), lk1 = Math.log(t.k);
    const step = now => {
      const p = Math.min(1, (now - t0) / dur), e = ease(p);
      const k = Math.exp(lk0 + (lk1 - lk0) * e);
      // keep the interpolated centre on a straight line
      const a = C.area(), cx0 = (a.w / 2 - s.x) / s.k, cy0 = (a.h / 2 - s.y) / s.k, cx1 = (a.w / 2 - t.x) / t.k, cy1 = (a.h / 2 - t.y) / t.k;
      const cx = cx0 + (cx1 - cx0) * e, cy = cy0 + (cy1 - cy0) * e;
      C.k = k; C.x = a.w / 2 - cx * k; C.y = a.h / 2 - cy * k;
      C.apply();
      C.anim = p < 1 ? requestAnimationFrame(step) : null;
    };
    C.anim = requestAnimationFrame(step);
  };

  C.fit = function (animate) {
    const L = AL.render.layout; if (!L) return;
    const t = C.targetFor({ x: 0, y: 0, w: L.bbox.w, h: L.bbox.h }, { pad: 30, maxK: 1.2, avoidLegend: true });
    animate ? C.animateTo(t, 450) : C.set(t);
  };
  C.focus = function (box, opts) {
    if (!box) return;
    opts = opts || {};
    C.animateTo(C.targetFor(box, { pad: opts.pad || 80, maxK: opts.maxK || 1.3 }), opts.dur == null ? 650 : opts.dur);
  };
  C.zoomBy = function (f, px, py) {
    const a = C.area();
    if (px == null) { px = a.x + a.w / 2; py = a.y + a.h / 2; }
    const k = AL.clamp(C.k * f, MIN_K, MAX_K);
    const sx = (px - C.x) / C.k, sy = (py - C.y) / C.k;
    C.stop(); C.k = k; C.x = px - sx * k; C.y = py - sy * k; C.apply();
  };

  // ---------- minimap ----------
  C.updateMinimap = function () {
    const L = AL.render.layout, svg = AL.$('#minimap-svg'), view = AL.$('#minimap-view');
    if (!L || !svg) return;
    const pad = 20;
    svg.setAttribute('viewBox', `${-pad} ${-pad} ${L.bbox.w + pad * 2} ${L.bbox.h + pad * 2}`);
    const st = AL.$('#stage');
    const x = -C.x / C.k, y = -C.y / C.k, w = st.clientWidth / C.k, h = st.clientHeight / C.k;
    view.setAttribute('x', x); view.setAttribute('y', y); view.setAttribute('width', Math.max(0, w)); view.setAttribute('height', Math.max(0, h));
  };

  C.init = function () {
    const svg = AL.$('#canvas');
    svg.addEventListener('wheel', ev => {
      ev.preventDefault();
      const r = svg.getBoundingClientRect();
      const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
      C.zoomBy(Math.exp(-dy * 0.0016), ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });

    let drag = null;
    svg.addEventListener('mousedown', ev => {
      if (ev.button !== 0 && ev.button !== 1) return;
      drag = { sx: ev.clientX, sy: ev.clientY, x: C.x, y: C.y, moved: false };
      C.justDragged = false;
    });
    window.addEventListener('mousemove', ev => {
      if (!drag) return;
      const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      if (!drag.moved) { drag.moved = true; C.stop(); svg.classList.add('panning'); AL.tip.hide(); }
      C.x = drag.x + dx; C.y = drag.y + dy; C.apply();
    });
    window.addEventListener('mouseup', () => {
      if (!drag) return;
      C.justDragged = drag.moved;
      svg.classList.remove('panning');
      drag = null;
      setTimeout(() => { C.justDragged = false; }, 0);
    });

    // minimap: click or drag to move the view
    const mm = AL.$('#minimap-svg');
    let mmDrag = false;
    const mmMove = ev => {
      const ctm = mm.getScreenCTM(); if (!ctm) return;
      const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
      const st = AL.$('#stage');
      C.stop(); C.x = st.clientWidth / 2 - p.x * C.k; C.y = st.clientHeight / 2 - p.y * C.k; C.apply();
    };
    mm.addEventListener('mousedown', ev => { ev.stopPropagation(); mmDrag = true; mmMove(ev); });
    window.addEventListener('mousemove', ev => { if (mmDrag) mmMove(ev); });
    window.addEventListener('mouseup', () => { mmDrag = false; });

    AL.$('#z-in').addEventListener('click', () => C.zoomBy(1.25));
    AL.$('#z-out').addEventListener('click', () => C.zoomBy(0.8));
    AL.$('#z-fit').addEventListener('click', () => C.fit(true));
    window.addEventListener('resize', () => C.updateMinimap());
  };
})(window.AL);
