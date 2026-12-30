// 按原版 teeter.odex 中 CBall / CL 的整数运算逐条移植。
// 位置和速度都是定点数：1 像素 = 1024。每 30 ms 走一步。
export const W = 800, H = 480, TICK_MS = 30;

// config_dragon_wwe.xml：原版在 800×480 机型上选用的参数
export const CFG = {
  ball: 26, hole: 30, end: 30, gravity: 300, friction: 20,
  bounce: Math.fround(0.45), maxSpeed: 40000, vibrateSpeed: 8000,
};

const big = v => v << 10;
const RB = big(CFG.ball);
const f = Math.fround, trunc = Math.trunc, abs = Math.abs;
const HIT = CFG.vibrateSpeed, HIT_CORNER = trunc(HIT / 3);

// Java int 溢出语义
const dot = (ax, ay, bx, by) => (Math.imul(ax, bx) + Math.imul(ay, by)) | 0;
const len = (x, y) => { const d = dot(x, y, x, y); return d < 0 ? 0 : trunc(Math.sqrt(d)); };
const dist = (ax, ay, bx, by) => f(Math.hypot(ax - bx, ay - by));
const rebound = v => trunc(f(v * -CFG.bounce));

// ---------- 斜面（CL.initAccleration / atZone / Triangle） ----------
// facet.png 上各顶点的 [x, y, 高度]，取自 resources.arsc
const P = [[20, 579, -46], [-213, 320, 0], [-222, 80, -75], [258, 121, -32], [40, -85, 34], [361, 498, 90],
  [723, 559, -14], [863, 479, 34], [683, 0, 82], [880, -40, 16], [549, 289, 66]];
const FACETS = [[3, 10, 5], [3, 5, 0], [3, 0, 1], [3, 1, 2], [3, 2, 4], [3, 4, 8], [3, 8, 10], [10, 8, 9], [10, 9, 7], [7, 6, 10], [10, 6, 5]]
  .map(ids => {
    const [a, b, c] = ids.map(i => P[i]);
    const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - b[i]);
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]].map(v => trunc(v / 100));
    const l = trunc(Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]));
    // 原版把竖直向量的 z 留成 0，这里照搬
    const flat = [n[0], n[1], 0], fl = trunc(Math.sqrt(n[0] * n[0] + n[1] * n[1]));
    const cos = trunc((flat[0] * n[0] + flat[1] * n[1]) / fl) / l;
    const acc = i => trunc(f(f(n[i] * CFG.gravity) * f(9.80665)) * cos / l);
    const ac = [c[0] - a[0], c[1] - a[1]], ab = [b[0] - a[0], b[1] - a[1]];
    const d00 = dot(...ac, ...ac), d01 = dot(...ac, ...ab), d11 = dot(...ab, ...ab), inv = 1 / (d00 * d11 - d01 * d01);
    return { ax: acc(0), ay: acc(1), has(x, y) {
      const d02 = dot(...ac, x - a[0], y - a[1]), d12 = dot(...ab, x - a[0], y - a[1]);
      const p = (d11 * d02 - d01 * d12) * inv, q = (d00 * d12 - d01 * d02) * inv;
      return p > 0 && q > 0 && p + q < 1;
    } };
  });
function zoneAt(x, y, vx, vy) {
  for (let n = 0; n < 200; n++) {
    const i = FACETS.findIndex(t => t.has(x, y));
    if (i >= 0) return i;
    vx = vx >> 10 || 5; vy = vy >> 10 || 5;       // 正好压在棱上：沿速度方向挪一点再判断
    x += vx; y += vy;
  }
  return -1;
}

export class Ball {
  constructor(level, onHit = () => {}) {
    this.onHit = onHit;
    this.walls = level.walls.map(w => w.map(big));
    this.holes = level.holes.map(p => p.map(big));
    this.end = level.end.map(big);
    this.begin = level.begin.map(big);
    this.sens = [0, 0, 9.8];
    this.facet = level.facet;
    this.zone = -1;
    this.reset();
  }

