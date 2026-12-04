import './style.css';
import { PRESETS } from './skins/index.ts';
import { compileSkin, type SkinArt } from './render/compile.ts';
import { Renderer, SkinView } from './render/renderer.ts';
import { Game, type Input } from './game/engine.ts';
import { Bot } from './game/bot.ts';
import { Audio } from './game/audio.ts';
import { H, MAX_W, MIN_W, STEP_MS } from './game/constants.ts';
import { textSvg } from './core/font.ts';
import { contrast } from './core/color.ts';
import { thumbnail } from './ui/thumbs.ts';
import { Designer } from './ui/designer.ts';
import { buildCustomArt, decodeSkin, encodeSkin, fromPreset, newId, type CustomSkin } from './skins/custom.ts';

// ---------------------------------------------------------------- storage

const store = {
  get<T>(k: string, fallback: T): T {
    try {
      const v = localStorage.getItem(k);
      return v === null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(k: string, v: unknown): void {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode or storage full: the game still works, it just forgets */
    }
  },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------- skins

const presetMap = new Map(PRESETS.map((p) => [p.id, p]));
let customs: CustomSkin[] = store.get<CustomSkin[]>('dino.custom', []).filter((c) => c?.v === 1);
const arts = new Map<string, SkinArt>();

interface Entry {
  id: string;
  name: string;
}

const entries = (): Entry[] => [
  { id: 'original', name: presetMap.get('original')?.name ?? 'Original' },
];

function art(id: string): SkinArt {
  let a = arts.get(id);
  if (!a) {
    const p = presetMap.get(id);
    const c = customs.find((x) => x.id === id);
    a = p ? compileSkin(p) : c ? buildCustomArt(c, presetMap) : art('original');
    arts.set(id, a);
  }
  return a;
}

// Shared links carry a whole custom skin in the hash.
let imported: CustomSkin | null = null;
let importedNew = false;
{
  const m = location.hash.match(/skin=([A-Za-z0-9_-]+)/);
  if (m) {
    const c = await decodeSkin(m[1]);
    if (c) {
      importedNew = !customs.some((x) => x.id === c.id);
      if (importedNew) customs.push(c);
      store.set('dino.custom', customs);
      imported = c;
    }
    history.replaceState(null, '', location.pathname + location.search);
  }
}

// A ?skin=<id> link opens that skin (a preset, or a custom skin already saved here).
let currentId = 'original';
store.set('dino.skin', currentId);

// ---------------------------------------------------------------- links

/** The link that opens a skin: ?skin=<id> for a preset; a custom skin travels whole in the hash. */
async function skinUrl(id: string): Promise<string> {
  const url = new URL(location.href);
  const c = customs.find((x) => x.id === id);
  if (c) {
    url.searchParams.delete('skin');
    url.hash = `skin=${await encodeSkin({ ...c, name: c.name.trim() || 'Untitled skin' })}`;
  } else {
    url.searchParams.set('skin', id);
    url.hash = '';
  }
  return url.href;
}

/** Keeps the address bar on the skin being played, so it can be copied and shared as is. */
let urlSeq = 0;
async function syncUrl(id: string): Promise<void> {
  const seq = ++urlSeq;
  const href = await skinUrl(id);
  if (seq === urlSeq && href !== location.href) history.replaceState(null, '', href);
}

// ---------------------------------------------------------------- game

const canvas = $<HTMLCanvasElement>('game');

const gameOverButton = $<HTMLButtonElement>('gameOverImage');
const gameOverImage = $<HTMLImageElement>('gameOverImageContent');
const gameOverImagePaths = ['/game-over/1.jpg', '/game-over/2.jpg'];
let gameOverRestartPending = false;
type LoadedGameOverImage = { src: string; url: string };
let loadedGameOverImages: LoadedGameOverImage[] = [];
let lastGameOverImageSrc = '';

async function preloadGameOverImage(src: string): Promise<LoadedGameOverImage | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let objectUrl = '';

    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 12000);

      let response: Response;
      try {
        response = await fetch(src, {
          cache: 'force-cache',
          credentials: 'same-origin',
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timer);
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const blob = await response.blob();
      if (!blob.size || !blob.type.startsWith('image/')) {
        throw new Error('图片文件无效');
      }

      objectUrl = URL.createObjectURL(blob);

      const image = new Image();
      image.src = objectUrl;
      await image.decode();

      if (!image.naturalWidth || !image.naturalHeight) {
        throw new Error('图片解码尺寸无效');
      }

      return { src, url: objectUrl };
    } catch (error) {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      console.warn(`死亡图片加载失败（${attempt}/3）：${src}`, error);

      if (attempt < 3) {
        await new Promise(resolve => window.setTimeout(resolve, attempt * 500));
      }
    }
  }

  return null;
}

