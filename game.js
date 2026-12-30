import { Ball, CFG, W, H, TICK_MS } from './physics.js';
import { LEVELS } from './levels.js';

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
ctx.scale(canvas.width / W, canvas.height / H);
ctx.imageSmoothingQuality = 'high';

// ---------- 文字（取自原版 resources.arsc） ----------
const TEXT = {
  en: { level: 'Level %d completed', time: 'Level time', tries: 'Level attempts', total: 'Total time', totalTries: 'Total attempts',
    quit: 'Do you want to quit?', cont: 'Do you want to continue playing?', select: 'Levels', selectTitle: 'Select level', back: 'Back', resume: 'Resume', restart: 'Restart', quitBtn: 'Quit', rank: 'High scores', yes: 'Yes', no: 'No',
    start: 'Tap to start', loading: 'Loading…', denied: 'Motion access denied. Close the browser tab, reopen it and allow access.',
    nosensor: 'No motion data. Open this page on a phone over HTTPS (or use the arrow keys).', fail: 'Could not load the game. Please reload.' },
  zh: { level: '第 %d 关', time: '过关时间', tries: '过关尝试次数', total: '总时间', totalTries: '总次数',
    quit: '是否退出?', cont: '是否继续进行游戏?', select: '选关', selectTitle: '选择关卡', back: '返回', resume: '继续', restart: '重新开始', quitBtn: '退出', rank: '最高得分', yes: '是', no: '否',
    start: '点一下屏幕开始', loading: '加载中…', denied: '没有获得动作传感器权限。请关闭此网页后重新打开，并选择允许。',
    nosensor: '没有收到传感器数据。请用手机通过 HTTPS 打开（电脑可用方向键）。', fail: '加载失败，请刷新页面。' },
};
const T = navigator.language.startsWith('zh') ? TEXT.zh : TEXT.en;
const FONT = '"Droid Sans", Roboto, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';

// ---------- 素材 ----------
const img = {};
const pad = i => String(i).padStart(2, '0');
const CORE_BYTES = 715366, FACET_BYTES = 251448;   // 素材总大小，只用来算进度；换素材时要更新
let loaded = 0, toLoad = CORE_BYTES;
async function loadImage(src, retry = true) {
  let got = 0;
  try {
    const r = await fetch('assets/' + src);
    if (!r.ok) throw new Error(`${src}: ${r.status}`);
    const chunks = [], reader = r.body.getReader();
    for (let c; !(c = await reader.read()).done;) { chunks.push(c.value); got += c.value.length; loaded += c.value.length; }
    const i = new Image(), url = URL.createObjectURL(new Blob(chunks, { type: r.headers.get('content-type') ?? '' }));
    i.src = url;
    try { await i.decode(); } finally { URL.revokeObjectURL(url); }
    return i;
  } catch (e) {
    loaded -= got;
    if (retry) return loadImage(src, false);
    throw e;
  }
}
// 斜面背景最大，第 17 关才用到：存档没到那里时放到后台下载
async function loadFacet() {
  img.facet = await loadImage('facet.webp');
  LEVELS.forEach((l, i) => { if (l.facet) delete thumbs[i]; });
  if (ball?.facet) bg = buildBackground(LEVELS[level]);
}
async function loadImages() {
  const needFacet = LEVELS[savedState()?.level]?.facet;
  if (needFacet) toLoad += FACET_BYTES;
  const one = async (k, s) => { img[k] = await loadImage(s); };
  await Promise.all([one('ball', 'ball.webp'), one('end', 'end.webp'), one('endAnim', 'end_anim.webp'), one('hole', 'hole.webp'),
    one('shadow', 'shadow.webp'), one('maze', 'maze.jpg'), one('splashBg', 'splash_bg.webp'),
    one('splash', 'splash_anim.webp'), one('holeAnim', 'hole_anim.webp'), needFacet && loadFacet()]);
  if (!needFacet) loadFacet().catch(e => console.warn('facet', e));
}