  reset() {
    [this.x, this.y] = this.begin;
    this.nx = this.x; this.ny = this.y;
    this.px = this.x; this.py = this.y;   // 上一步的位置，仅用于画面插值
    this.vx = this.vy = this.ax = this.ay = 0;
    this.holeIndex = -1;
  }

  // 从存档恢复位置和速度
  restore(x, y, vx, vy) {
    this.x = this.nx = this.px = x; this.y = this.ny = this.py = y;
    this.vx = vx; this.vy = vy;
  }

  // 参数按安卓竖屏机身坐标系，单位 m/s²（onSensorChanged）
  setSensor(sx, sy, sz) {
    const s = [f(sx), f(sy), f(sz)];                 // SensorEvent.values 是 float
    this.sens = abs(s[0]) <= f(0.2) && abs(s[1]) <= f(0.2) ? [0, 0, s[2]] : s;
  }

  // 返回 'end' | 'hole' | null。和原版一样，先判定再移动。
  step() {
    this.px = this.x; this.py = this.y;
    const d = dist(...this.end, this.x, this.y);
    if (d > 0 && d < big(CFG.end)) return 'end';
    for (let i = 0; i < this.holes.length; i++) {
      const h = dist(...this.holes[i], this.x, this.y);
      if (h > 0 && h < big(CFG.hole)) { this.holeIndex = i; return 'hole'; }
    }

    this.ax = trunc(f(this.sens[1] * CFG.gravity));
    this.ay = trunc(f(this.sens[0] * CFG.gravity));
    if (this.facet) this.slope();
    const friction = trunc(abs(f(this.sens[2] * CFG.friction)));
    this.vx += this.ax * 2;
    this.vy += this.ay * 2;
    this.nx = this.x + this.vx;
    this.ny = this.y + this.vy;

    this.walls.forEach(w => this.collide(w, true));
    this.edges(true);
    this.walls.forEach(w => this.collide(w, false));
    this.edges(false);

    const speed = len(this.vx, this.vy);
    if (speed > CFG.maxSpeed) {
      const k = f(CFG.maxSpeed / speed);
      this.vx = trunc(f(this.vx * k));
      this.vy = trunc(f(this.vy * k));
    }
    const s = len(this.vx, this.vy);
    if (s > friction) {
      this.vx -= trunc(this.vx * friction / s);
      this.vy -= trunc(this.vy * friction / s);
    } else {
      this.vx = this.vy = 0;
    }
    this.x = this.nx; this.y = this.ny;
    return null;
  }

  // 滚过棱线时可能触发震动，然后叠加所在三角面的加速度
  slope() {
    const z = zoneAt(this.nx >> 10, this.ny >> 10, this.vx, this.vy);
    if (z < 0) return;
    if (z !== this.zone) {
      const o = FACETS[this.zone < 0 ? z : this.zone];
      const v = trunc(dot(this.vx, this.vy, o.ax, o.ay) / len(o.ax, o.ay));
      if (v >= HIT / 2 || -v >= HIT) this.onHit();
      this.zone = z;
    }
    this.ax += FACETS[z].ax; this.ay += FACETS[z].ay;
  }

  // bounce=true 是反弹（*Fix），false 是把球停在墙外的二次修正（*Control）
  stopX(to, bounce) {
    if (bounce) { if (abs(this.vx) > HIT) this.onHit(); this.vx = rebound(this.vx); } else this.vx = 0;
    this.nx = to;
  }
  stopY(to, bounce) {
    if (bounce) { if (abs(this.vy) > HIT) this.onHit(); this.vy = rebound(this.vy); } else this.vy = 0;
    this.ny = to;
  }

