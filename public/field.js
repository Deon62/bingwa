// Hero background: flowing signal waves.
// Thin green lines ripple across the hero like a data signal, and small glowing
// "packets" glide along them leaving a short trail. Lines bow gently toward the cursor.
// Pauses off-screen / in hidden tabs; draws one still frame under reduced motion.
(() => {
  const canvas = document.getElementById('heroField');
  const ctx = canvas && canvas.getContext('2d');
  if (!ctx) return;

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LINES = 9;

  let w = 0, h = 0, raf = 0, running = false, onScreen = true;
  let lines = [], packets = [], lastSpawn = 0;
  const cursor = { x: -9999, y: -9999, pull: 0 };

  function setup() {
    lines = Array.from({ length: LINES }, (_, i) => {
      const k = i / (LINES - 1);
      return {
        base: 0.5 + k * 0.42,                 // vertical position (fraction of height)
        amp: 14 + Math.sin(k * Math.PI) * 26,  // taller in the middle of the bundle
        freq: 1.4 + k * 0.9,
        speed: 0.00022 + k * 0.00012,
        phase: k * 2.1,
        alpha: 0.1 + Math.sin(k * Math.PI) * 0.28,
        width: 1 + Math.sin(k * Math.PI) * 0.6,
      };
    });
  }

  function yAt(line, x, t) {
    const u = x / w;
    let y = line.base * h
      + Math.sin(u * Math.PI * line.freq + t * line.speed + line.phase) * line.amp
      + Math.sin(u * Math.PI * (line.freq * 2.3) - t * line.speed * 1.7) * line.amp * 0.35;
    // Lines lean toward the cursor
    const dx = x - cursor.x;
    if (cursor.pull > 0.01 && Math.abs(dx) < 260) {
      const fall = Math.exp(-(dx * dx) / 18000);
      y += (cursor.y - y) * 0.18 * fall * cursor.pull;
    }
    return y;
  }

  function size() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!lines.length) setup();
    if (!w) stop(); else if (still) draw(4000); else start();
  }

  function draw(t) {
    ctx.clearRect(0, 0, w, h);
    const step = w < 600 ? 10 : 6;

    // Lines: fade in from the left edge and out at the right
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(31,122,77,0)');
    grad.addColorStop(0.2, 'rgba(31,122,77,1)');
    grad.addColorStop(0.8, 'rgba(31,122,77,1)');
    grad.addColorStop(1, 'rgba(31,122,77,0)');
    ctx.strokeStyle = grad;
    for (const line of lines) {
      ctx.globalAlpha = line.alpha;
      ctx.lineWidth = line.width;
      ctx.beginPath();
      for (let x = 0; x <= w + step; x += step) {
        const y = yAt(line, x, t);
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Packets with comet trails
    for (const p of packets) {
      const line = lines[p.line];
      const edge = Math.min(p.x / (w * 0.15), (w - p.x) / (w * 0.15), 1);
      for (let i = 10; i >= 0; i--) {
        const tx = p.x - i * p.speed * 5;
        if (tx < 0) continue;
        ctx.globalAlpha = Math.max(0, edge) * (1 - i / 11) * 0.55;
        ctx.fillStyle = '#5fbf8b';
        const r = 2.6 * (1 - i / 14);
        ctx.beginPath();
        ctx.arc(tx, yAt(line, tx, t), r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = Math.max(0, edge) * 0.9;
      ctx.fillStyle = '#1f7a4d';
      ctx.beginPath();
      ctx.arc(p.x, yAt(line, p.x, t), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function tick(t) {
    if (t - lastSpawn > 700 && packets.length < (w < 600 ? 4 : 7)) {
      packets.push({ line: 1 + Math.floor(Math.random() * (LINES - 2)), x: -20, speed: 1.4 + Math.random() * 1.6 });
      lastSpawn = t + Math.random() * 600;
    }
    packets.forEach((p) => (p.x += p.speed));
    packets = packets.filter((p) => p.x < w + 60);
    cursor.pull += ((cursor.x > -999 ? 1 : 0) - cursor.pull) * 0.05;
    draw(t);
    raf = requestAnimationFrame(tick);
  }

  function start() {
    if (running || still || !onScreen || document.hidden || !w) return;
    running = true;
    raf = requestAnimationFrame(tick);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }

  new ResizeObserver(size).observe(canvas);
  new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; onScreen ? start() : stop(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    cursor.x = e.clientX - r.left; cursor.y = e.clientY - r.top;
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { cursor.x = cursor.y = -9999; });
})();