// ---------- 声音和震动 ----------
const audio = { ctx: null, buf: {} };
const soundData = Object.fromEntries(['hole', 'level_complete', 'game_complete'].map(n =>
  [n, fetch(`assets/audio/${n}.wav`).then(r => { if (!r.ok) throw new Error(n); return r.arrayBuffer(); }).catch(() => null)]));
function unlockAudio() {
  if (!audio.ctx) {
    if (navigator.audioSession) try { navigator.audioSession.type = 'playback'; } catch {}  // 静音键打开时也有声音
    audio.ctx = new (window.AudioContext || window.webkitAudioContext)();
    for (const [n, p] of Object.entries(soundData)) {
      p.then(d => d && audio.ctx.decodeAudioData(d)).then(b => { audio.buf[n] = b; }).catch(e => console.warn('sound', n, e));
    }
  }
  audio.ctx.resume().catch(() => {});
}
function play(name) {
  if (!audio.ctx || !audio.buf[name]) return;
  const s = audio.ctx.createBufferSource();
  s.buffer = audio.buf[name]; s.connect(audio.ctx.destination); s.start();
}
const vibrate = p => { try { navigator.vibrate?.(p); } catch {} };  // iPhone 不支持，自动跳过
let lastHit = 0;
const onHit = () => { const t = performance.now(); if (t - lastHit > 100) { vibrate(30); lastHit = t; } };

// ---------- 传感器 ----------
// 新版 Chrome 也有 requestPermission，所以不能用它来判断是不是 iOS
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isTouch = matchMedia('(pointer: coarse)').matches;
let sensorSeen = false, sensor = [0, 0, 9.8];
function onMotion(e) {
  const g = e.accelerationIncludingGravity;
  if (!g || g.x === null) return;
  sensorSeen = true;
  const k = isIOS ? -1 : 1;                       // iOS 的符号和安卓相反
  const angle = screen.orientation?.angle ?? window.orientation ?? 0;
  const flip = angle === 270 || angle === -90 ? -1 : 1;  // 机身顶端朝右的横屏
  sensor = [g.x * k * flip, g.y * k * flip, g.z * k];
}
async function askMotion() {
  window.addEventListener('devicemotion', onMotion);
  if (!isTouch || typeof DeviceMotionEvent === 'undefined' || !DeviceMotionEvent.requestPermission) return true;
  return await DeviceMotionEvent.requestPermission().catch(() => 'denied') === 'granted';
}
const keys = new Set();
addEventListener('keydown', e => { if (e.key.startsWith('Arrow')) { keys.add(e.key); e.preventDefault(); } });
addEventListener('keyup', e => keys.delete(e.key));
addEventListener('blur', () => keys.clear());
function readSensor() {
  if (sensorSeen) return sensor;
  const t = 2, k = n => keys.has('Arrow' + n) ? t : 0;
  return [k('Down') - k('Up'), k('Right') - k('Left'), 9.6];
}

// ---------- 关卡背景（CBGLoadingThread.fnCreateBG） ----------
function buildBackground(level) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  const base = level.facet && img.facet || img.maze;
  g.drawImage(base, 0, 0);
  const round = (im, [x, y], size) => g.drawImage(im, x - size / 2, y - size / 2, size, size);
  round(img.end, level.end, 1.3 * CFG.end * 2);
  level.holes.forEach(h => round(img.hole, h, 1.1 * CFG.hole * 2));
  // shadow.png 是一圈 820×500 的边框阴影，四条边分别裁出来贴到墙的四周
  const sh = img.shadow, m = (sh.width - W) / 2 - 3;
  const part = (sx, sy, dx, dy, w, h) => w > 0 && h > 0 && g.drawImage(sh, sx, sy, w, h, dx, dy, w, h);
  for (const [l, t, r, b] of level.walls) {
    const w = r - l, h = b - t;
    part(0, 0, l - m, t - m, m, h + m);
    part(sh.width - m - w, 0, l, t - m, w + m, m);
    part(sh.width - m, sh.height - m - h, r, t, m, h + m);
    part(0, sh.height - m, l - m, b, w + m, m);
  }
  for (const [l, t, r, b] of level.walls) g.drawImage(base, l, t, r - l, b - t, l, t, r - l, b - t);
  return c;
}