  edges(bounce) {
    const r = big(W - CFG.ball), b = big(H - CFG.ball);
    if (this.nx < RB) this.stopX(RB, bounce);
    if (this.nx > r) this.stopX(r, bounce);
    if (this.ny < RB) this.stopY(RB, bounce);
    if (this.ny > b) this.stopY(b, bounce);
  }

  collide([l, t, r, b], bounce) {
    if (this.ny >= t && this.ny <= b) {
      let e = l - RB;
      if (abs(e - this.nx) < RB && this.nx > e) this.stopX(e, bounce);
      if (this.x < e && this.nx > e) this.stopX(e, bounce);
      e = r + RB;
      if (abs(e - this.nx) < RB && this.nx < e) this.stopX(e, bounce);
      if (this.x > e && this.nx < e) this.stopX(e, bounce);
    }
    if (this.nx >= l && this.nx <= r) {
      let e = t - RB;
      if (abs(e - this.ny) < RB && this.ny > e) this.stopY(e, bounce);
      if (this.y < e && this.ny > e) this.stopY(e, bounce);
      e = b + RB;
      if (abs(e - this.ny) < RB && this.ny < e) this.stopY(e, bounce);
      if (this.y > e && this.ny < e) this.stopY(e, bounce);
    }
    for (const [cx, cy, sx, sy] of [[l, t, -1, -1], [l, b, -1, 1], [r, t, 1, -1], [r, b, 1, 1]]) {
      this.corner(cx, cy, sx, sy, bounce);
      if (bounce) this.cornerCross(cx, cy, sx, sy);
    }
  }

  // 球面碰到墙角
  corner(cx, cy, sx, sy, bounce) {
    const ox = sx * (this.nx - cx), oy = sy * (this.ny - cy);
    if (ox < 0 || ox > RB || oy < 0 || oy > RB) return;
    const d = trunc(dist(cx, cy, this.nx, this.ny));
    if (d >= RB) return;
    const dx = cx - this.nx, dy = cy - this.ny;
    const toward = dot(dx, dy, this.vx, this.vy);
    if (toward <= 0) return;
    if (bounce) {
      const k = f(f(toward) / f(dot(dx, dy, dx, dy)));
      const qx = trunc(f(dx * k)), qy = trunc(f(dy * k)), m = f(CFG.bounce + 1);
      this.vx = trunc(f(this.vx - f(qx * m)));
      this.vy = trunc(f(this.vy - f(qy * m)));
      if (len(qx, qy) > HIT_CORNER) this.onHit();
    } else {
      this.vx = this.vy = 0;
    }
    const push = f(f(RB / d) - 1);
    this.nx -= trunc(f(dx * push));
    this.ny -= trunc(f(dy * push));
  }

  // 一步之内斜穿墙角：比较方向，决定撞的是哪一面
  cornerCross(cx, cy, sx, sy) {
    if (sx * (this.x - cx) < 0 || sy * (this.y - cy) < 0) return;
    if (sx * (this.nx - cx) > 0 || sy * (this.ny - cy) > 0) return;
    const speed = len(this.vx, this.vy), gx = cx - this.x, gap = len(gx, cy - this.y);
    if (!speed || !gap) return;
    const a = trunc(-sx * this.vx * 1000 / speed), c = trunc(-sx * gx * 1000 / gap);
    if (a > c) this.stopY(cy + sy * RB, true);
    else if (a < c) this.stopX(cx + sx * RB, true);
    else {
      if (speed > HIT_CORNER) this.onHit();
      this.vx = rebound(this.vx); this.vy = rebound(this.vy);
      this.nx = cx + sx * RB; this.ny = cy + sy * RB;
    }
  }

  // 掉洞动画的旋转角度（getInHoleDegree）
  holeDegree() {
    const l = len(this.ax, this.ay);
    if (!l) return 0;
    let deg = trunc(Math.acos(Math.max(-1, Math.min(1, this.ay / l))) * 180 / Math.PI + 0.5);
    if (this.ax < 0) deg = 360 - deg;
    return deg - 30;
  }
}