const gameOverImageLoad = Promise.all(
  gameOverImagePaths.map(src => preloadGameOverImage(src))
).then(results => {
  loadedGameOverImages = results.filter(
    (image): image is LoadedGameOverImage => image !== null
  );
  return loadedGameOverImages;
});

function showGameOverImage(): void {
  const candidates = loadedGameOverImages.filter(
    image => image.src !== lastGameOverImageSrc
  );
  const pool = candidates.length ? candidates : loadedGameOverImages;
  const selected = pool.length
    ? pool[Math.floor(Math.random() * pool.length)]
    : null;

  const hint = gameOverButton.querySelector('span');

  if (selected) {
    gameOverImage.src = selected.url;
    gameOverImage.hidden = false;
    lastGameOverImageSrc = selected.src;
    if (hint) hint.textContent = '点击图片重新开始';
  } else {
    gameOverImage.removeAttribute('src');
    gameOverImage.hidden = true;
    if (hint) hint.textContent = '图片暂时无法加载，点击此处重新开始';
  }

  gameOverButton.hidden = false;
  gameOverRestartPending = false;
}
function hideGameOverImage(): void {
  gameOverButton.hidden = true;
  gameOverRestartPending = false;
}

const stage = $('stage');
const renderer = new Renderer(canvas);
const game = new Game(art(currentId));
game.hi = store.get('dino.hi', 0);
const bot = new Bot();
const audio = new Audio();
const startSound = new window.Audio('/audio/start.m4a');
startSound.preload = 'auto';

audio.muted = store.get('dino.muted', false);
let autoplay = store.get('dino.autoplay', false);
let view = new SkinView(game.art, renderer.W);
let prevView: SkinView | null = null;
let switchT = 1;
let nightMix = 0;
let designing = false;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

const human = {
  jump: false,
  down: false,
  jumpPressed: false,
  downPressed: false,
  consume(): Input {
    const i = { jump: this.jump, jumpPressed: this.jumpPressed, down: this.down, downPressed: this.downPressed };
    this.jumpPressed = false;
    this.downPressed = false;
    return i;
  },
};

/** Dev-only: lets a capture script pause the real-time loop and step it itself. */
const hooks = { held: false, onEvent: null as ((ev: string, preset: string) => void) | null };

function tick(): void {
  if (gameOverRestartPending && game.state === 'over' && game.overFrames >= 24) {
    human.jump = false;
    human.jumpPressed = true;
    gameOverRestartPending = false;
  }

  const inp = autoplay || designing ? bot.decide(game) : human.consume();
  game.step(inp);
  for (const ev of game.events) {
    hooks.onEvent?.(ev, game.art.sound);
    if (ev === 'start') hideGameOverImage();
    if (ev === 'crash') {
      showGameOverImage();
      store.set('dino.hi', game.hi);
    }
    if (ev === 'jump') audio.play('jump', game.art.sound);
    else if (ev === 'score') audio.playFile('score');
    else if (ev === 'duck') audio.playFile('duck');
    else if (ev === 'land') renderer.puff(game.art.day.ink);
    else if (ev === 'crash') {
      audio.playFile('crash');
      store.set('dino.hi', game.hi);
    }
  }
  game.events.length = 0;
  const speed = game.state === 'running' ? game.speed : 0;
  view.update(speed, renderer.W, nightMix);
  prevView?.update(speed, renderer.W, nightMix);
  const target = game.night ? 1 : 0;
  if (nightMix !== target) nightMix = target > nightMix ? Math.min(1, nightMix + 1 / 50) : Math.max(0, nightMix - 1 / 50);
  if (switchT < 1) {
    switchT = Math.min(1, switchT + 1 / 26);
    if (switchT >= 1) prevView = null;
  }
}