// ---------- 游戏流程 ----------
const HOLE_MS = Array.from({ length: 20 }, (_, i) => 45 - 2 * i);
const SPLASH_MS = Array.from({ length: 60 }, (_, i) => i < 30 ? 25 : 50);
const END_MS = Array(32).fill(50);
const sum = a => a.reduce((x, y) => x + y, 0);
const frameAt = (ms, t) => { let i = 0; while (i < ms.length - 1 && t >= ms[i]) t -= ms[i++]; return i; };
// 原版在最后一帧出现时就进入下一步
const untilLast = ms => sum(ms) - ms[ms.length - 1];

let scene = 'loading', since = performance.now(), message = '';
let level = 0, ball, bg, acc = 0, dialog = null, splashSound = false, ranks = [], rankRow = -1;
const stats = { levelTime: 0, totalTime: 0, tries: 0, totalTries: 1, partial: false };
const go = (s, now = performance.now()) => { scene = s; since = now; if (s === 'select') done = new Set(doneLevels()); };

// 进度和排行榜存在本机浏览器里（原版是 current.state 和 rank.list）
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('teeter.' + k)); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem('teeter.' + k) : localStorage.setItem('teeter.' + k, JSON.stringify(v)); } catch {} },
};
function save() {
  if (scene === 'end' || scene === 'score') {      // 已过关：存下一关的开头
    store.set('state', level + 1 < LEVELS.length ? { level: level + 1, stats: { ...stats, levelTime: 0, tries: 0 } } : null);
  } else if (scene === 'play' || scene === 'hole') {
    const running = scene === 'play' && !dialog ? performance.now() - since : 0;
    store.set('state', { level, stats: { ...stats, levelTime: stats.levelTime + running },
      ball: scene === 'play' ? [ball.x, ball.y, ball.vx, ball.vy] : null });
  }
}
const doneLevels = () => (store.get('done') ?? []).filter(i => LEVELS[i]);
function savedState() {
  const s = store.get('state');
  return s && LEVELS[s.level] && ['levelTime', 'totalTime', 'tries', 'totalTries'].every(k => Number.isFinite(s.stats?.[k])) ? s : null;
}

function setLevel(i) { level = i; ball = new Ball(LEVELS[i], onHit); bg = buildBackground(LEVELS[i]); }
function loadLevel(i) {
  setLevel(i);
  stats.levelTime = 0; stats.tries = 0;
  begin(); save();
}
// 从中间关卡开始的不计入排行榜
function newGame(from = 0) {
  Object.assign(stats, { totalTime: 0, totalTries: 1, partial: from > 0 });
  loadLevel(from);
}
// 有存档时先停在原处，询问是否继续
function startGame() {
  const s = savedState();
  if (!s) return newGame();
  Object.assign(stats, { partial: false }, s.stats);
  setLevel(s.level);
  if (s.ball?.length === 4 && s.ball.every(Number.isInteger)) ball.restore(...s.ball);
  begin(); dialog = 'continue';
}
// 球淡入，1 秒后才开始滚动
function begin() { acc = 0; go('play'); }

function pause(kind) {
  if (scene !== 'play' || dialog) return;
  stats.levelTime += performance.now() - since;
  dialog = kind; save();
}
function answer(i) {
  const kind = dialog; dialog = null;
  if (kind === 'quit') i === 0 ? go('title') : i === 1 ? begin() : go('select');
  else i === 0 ? begin() : newGame();
}
function showRanks(now) {
  const all = (store.get('rank') ?? []).filter(Number.isFinite);
  if (!stats.partial) all.push(stats.totalTime);
  ranks = all.sort((a, b) => a - b).slice(0, 5);
  rankRow = stats.partial ? -1 : ranks.lastIndexOf(stats.totalTime);
  store.set('rank', ranks); store.set('state', null);
  go('rank', now);
}

function update(now) {
  if (scene === 'splash') {
    const t = now - since - 500;
    if (!splashSound && t >= sum(SPLASH_MS.slice(0, 30))) { splashSound = true; play('level_complete'); }
    if (t >= untilLast(SPLASH_MS) + 1500) startGame();
  } else if (scene === 'play' && !dialog) {
    ball.setSensor(...readSensor());
    const due = now - since - 1000 - acc;
    if (due > 500) acc += due - TICK_MS;         // 卡顿后不追帧
    while (now - since - 1000 - acc >= TICK_MS) {
      acc += TICK_MS;
      const r = ball.step();
      if (r === 'hole') {
        stats.tries++; stats.levelTime += now - since;
        play('hole'); vibrate([0, 25, 100, 50, 60, 40]); go('hole', now); save(); break;
      }
      if (r === 'end') {
        stats.levelTime += now - since; stats.totalTime += stats.levelTime;
        stats.tries++; stats.totalTries += stats.tries - 1;
        play(level + 1 >= LEVELS.length ? 'game_complete' : 'level_complete');
        vibrate([0, 25, 100, 20, 80, 15]); go('end', now); save();
        store.set('done', [...new Set([...doneLevels(), level])]); break;
      }
    }
  } else if (scene === 'hole' && now - since >= untilLast(HOLE_MS)) {
    ball.reset(); begin();
  } else if (scene === 'end' && now - since >= untilLast(END_MS)) {
    go('score', now);
  } else if (scene === 'score' && now - since >= 3000) {
    level + 1 < LEVELS.length ? loadLevel(level + 1) : showRanks(now);
  }
}