let last = performance.now();
let acc = 0;
function render(): void {
  const e = switchT * switchT * (3 - 2 * switchT);
  renderer.frame(game, view, prevView, e, nightMix, game.state === 'running' ? game.speed : 0);
}

function frame(now: number): void {
  if (hooks.held) {
    last = now;
    requestAnimationFrame(frame);
    return;
  }
  acc += Math.min(100, now - last);
  last = now;
  let steps = 0;
  while (acc >= STEP_MS && steps < 6) {
    tick();
    acc -= STEP_MS;
    steps++;
  }
  if (steps === 6) acc = 0;
  render();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- layout

function layout(): void {
  const cssW = stage.clientWidth;
  const cssH = stage.clientHeight;
  if (!cssW || !cssH) return;

  // Keep the original game proportions while using the largest possible area.
  const scale = Math.min(cssW / MAX_W, cssH / H);
  const worldW = Math.max(MIN_W, Math.min(MAX_W, Math.floor(cssW / scale)));
  const displayW = worldW * scale;

  canvas.style.width = `${displayW}px`;
  canvas.style.height = `${H * scale}px`;

  if (worldW !== renderer.W) {
    renderer.resize(worldW);
    game.worldW = worldW;
    view = new SkinView(view.art, worldW);
    prevView = null;
  }
}
new ResizeObserver(layout).observe(stage);
window.addEventListener('resize', layout);

// ---------------------------------------------------------------- theme + now playing

const root = document.documentElement;
const meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement;

function theme(a: SkinArt): void {
  const { bg, fg, accent } = a.ui;
  root.style.setProperty('--bg', bg);
  root.style.setProperty('--fg', fg);
  root.style.setProperty('--accent', accent);
  root.style.setProperty('--on-accent', contrast(accent, '#ffffff') > contrast(accent, '#111111') ? '#ffffff' : '#111111');
  meta.content = bg;
}

function nowPlaying(a: SkinArt): void {
  const name = $('skinName');
  name.innerHTML = textSvg(a.name.toUpperCase());
  name.setAttribute('aria-label', a.name);
  $('skinTag').textContent = a.tagline;
  $('edit').hidden = !a.custom || designing;
  $('make').hidden = designing;
  $('share').hidden = designing;
  for (const t of rail.querySelectorAll<HTMLElement>('.tile[data-id]')) t.setAttribute('aria-current', String(t.dataset.id === a.id));
}

function applySkin(a: SkinArt, animate: boolean): void {
  const old = view;
  prevView = animate && !reduced.matches ? old : null;
  view = new SkinView(a, renderer.W);
  if (!animate) view.decor = old.decor.map((d) => ({ ...d }));
  switchT = prevView ? 0 : 1;
  game.art = a;
  theme(a);
  nowPlaying(a);
}

function setSkin(id: string, animate = true): void {
  if (id !== 'original') return;
  // A saved draft is already on screen under its final id, so compare with currentId too.
  if (id === currentId && id === game.art.id && !designing) return;
  currentId = id;
  store.set('dino.skin', id);
  void syncUrl(id);
  const a = art(id);
  applySkin(a, animate);
  audio.play('switch', a.sound);
}

function stepSkin(dir: number): void {
  const list = entries();
  const i = list.findIndex((e) => e.id === currentId);
  setSkin(list[(i + dir + list.length) % list.length].id);
  (rail.querySelector(`[data-id="${CSS.escape(currentId)}"]`) as HTMLElement | null)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
}

// ---------------------------------------------------------------- rail

const rail = $('rail');
let thumbQueue: (() => void)[] = [];
const idle = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(() => fn(), { timeout: 400 }) : setTimeout(fn, 30));
function pumpThumbs(): void {
  const job = thumbQueue.shift();
  if (!job) return;
  job();
  idle(pumpThumbs);
}