// ---------- 绘制 ----------
function text(s, x, y, size, { align = 'left', bold = false, color = '#fff' } = {}) {
  ctx.font = `${bold ? 'bold ' : ''}${size}px ${FONT}`; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillStyle = color;
  ctx.fillText(s, x, y, W - 40);
}
function drawSplash(frame, alpha = 1) {
  ctx.save(); ctx.globalAlpha = alpha;
  ctx.translate(0, H); ctx.rotate(-Math.PI / 2);   // 原版开场是 480×800 竖屏图
  ctx.drawImage(img.splashBg, 0, 0);
  if (frame !== null) ctx.drawImage(img.splash, frame % 10 * 220, Math.floor(frame / 10) * 128, 220, 128, 185, 540, 220, 128);
  ctx.restore();
}
function drawBall(now) {
  const k = dialog ? 1 : Math.max(0, Math.min(1, (now - since - 1000 - acc) / TICK_MS));
  const x = (ball.px + (ball.x - ball.px) * k) / 1024, y = (ball.py + (ball.y - ball.py) * k) / 1024;
  const half = Math.trunc(1.53 * CFG.ball), t = Math.min(1, (now - since) / 500);
  ctx.globalAlpha = dialog ? 1 : 1 - (1 - t) ** 2;
  ctx.drawImage(img.ball, x - half, y - half, half * 2, half * 2);
  ctx.globalAlpha = 1;
}
const clock = ms => { const s = Math.trunc(ms / 1000); return [s / 3600, s / 60 % 60, s % 60].map(v => pad(Math.trunc(v))).join(':'); };
function drawScore() {
  text(T.level.replace('%d', level + 1), W / 2, 75, 51, { align: 'center', bold: true });
  [[T.time, clock(stats.levelTime), 210], [T.tries, stats.tries, 258], [T.total, clock(stats.totalTime), 350], [T.totalTries, stats.totalTries, 398]]
    .forEach(([k, v, y]) => { text(k, 120, y, 30, { bold: true }); text(v, W - 120, y, 30, { align: 'right', bold: true }); });
}
const RANK_BUTTONS = [[150, 380, 246, 66], [404, 380, 246, 66]];
function drawButtons(rects, labels) {
  rects.forEach(([x, y, w, h], i) => {
    ctx.fillStyle = '#4a4a4a'; ctx.beginPath(); ctx.roundRect(x, y, w, h, 5); ctx.fill();
    text(labels[i], x + w / 2, y + h / 2, 26, { align: 'center' });
  });
}
function drawRanks() {
  text(T.rank, W / 2, 60, 51, { align: 'center', bold: true });
  ranks.forEach((ms, i) => {
    const y = 140 + i * 44, mine = i === rankRow;
    if (mine) { ctx.fillStyle = '#fff'; ctx.fillRect(150, y - 21, W - 300, 42); }
    text(clock(ms), W / 2, y, 36, { align: 'center', color: mine ? '#000' : '#fff' });
  });
  drawButtons(RANK_BUTTONS, [T.restart, T.quitBtn]);
}
// ---------- 选关（原版没有） ----------
const SELECT_BUTTON = [310, 412, 180, 54], BACK_BUTTON = [20, 14, 110, 50];
const CELLS = LEVELS.map((_, i) => [24 + i % 8 * 95, 76 + Math.floor(i / 8) * 99, 87, 90]);
const thumbs = [];
function thumb(i) {
  if (thumbs[i]) return thumbs[i];
  const c = document.createElement('canvas'); c.width = 174; c.height = 104;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(buildBackground(LEVELS[i]), 0, 0, 174, 104);
  return thumbs[i] = c;
}
let done = new Set();
function drawSelect() {
  text(T.selectTitle, W / 2, 40, 32, { align: 'center', bold: true });
  drawButtons([BACK_BUTTON], [T.back]);
  let budget = 4;                                  // 每帧最多生成 4 张缩略图，避免卡顿
  CELLS.forEach(([x, y, w, h], i) => {
    ctx.fillStyle = '#2b2b2b'; ctx.beginPath(); ctx.roundRect(x, y, w, h, 5); ctx.fill();
    if (thumbs[i] || budget-- > 0) ctx.drawImage(thumb(i), x + 3, y + 3, w - 6, 50);
    text(done.has(i) ? `${i + 1} ✓` : i + 1, x + w / 2, y + 72, 24, { align: 'center', bold: true, color: done.has(i) ? '#9d3' : '#fff' });
  });
}
const BUTTONS = [[180, 270, 212, 60], [408, 270, 212, 60]];
const QUIT_BUTTONS = [[176, 270, 142, 60], [329, 270, 142, 60], [482, 270, 142, 60]];
const dialogButtons = () => dialog === 'quit' ? QUIT_BUTTONS : BUTTONS;
function drawDialog() {
  ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#2b2b2b'; ctx.strokeStyle = '#777'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(160, 130, 480, 220, 8); ctx.fill(); ctx.stroke();
  text('Teeter', 184, 162, 28, { bold: true });
  ctx.fillStyle = '#8c2'; ctx.fillRect(160, 188, 480, 2);
  text(dialog === 'quit' ? T.quit : T.cont, W / 2, 230, 26, { align: 'center' });
  drawButtons(dialogButtons(), dialog === 'quit' ? [T.yes, T.no, T.select] : [T.resume, T.restart]);
}
function draw(now) {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const t = now - since;
  if (scene === 'error') text(message, W / 2, H / 2, 24, { align: 'center' });
  else if (scene === 'loading') {
    const p = Math.max(0, Math.min(1, loaded / toLoad));
    text(`${T.loading} ${Math.floor(p * 100)}%`, W / 2, 215, 24, { align: 'center' });
    ctx.fillStyle = '#333'; ctx.fillRect(250, 245, 300, 8);
    ctx.fillStyle = '#8c2'; ctx.fillRect(250, 245, 300 * p, 8);
  }
  else if (scene === 'title') {
    drawSplash(null);
    drawButtons([SELECT_BUTTON], [T.select]);
    text(message || T.start, W / 2, 370, message ? 20 : 26, { align: 'center', color: message ? '#fc6' : '#ddd' });
  } else if (scene === 'splash') {
    const a = t - 500, fade = (a - untilLast(SPLASH_MS) - 500) / 1000;
    drawSplash(a < 0 ? null : frameAt(SPLASH_MS, a), 1 - Math.max(0, Math.min(1, fade)));
  } else if (scene === 'score') drawScore();
  else if (scene === 'rank') drawRanks();
  else if (scene === 'select') drawSelect();
  else {
    ctx.drawImage(bg, 0, 0);
    if (scene === 'play') drawBall(now);
    if (scene === 'hole') {
      const [x, y] = LEVELS[level].holes[ball.holeIndex], half = Math.trunc(1.333 * CFG.ball);
      ctx.save(); ctx.translate(x, y); ctx.rotate(-ball.holeDegree() * Math.PI / 180);
      ctx.drawImage(img.holeAnim, frameAt(HOLE_MS, t) * 40, 0, 40, 40, -half, -half, half * 2, half * 2); ctx.restore();
    }
    if (scene === 'end') {
      const [x, y] = LEVELS[level].end, half = Math.trunc(2.13 * CFG.ball);
      ctx.drawImage(img.endAnim, frameAt(END_MS, t) * 100, 0, 100, 100, x - half, y - half, half * 2, half * 2);
    }
    if (dialog) drawDialog();
  }
}