function buildRail(): void {
  rail.replaceChildren();
  thumbQueue = [];
  entries().forEach((e, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tile';
    b.dataset.id = e.id;
    b.setAttribute('aria-current', String(e.id === currentId));
    b.setAttribute('aria-label', `${e.name}${i < 10 ? `, key ${(i + 1) % 10}` : ''}`);
    const cv = document.createElement('canvas');
    cv.width = 84;
    cv.height = 44;
    const lab = document.createElement('span');
    lab.className = 'label';
    lab.innerHTML = `<b></b><span class="num" aria-hidden="true">${i < 10 ? (i + 1) % 10 : ''}</span>`;
    lab.querySelector('b')!.textContent = e.name;
    b.append(cv, lab);
    b.addEventListener('click', () => setSkin(e.id));
    rail.append(b);
    thumbQueue.push(() => thumbnail(art(e.id), cv));
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tile add';
  add.innerHTML = '<svg viewBox="0 0 7 7" aria-hidden="true" shape-rendering="crispEdges"><path d="M3 0h1v3h3v1H4v3H3V4H0V3h3z" fill="currentColor"/></svg><span>New skin</span>';
  add.addEventListener('click', () => openDesigner());
  rail.append(add);
  idle(pumpThumbs);
}

// ---------------------------------------------------------------- designer

let autoplayBefore = false;
let beforeId = currentId;

const designer = new Designer($('designer'), {
  presets: PRESETS,
  presetArt: art,
  preview(c) {
    applySkin(buildCustomArt(c, presetMap), false);
  },
  save(c) {
    const clean = { ...c, name: c.name.trim() || 'Untitled skin' };
    const i = customs.findIndex((x) => x.id === clean.id);
    if (i >= 0) customs[i] = clean;
    else customs.push(clean);
    store.set('dino.custom', customs);
    arts.set(clean.id, buildCustomArt(clean, presetMap));
    closeDesigner();
    buildRail();
    setSkin(clean.id, false);
    void syncUrl(clean.id);
    toast(`Saved ${clean.name}. It's in your skins now.`);
  },
  remove(id) {
    customs = customs.filter((x) => x.id !== id);
    store.set('dino.custom', customs);
    arts.delete(id);
    if (beforeId === id) beforeId = 'original';
    closeDesigner();
    buildRail();
    setSkin(beforeId, false);
    toast('Skin deleted.');
  },
  close() {
    closeDesigner();
    setSkin(beforeId, false);
  },
  async shareUrl(c) {
    return `${location.origin}${location.pathname}#skin=${await encodeSkin({ ...c, name: c.name.trim() || 'Untitled skin' })}`;
  },
  currentArt: () => game.art,
  toast,
});

function openDesigner(existing?: CustomSkin): void {
  if (designing) return;
  beforeId = currentId;
  const cur = customs.find((c) => c.id === currentId);
  const draft: CustomSkin = existing
    ? structuredClone(existing)
    : cur
      ? { ...structuredClone(cur), id: newId(), name: `${cur.name} copy`.slice(0, 22) }
      : fromPreset(presetMap.get(currentId) ?? PRESETS[0]);
  designing = true;
  autoplayBefore = autoplay;
  document.body.classList.add('designing');
  designer.open(draft, !!existing);
  applySkin(buildCustomArt(draft, presetMap), true);
  layout();
  if (window.innerWidth <= 760) window.scrollTo({ top: 0 });
}

function closeDesigner(): void {
  designing = false;
  designer.hide();
  document.body.classList.remove('designing');
  autoplay = autoplayBefore;
  syncAutoplay();
  layout();
}

$('make').addEventListener('click', () => openDesigner());
$('share').addEventListener('click', async () => {
  const url = await skinUrl(currentId);
  try {
    await navigator.clipboard.writeText(url);
    toast(`Link to ${game.art.name} copied.`);
  } catch {
    // No clipboard access (an insecure page or a denied permission): the address bar has the same link.
    toast('Copy the link from the address bar to share this skin.');
  }
});
$('edit').addEventListener('click', () => {
  const c = customs.find((x) => x.id === currentId);
  if (c) openDesigner(c);
});

// ---------------------------------------------------------------- toggles

const autoplayBox = $<HTMLInputElement>('autoplay');
const soundBtn = $('sound');

function syncAutoplay(): void {
  autoplayBox.checked = autoplay;
}
function setAutoplay(on: boolean, note?: string): void {
  autoplay = on;
  store.set('dino.autoplay', on);
  syncAutoplay();
  if (note) toast(note);
}
autoplayBox.addEventListener('change', () => setAutoplay(autoplayBox.checked));

function syncSound(): void {
  soundBtn.setAttribute('aria-pressed', String(!audio.muted));
}
soundBtn.addEventListener('click', () => {
  audio.unlock();
  audio.muted = !audio.muted;
  store.set('dino.muted', audio.muted);
  syncSound();
});

// ---------------------------------------------------------------- input

function takeOver(): void {
  if (autoplay) setAutoplay(false, 'Autoplay off. You have the controls.');
}
gameOverButton.addEventListener('click', () => {
  if (game.state !== 'over') return;
  takeOver();
  human.jump = false;
  human.jumpPressed = false;
  gameOverRestartPending = true;
});

function pressJump(): void {
  if (!human.jump) human.jumpPressed = true;
  human.jump = true;
  takeOver();
}
function pressDown(): void {
  if (!human.down) human.downPressed = true;
  human.down = true;
  takeOver();
}
const releaseJump = () => (human.jump = false);
const releaseDown = () => (human.down = false);

const JUMP = new Set(['Space', 'ArrowUp', 'KeyW']);
const DUCK = new Set(['ArrowDown', 'KeyS']);

window.addEventListener('keydown', (e) => {
  audio.unlock();
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target instanceof Element ? e.target : document.body;
  if (e.key === 'Escape' && designing) {
    designer.isOpen && $('designer').querySelector<HTMLButtonElement>('.d-head .btn')?.click();
    return;
  }
  if (designing || t.closest('input, textarea, select, [contenteditable]')) return;
  if (e.code === 'Space' && t.closest('button, a, summary')) return; // keep Space for focused controls
  if (JUMP.has(e.code)) {
    e.preventDefault();
    if (!e.repeat) pressJump();
  } else if (DUCK.has(e.code)) {
    e.preventDefault();
    pressDown();
  } else if (e.code === 'ArrowLeft' || e.code === 'BracketLeft') {
    e.preventDefault();
    stepSkin(-1);
  } else if (e.code === 'ArrowRight' || e.code === 'BracketRight') {
    e.preventDefault();
    stepSkin(1);
  } else if (e.code === 'KeyA') setAutoplay(!autoplay, autoplay ? undefined : 'Autoplay on. Press A or any jump key to take over.');
  else if (e.code === 'KeyM') soundBtn.click();
  else if (/^Digit\d$/.test(e.code)) {
    const n = Number(e.code.slice(5));
    const target = entries()[n === 0 ? 9 : n - 1];
    if (target) setSkin(target.id);
  }
});

window.addEventListener('keyup', (e) => {
  if (JUMP.has(e.code)) releaseJump();
  if (DUCK.has(e.code)) releaseDown();
});

window.addEventListener('blur', () => {
  releaseJump();
  releaseDown();
});

// Pointer clicks shouldn't leave focus on buttons, or Space would press them instead of jumping.
document.addEventListener('click', (e) => {
  if (e.detail > 0 && (e.target as HTMLElement).closest('.page button, .page label')) (document.activeElement as HTMLElement | null)?.blur();
});

let swipeY = 0;
canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  audio.unlock();
  if (e.pointerType === 'touch') {
    game.touchLanes = true;
    renderer.touchHint = true;
  }
  if (designing) return;
  canvas.setPointerCapture(e.pointerId);
  swipeY = e.clientY;
  pressJump();
});
canvas.addEventListener('pointermove', (e) => {
  if (canvas.hasPointerCapture(e.pointerId) && e.clientY - swipeY > 22) pressDown();
});
const endCanvas = () => {
  releaseJump();
  releaseDown();
};
canvas.addEventListener('pointerup', endCanvas);
canvas.addEventListener('pointercancel', endCanvas);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function pad(id: string, down: () => void, up: () => void): void {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    audio.unlock();
    game.touchLanes = e.pointerType === 'touch' || game.touchLanes;
    renderer.touchHint = true;
    el.setPointerCapture(e.pointerId);
    el.classList.add('held');
    if (!designing) down();
  });
  const end = () => {
    el.classList.remove('held');
    up();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
pad('padJump', pressJump, releaseJump);
pad('padDuck', pressDown, releaseDown);

$('prev').addEventListener('click', () => stepSkin(-1));
$('next').addEventListener('click', () => stepSkin(1));

// ---------------------------------------------------------------- toast

let toastTimer = 0;
function toast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------------------------------------------------------------- boot

$('wordmark').textContent = '皮特快跑';
renderer.touchHint = matchMedia('(pointer: coarse)').matches;
game.touchLanes = renderer.touchHint;
syncAutoplay();
syncSound();
layout();
buildRail();
applySkin(game.art, false);
void syncUrl(currentId);
if (imported && importedNew) toast(`Added ${imported.name} from a shared link.`);
// Render the initial scene, but do not start the game loop yet.
render();

const loadingOverlay = $('loadingOverlay');
const loadingStatus = $('loadingStatus');
const loadingProgress = $('loadingProgress');
const startButton = $('startGame') as HTMLButtonElement;

function waitForAudio(sound: HTMLAudioElement): Promise<void> {
  return new Promise((resolve) => {
    if (sound.readyState >= 2) {
      resolve();
      return;
    }
    const finish = () => resolve();
    sound.addEventListener('loadeddata', finish, { once: true });
    sound.addEventListener('error', finish, { once: true });
    window.setTimeout(finish, 10000);
    sound.load();
  });
}



loadingStatus.textContent = '正在加载人物图片、死亡图片和游戏资源…';
loadingProgress.style.width = '10%';

void Promise.all([
  waitForAudio(startSound),
  audio.preloadFiles(),
  document.fonts.ready,
  renderer.waitForImages(),
  gameOverImageLoad,
]).then(() => {
  loadingProgress.style.width = '100%';
  loadingStatus.textContent = '所有图片和游戏资源加载完成，准备好开始了吗？';
  startButton.textContent = '开始游戏';
  startButton.disabled = false;
}).catch((error: unknown) => {
  console.error(error);
  loadingStatus.textContent = '图片或游戏资源加载失败，请检查网络后刷新页面重试。';
  startButton.textContent = '加载失败';
  startButton.disabled = true;
});

startButton.addEventListener('click', async () => {
  if (startButton.disabled) return;

  startButton.disabled = true;
  startButton.textContent = '正在播放…';
  loadingStatus.textContent = '启动音乐播放中，请稍候…';

  audio.unlock();
  startSound.currentTime = 0;

  const ended = new Promise<void>((resolve, reject) => {
    startSound.addEventListener('ended', () => resolve(), { once: true });
    startSound.addEventListener('error', () => reject(new Error('启动音频播放失败')), { once: true });
  });

  try {
    await startSound.play();
    await ended;

    loadingOverlay.hidden = true;
    last = performance.now();
    acc = 0;
    requestAnimationFrame(frame);
  } catch {
    loadingStatus.textContent = '启动音乐播放失败，请检查音频文件或网络后重试。';
    startButton.textContent = '重新播放';
    startButton.disabled = false;
  }
});

// Debug handle for automated checks.
(window as unknown as { __dino: unknown }).__dino = {
  game, setSkin, entries,
  get autoplay() { return autoplay; },
  shareLink: async (id: string) => {
    const c = customs.find((x) => x.id === id);
    return c ? `${location.origin}${location.pathname}#skin=${await encodeSkin(c)}` : null;
  },
  hooks,
  /** Advances the game exactly one tick and draws it (used while hooks.held). */
  step: () => {
    tick();
    render();
  },
  canvas,
};

if (import.meta.env.DEV && new URLSearchParams(location.search).has('capture')) void import('./demo-capture.ts');