// ---------- 布局：竖屏时把画面顺时针转 90°，等同原版“机身顶端朝左”的横屏 ----------
let rotated = false, scale = 1;
function layout() {
  const w = innerWidth, h = innerHeight; rotated = h > w;
  scale = Math.min((rotated ? h : w) / W, (rotated ? w : h) / H);
  canvas.style.width = W * scale + 'px'; canvas.style.height = H * scale + 'px';
  canvas.style.transform = `translate(-50%,-50%) rotate(${rotated ? 90 : 0}deg)`;
}
addEventListener('resize', layout); addEventListener('orientationchange', layout); layout();
function toGame(e) {
  const dx = (e.clientX - innerWidth / 2) / scale, dy = (e.clientY - innerHeight / 2) / scale;
  return rotated ? [dy + W / 2, -dx + H / 2] : [dx + W / 2, dy + H / 2];
}

let wake = null, asking = false;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause('continue'); save(); }
  else if (!['title', 'loading', 'error', 'select'].includes(scene)) { keepAwake(); audio.ctx?.resume().catch(() => {}); }
});

addEventListener('pagehide', save);

// 申请传感器权限和解锁声音，必须在点击手势里同步调用
async function start(next) {
  if (asking) return;
  asking = true;
  unlockAudio();
  const ok = await askMotion(); asking = false;
  if (!ok) { message = T.denied; go('title'); return; }
  message = ''; keepAwake();
  if (isTouch && !isIOS) {
    document.documentElement.requestFullscreen?.().then(() => screen.orientation.lock('landscape')).catch(() => {});
  }
  next();
  if (isTouch) setTimeout(() => {
    if (!sensorSeen) { message = T.nosensor; dialog = null; go('title'); }
  }, 2500);
}
const hit = (rects, e) => {
  const [x, y] = toGame(e);
  return rects.findIndex(([bx, by, w, h]) => x >= bx && x <= bx + w && y >= by && y <= by + h);
};
canvas.addEventListener('click', e => {
  if (dialog) {
    const i = hit(dialogButtons(), e);
    if (i >= 0) answer(i);
    unlockAudio();
  } else if (scene === 'title') {
    if (hit([SELECT_BUTTON], e) === 0) go('select');
    else start(() => { splashSound = false; go('splash'); });
  } else if (scene === 'select') {
    if (hit([BACK_BUTTON], e) === 0) return go('title');
    const i = hit(CELLS, e);
    if (i >= 0) start(() => newGame(i));
  } else if (scene === 'play') pause('quit');
  else if (scene === 'rank') {
    const i = hit(RANK_BUTTONS, e);
    if (i === 0) newGame(); else if (i === 1) go('title');
  }
});

function loop(now) { update(now); draw(now); requestAnimationFrame(loop); }
requestAnimationFrame(loop);
loadImages().then(() => go('title'), e => { console.error(e); message = T.fail; go('error'); });

if (new URLSearchParams(location.search).has('debug')) window.teeter = { load: loadLevel, get level() { return level; }, get dialog() { return dialog; }, get ball() { return ball; }, get scene() { return scene; }, get stats() { return stats; }, audio };
