export type HalftoneDirection = 'complete' | 'undo' | 'delete';
type CardDirection = HalftoneDirection | 'restore-delete';
export type ThemeMode = 'dark' | 'light';

export const TOAST_COMPLETE_MS = 900;
export const TOAST_UNDO_MS = 680;
export const TODO_COMPLETE_MS = 1040;
export const TODO_UNDO_MS = 980;
export const TODO_DELETE_MS = 560;
export const TODO_RESTORE_DELETE_MS = 620;

const HALFTONE_PITCH = 6;
const HALFTONE_MAX_R = 2.08;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function detectThemeMode(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content;
    if (meta === 'dark' || meta === 'light') return meta;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(u: number): number {
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutQuad(u: number): number {
  return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
}

function easeSwipe(u: number): number {
  return u < 0.5 ? 2.1 * u * u : 1 - Math.pow(-2 * u + 2, 2.1) / 2;
}

function easeStroke(u: number): number {
  if (u < 0.36) {
    const k = u / 0.36;
    return 0.33 * (1 - Math.pow(1 - k, 2.1));
  }
  const k = (u - 0.36) / 0.64;
  return 0.33 + 0.67 * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2.2) / 2);
}

function cellHash(ix: number, iy: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function fieldNoise(x: number, y: number, tSec: number): number {
  return (
    0.5 * Math.sin(x * 0.042 + y * 0.075 - tSec * 3.8) +
    0.32 * Math.cos(x * 0.088 - y * 0.11 + tSec * 5.2) +
    0.18 * Math.sin((x + y) * 0.14 - tSec * 7.0)
  );
}

function sampleHalftoneColor(energy: number, mode: ThemeMode, dir: CardDirection): string {
  if (dir === 'delete' || dir === 'restore-delete') {
    if (mode === 'light') {
      if (energy < 0.45) {
        const k = energy / 0.45;
        return `rgb(${Math.round(248 - 31 * k)}, ${Math.round(196 - 128 * k)}, ${Math.round(196 - 128 * k)})`;
      }
      if (energy < 0.84) {
        const k = (energy - 0.45) / 0.39;
        return `rgb(${Math.round(217 - 57 * k)}, ${Math.round(68 - 36 * k)}, ${Math.round(68 - 36 * k)})`;
      }
      const k = (energy - 0.84) / 0.16;
      return `rgb(${Math.round(160 - 28 * k)}, ${Math.round(32 - 12 * k)}, ${Math.round(32 - 12 * k)})`;
    }
    if (energy < 0.42) {
      const k = energy / 0.42;
      return `rgb(${Math.round(98 + 131 * k)}, ${Math.round(24 + 67 * k)}, ${Math.round(28 + 63 * k)})`;
    }
    if (energy < 0.8) {
      const k = (energy - 0.42) / 0.38;
      return `rgb(${Math.round(229 + 21 * k)}, ${Math.round(91 + 65 * k)}, ${Math.round(91 + 65 * k)})`;
    }
    const k = (energy - 0.8) / 0.2;
    return `rgb(${Math.round(250 + 5 * k)}, ${Math.round(156 + 66 * k)}, ${Math.round(156 + 66 * k)})`;
  }

  if (dir === 'undo') {
    if (mode === 'light') {
      if (energy < 0.45) {
        const k = energy / 0.45;
        return `rgb(${Math.round(246 - 29 * k)}, ${Math.round(216 - 82 * k)}, ${Math.round(168 - 134 * k)})`;
      }
      if (energy < 0.84) {
        const k = (energy - 0.45) / 0.39;
        return `rgb(${Math.round(217 - 65 * k)}, ${Math.round(134 - 52 * k)}, ${Math.round(34 - 24 * k)})`;
      }
      const k = (energy - 0.84) / 0.16;
      return `rgb(${Math.round(152 - 32 * k)}, ${Math.round(82 - 22 * k)}, ${Math.round(10 - 6 * k)})`;
    }
    if (energy < 0.42) {
      const k = energy / 0.42;
      return `rgb(${Math.round(94 + 138 * k)}, ${Math.round(52 + 109 * k)}, ${Math.round(10 + 52 * k)})`;
    }
    if (energy < 0.8) {
      const k = (energy - 0.42) / 0.38;
      return `rgb(${Math.round(232 + 19 * k)}, ${Math.round(161 + 50 * k)}, ${Math.round(62 + 79 * k)})`;
    }
    const k = (energy - 0.8) / 0.2;
    return `rgb(${Math.round(251 + 4 * k)}, ${Math.round(211 + 31 * k)}, ${Math.round(141 + 73 * k)})`;
  }

  if (mode === 'light') {
    if (energy < 0.45) {
      const k = energy / 0.45;
      return `rgb(${Math.round(156 - 140 * k)}, ${Math.round(230 - 52 * k)}, ${Math.round(202 - 84 * k)})`;
    }
    if (energy < 0.84) {
      const k = (energy - 0.45) / 0.39;
      return `rgb(${Math.round(16 - 10 * k)}, ${Math.round(178 - 72 * k)}, ${Math.round(118 - 48 * k)})`;
    }
    const k = (energy - 0.84) / 0.16;
    return `rgb(${Math.round(6 - 3 * k)}, ${Math.round(106 - 26 * k)}, ${Math.round(70 - 18 * k)})`;
  }
  if (energy < 0.42) {
    const k = energy / 0.42;
    return `rgb(${Math.round(7 + 9 * k)}, ${Math.round(71 + 107 * k)}, ${Math.round(49 + 69 * k)})`;
  }
  if (energy < 0.8) {
    const k = (energy - 0.42) / 0.38;
    return `rgb(${Math.round(16 + 42 * k)}, ${Math.round(178 + 50 * k)}, ${Math.round(118 + 46 * k)})`;
  }
  const k = (energy - 0.8) / 0.2;
  return `rgb(${Math.round(58 + 140 * k)}, ${Math.round(228 + 27 * k)}, ${Math.round(164 + 70 * k)})`;
}

function drawDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
) {
  const d = r * 2;
  const cr = Math.min(r * 0.45, 0.75);
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(x - r, y - r, d, d, cr);
    ctx.fill();
  } else {
    ctx.fillRect(x - r, y - r, d, d);
  }
}

export function drawHalftoneWave(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  padX: number,
  padY: number,
  frontX: number,
  sweepU: number,
  mode: ThemeMode,
  dir: CardDirection,
  tSec: number,
  trailW = 62,
  leadW = 22,
) {
  ctx.clearRect(0, 0, w + padX * 2, h + padY * 2);
  if (sweepU <= 0 || sweepU >= 1) return;

  const masterEnv = Math.min(1, sweepU / 0.11) * Math.min(1, (1 - sweepU) / 0.16);
  if (masterEnv <= 0.01) return;

  const cols = Math.ceil((w + 20) / HALFTONE_PITCH);
  const rows = Math.ceil((h + 16) / HALFTONE_PITCH);
  const startX = -10;
  const startY = -8;
  const halfH = h * 0.5;
  const dirSign = dir === 'complete' || dir === 'restore-delete' ? 1 : -1;

  for (let iy = 0; iy <= rows; iy++) {
    const y = startY + iy * HALFTONE_PITCH;
    const dyOut = Math.max(0, Math.abs(y - halfH) - (halfH - 2));
    const vEnv = Math.exp(-(dyOut * dyOut) / 46);
    if (vEnv < 0.04) continue;

    for (let ix = 0; ix <= cols; ix++) {
      const x = startX + ix * HALFTONE_PITCH;
      const dxL = Math.max(0, -x);
      const dxR = Math.max(0, x - w);
      const hEnv = Math.exp(-((dxL * dxL + dxR * dxR) / 64));
      if (hEnv < 0.04) continue;

      const slant = (y - halfH) * 0.22 * dirSign;
      const localFront = frontX + slant + fieldNoise(x, y, tSec * dirSign) * 10;
      const along = (x - localFront) * dirSign;

      const wave =
        along >= 0
          ? Math.exp(-(along * along) / (2 * leadW * leadW))
          : Math.exp(-(along * along) / (2 * trailW * trailW));
      if (wave < 0.03) continue;

      const h1 = cellHash(ix, iy);
      const h2 = cellHash(ix + 131, iy + 57);
      const shimmer = 0.74 + 0.26 * Math.sin(tSec * 9.0 + h2 * 6.283);

      let energy = wave * vEnv * hEnv * masterEnv * 1.03;
      energy = Math.max(0, (energy - (1 - wave) * 0.26 * h1) * (0.78 + 0.32 * h1) * shimmer);
      if (energy < 0.055) continue;

      const ce = Math.min(1, energy);
      const r = HALFTONE_MAX_R * (0.28 + 0.72 * Math.pow(ce, 0.72));
      if (r < 0.34) continue;

      ctx.fillStyle = sampleHalftoneColor(ce, mode, dir);
      ctx.globalAlpha = Math.min(0.95, 0.24 + 0.76 * Math.pow(ce, 0.74));
      drawDot(ctx, padX + x, padY + y, r);
    }
  }
  ctx.globalAlpha = 1;
}

function setSurfaceMask(
  el: HTMLElement,
  frontX: number,
  w: number,
  sweepU: number,
  dir: CardDirection,
  modeType: 'dissolve' | 'materialize',
) {
  if (sweepU <= 0) {
    el.style.webkitMaskImage = 'none';
    el.style.maskImage = 'none';
    el.style.opacity = modeType === 'materialize' ? '0' : '1';
    return;
  }
  const feather = 26;
  const p0 = ((frontX - feather) / w) * 100;
  const p1 = ((frontX + feather) / w) * 100;

  if (modeType === 'materialize') {
    const fromLeft = dir === 'restore-delete';
    if (fromLeft ? p0 >= 104 : p1 <= -4) {
      el.style.opacity = '1';
      el.style.webkitMaskImage = 'none';
      el.style.maskImage = 'none';
      return;
    }
    el.style.opacity = '1';
    const g = fromLeft
      ? `linear-gradient(102deg, #000 ${p0.toFixed(1)}%, transparent ${p1.toFixed(1)}%)`
      : `linear-gradient(78deg, transparent ${p0.toFixed(1)}%, rgba(0,0,0,0.46) ${((p0 + p1) * 0.5).toFixed(1)}%, #000 ${p1.toFixed(1)}%, #000 100%)`;
    el.style.webkitMaskImage = g;
    el.style.maskImage = g;
    return;
  }

  if (dir === 'undo' || dir === 'delete') {
    if (p1 <= -4) {
      el.style.opacity = '0';
      return;
    }
    el.style.opacity = '1';
    const g = `linear-gradient(78deg, #000 0%, #000 ${p0.toFixed(1)}%, rgba(0,0,0,0.42) ${((p0 + p1) * 0.5).toFixed(1)}%, transparent ${p1.toFixed(1)}%)`;
    el.style.webkitMaskImage = g;
    el.style.maskImage = g;
    return;
  }

  if (p0 >= 104) {
    el.style.opacity = '0';
    return;
  }
  el.style.opacity = '1';
  const g = `linear-gradient(102deg, transparent ${p0.toFixed(1)}%, rgba(0,0,0,0.42) ${((p0 + p1) * 0.5).toFixed(1)}%, #000 ${p1.toFixed(1)}%, #000 100%)`;
  el.style.webkitMaskImage = g;
  el.style.maskImage = g;
}

function sizeCanvas(canvas: HTMLCanvasElement, w: number, h: number, padX: number, padY: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const needW = Math.round((w + padX * 2) * dpr);
  const needH = Math.round((h + padY * 2) * dpr);
  if (canvas.width !== needW || canvas.height !== needH) {
    canvas.width = needW;
    canvas.height = needH;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  return ctx;
}

export interface ToastHalftoneOptions {
  stageEl: HTMLElement;
  cardEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  direction: HalftoneDirection;
  onDone: () => void;
}

/**
 * Plays the unclipped 6px Halftone Matrix Wave on a toast card.
 * Under prefers-reduced-motion: reduce, suppresses spatial scale/translation while
 * retaining the user-initiated in-place halftone wipe.
 */
export function playToastHalftoneWave({
  stageEl,
  cardEl,
  canvasEl,
  direction,
  onDone,
}: ToastHalftoneOptions): () => void {
  const reduced = prefersReducedMotion();
  const total = direction === 'undo' ? TOAST_UNDO_MS : TOAST_COMPLETE_MS;
  const sweepStart = direction === 'undo' ? 50 : reduced ? 40 : 90;
  const sweepDur = direction === 'undo' ? 550 : reduced ? 760 : 730;
  const padX = 14;
  const padY = 12;

  let rafId = 0;
  let cancelled = false;
  const t0 = performance.now();

  const cleanupStyles = () => {
    stageEl.style.transform = '';
    cardEl.style.webkitMaskImage = '';
    cardEl.style.maskImage = '';
    cardEl.style.opacity = '';
    const ctx = canvasEl.getContext('2d');
    ctx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
  };

  const step = (now: number) => {
    if (cancelled) return;
    const ms = Math.min(total, now - t0);
    const rect = cardEl.getBoundingClientRect();
    const w = Math.max(220, Math.round(rect.width));
    const h = Math.max(46, Math.round(rect.height));
    const ctx = sizeCanvas(canvasEl, w, h, padX, padY);
    const mode = detectThemeMode();

    if (!reduced) {
      let scale = 1;
      let tx = 0;
      if (direction === 'complete') {
        if (ms < 55) {
          scale = 1 - 0.013 * (ms / 55);
        } else if (ms < 135) {
          scale = 0.987 + 0.018 * Math.sin(((ms - 55) / 80) * Math.PI * 0.85);
        } else {
          const u = clamp01((ms - 135) / (total - 135));
          scale = 1 - 0.008 * u;
          tx = 10 * easeSwipe(u);
        }
      } else {
        if (ms < 45) {
          scale = 1 - 0.01 * (ms / 45);
        } else {
          const u = clamp01((ms - 45) / (total - 45));
          scale = 0.99 + 0.006 * Math.sin(u * Math.PI * 0.5);
          tx = -8 * easeSwipe(u);
        }
      }
      stageEl.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${scale.toFixed(4)})`;
    } else {
      stageEl.style.transform = 'none';
    }

    const sweepU = clamp01((ms - sweepStart) / sweepDur);
    const frontX =
      direction === 'undo'
        ? w + 36 - easeSwipe(sweepU) * (w + 92)
        : -36 + easeSwipe(sweepU) * (w + 92);

    setSurfaceMask(cardEl, frontX, w, sweepU, direction, 'dissolve');
    if (ctx) {
      drawHalftoneWave(ctx, w, h, padX, padY, frontX, sweepU, mode, direction, ms / 1000, 62, 22);
    }

    if (ms < total) {
      rafId = requestAnimationFrame(step);
    } else {
      const clearCtx = canvasEl.getContext('2d');
      clearCtx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
      onDone();
    }
  };

  rafId = requestAnimationFrame(step);

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
    cleanupStyles();
  };
}

export interface TodoCardChoreographyOptions {
  cardEl: HTMLElement;
  surfaceEl: HTMLElement;
  veilEl: HTMLElement;
  checkStageEl: HTMLElement;
  pathEl: SVGPathElement;
  sparkEl: HTMLElement;
  canvasEl: HTMLCanvasElement;
  direction: CardDirection;
  onDone: () => void;
}

/**
 * Plays the Todo Card choreography:
 * - Complete (L->R emerald, ~1040ms): light gray veil -> self-drawing calligraphic checkmark -> 6px halftone wave dissolve
 * - Undo (R->L amber, ~980ms): 6px amber halftone wave materialize -> checkmark self-retracts -> light gray veil clears
 * - Delete (R->L crimson, ~560ms): crimson veil + crisp shrink pulse -> 6px crimson halftone wave sweep from trash button
 * - Restore delete (L->R crimson, ~620ms): rebuild the row from the left, settling as the cross fades.
 * Under prefers-reduced-motion: reduce, suppresses spatial scale bounce while preserving the in-place veil/stroke/halftone wipe.
 */
export function playTodoCardChoreography({
  cardEl,
  surfaceEl,
  veilEl,
  checkStageEl,
  pathEl,
  sparkEl,
  canvasEl,
  direction,
  onDone,
}: TodoCardChoreographyOptions): () => void {
  const reduced = prefersReducedMotion();
  const total = {
    complete: TODO_COMPLETE_MS,
    undo: TODO_UNDO_MS,
    delete: TODO_DELETE_MS,
    'restore-delete': TODO_RESTORE_DELETE_MS,
  }[direction];
  const padX = 14;
  const padY = 12;
  const usesCheck = direction === 'complete' || direction === 'undo';
  const pathLen = usesCheck ? pathEl.getTotalLength() : 0;
  if (usesCheck) pathEl.style.strokeDasharray = `${pathLen}`;
  veilEl.dataset.tone = direction;

  let rafId = 0;
  let cancelled = false;
  const t0 = performance.now();

  const resetVisuals = () => {
    surfaceEl.style.webkitMaskImage = '';
    surfaceEl.style.maskImage = '';
    surfaceEl.style.opacity = '';
    surfaceEl.style.background = '';
    surfaceEl.style.boxShadow = '';
    cardEl.style.borderColor = '';
    cardEl.style.background = '';
    cardEl.style.boxShadow = '';
    cardEl.style.transform = '';
    veilEl.style.opacity = '0';
    checkStageEl.style.transform = '';
    sparkEl.style.opacity = '0';
    const ctx = canvasEl.getContext('2d');
    ctx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
  };

  const restoring = direction === 'undo' || direction === 'restore-delete';
  if (restoring) {
    surfaceEl.style.opacity = '0';
  }
  if (direction === 'restore-delete') {
    cardEl.style.borderColor = 'transparent';
    cardEl.style.background = 'transparent';
    cardEl.style.boxShadow = 'none';
    surfaceEl.style.background = 'var(--surface-card)';
    surfaceEl.style.boxShadow = 'inset 0 0 0 1px var(--border-card)';
  }

  const step = (now: number) => {
    if (cancelled) return;
    const ms = Math.min(total, now - t0);
    const rect = cardEl.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const h = Math.max(40, Math.round(rect.height));
    const ctx = sizeCanvas(canvasEl, w, h, padX, padY);
    const mode = detectThemeMode();

    if (direction === 'restore-delete') {
      const sweepU = clamp01(ms / 420);
      const frontX = -28 + easeSwipe(sweepU) * (w + 86);
      const fade = easeInOutQuad(clamp01((ms - 345) / 260));
      veilEl.style.opacity = (1 - fade).toFixed(3);
      if (reduced) {
        cardEl.style.transform = 'none';
        checkStageEl.style.transform = 'none';
      } else {
        const settle = 1 - easeOutCubic(clamp01(ms / 510));
        cardEl.style.transform = `translate3d(${(-7 * settle).toFixed(2)}px, 0, 0) scale(${(1 - 0.018 * settle).toFixed(4)})`;
        checkStageEl.style.transform = `scale(${(1 - 0.4 * fade).toFixed(4)})`;
      }
      setSurfaceMask(surfaceEl, frontX, w, sweepU, direction, 'materialize');
      if (ctx) {
        drawHalftoneWave(ctx, w, h, padX, padY, frontX, sweepU, mode, direction, ms / 1000, 44, 18);
      }
    } else if (direction === 'delete') {
      const veilIn = easeOutCubic(clamp01(ms / 115));
      veilEl.style.opacity = veilIn.toFixed(3);
      sparkEl.style.opacity = '0';

      if (!reduced) {
        const shrinkU = clamp01(ms / total);
        const sc = 1 - 0.018 * easeOutCubic(shrinkU);
        const tx = -7 * easeSwipe(clamp01((ms - 120) / (total - 120)));
        cardEl.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale(${sc.toFixed(4)})`;
        const crossScale = 0.8 + 0.2 * easeOutCubic(clamp01(ms / 150));
        checkStageEl.style.transform = `scale(${crossScale.toFixed(4)})`;
      } else {
        cardEl.style.transform = 'none';
        checkStageEl.style.transform = 'none';
      }

      const sweepStart = 110;
      const sweepDur = 430;
      const sweepU = clamp01((ms - sweepStart) / sweepDur);
      const frontX = w + 28 - easeSwipe(sweepU) * (w + 86);

      if (sweepU > 0) {
        cardEl.style.borderColor = 'transparent';
        cardEl.style.background = 'transparent';
        cardEl.style.boxShadow = 'none';
        surfaceEl.style.background = 'var(--surface-card)';
        surfaceEl.style.boxShadow = 'inset 0 0 0 1px var(--border-card)';
      }

      setSurfaceMask(surfaceEl, frontX, w, sweepU, 'delete', 'dissolve');
      if (ctx) {
        drawHalftoneWave(ctx, w, h, padX, padY, frontX, sweepU, mode, 'delete', ms / 1000, 56, 18);
      }
    } else if (direction === 'complete') {
      veilEl.style.opacity = easeOutCubic(clamp01(ms / 135)).toFixed(3);

      const drawU = clamp01((ms - 45) / 350);
      const strokeProg = easeStroke(drawU);
      pathEl.style.strokeDashoffset = `${(pathLen * (1 - strokeProg)).toFixed(2)}`;

      if (!reduced) {
        const bloomU = clamp01((ms - 385) / 110);
        const sc = bloomU > 0 && bloomU < 1 ? 1 + 0.075 * Math.sin(bloomU * Math.PI) : 1;
        checkStageEl.style.transform = `scale(${sc.toFixed(4)})`;
      } else {
        checkStageEl.style.transform = 'none';
      }

      if (ms >= 45 && ms <= 425) {
        const pt = pathEl.getPointAtLength(pathLen * strokeProg);
        const fadeIn = clamp01((ms - 45) / 45);
        const fadeOut = clamp01((ms - 375) / 50);
        sparkEl.style.opacity = (fadeIn * (1 - fadeOut) * 0.95).toFixed(3);
        sparkEl.style.transform = `translate3d(${pt.x.toFixed(2)}px, ${pt.y.toFixed(2)}px, 0) scale(${(1 - fadeOut * 0.4).toFixed(2)})`;
      } else {
        sparkEl.style.opacity = '0';
      }

      const sweepStart = 445;
      const sweepDur = 565;
      const sweepU = clamp01((ms - sweepStart) / sweepDur);
      const frontX = -30 + easeSwipe(sweepU) * (w + 88);

      if (sweepU > 0) {
        cardEl.style.borderColor = 'transparent';
        cardEl.style.background = 'transparent';
        cardEl.style.boxShadow = 'none';
        surfaceEl.style.background = 'var(--surface-card)';
        surfaceEl.style.boxShadow = 'inset 0 0 0 1px var(--border-card)';
      }
      setSurfaceMask(surfaceEl, frontX, w, sweepU, 'complete', 'dissolve');
      if (ctx) {
        drawHalftoneWave(ctx, w, h, padX, padY, frontX, sweepU, mode, 'complete', ms / 1000, 58, 20);
      }
    } else {
      const sweepStart = 18;
      const sweepDur = 475;
      const sweepU = clamp01((ms - sweepStart) / sweepDur);
      const frontX = w + 30 - easeSwipe(sweepU) * (w + 88);

      const veilOut = clamp01((ms - 750) / 215);
      veilEl.style.opacity = (1 - easeInOutQuad(veilOut)).toFixed(3);

      const eraseU = clamp01((ms - 480) / 330);
      const remainProg = 1 - easeStroke(eraseU);
      pathEl.style.strokeDashoffset = `${(pathLen * (1 - remainProg)).toFixed(2)}`;
      checkStageEl.style.transform = 'none';

      if (ms >= 480 && ms <= 820) {
        const pt = pathEl.getPointAtLength(pathLen * remainProg);
        const fadeIn = clamp01((ms - 480) / 45);
        const fadeOut = clamp01((ms - 775) / 45);
        sparkEl.style.opacity = (fadeIn * (1 - fadeOut) * 0.92).toFixed(3);
        sparkEl.style.transform = `translate3d(${pt.x.toFixed(2)}px, ${pt.y.toFixed(2)}px, 0)`;
      } else {
        sparkEl.style.opacity = '0';
      }

      if (sweepU < 1) {
        cardEl.style.borderColor = 'transparent';
        cardEl.style.background = 'transparent';
        cardEl.style.boxShadow = 'none';
        surfaceEl.style.background = 'var(--surface-card)';
        surfaceEl.style.boxShadow = 'inset 0 0 0 1px var(--border-card)';
      } else {
        cardEl.style.borderColor = '';
        cardEl.style.background = '';
        cardEl.style.boxShadow = '';
        surfaceEl.style.background = '';
        surfaceEl.style.boxShadow = '';
      }

      setSurfaceMask(surfaceEl, frontX, w, sweepU, 'undo', 'materialize');
      if (ctx) {
        drawHalftoneWave(ctx, w, h, padX, padY, frontX, sweepU, mode, 'undo', ms / 1000, 58, 20);
      }
    }

    if (ms < total) {
      rafId = requestAnimationFrame(step);
    } else {
      if (restoring) {
        resetVisuals();
      } else {
        const clearCtx = canvasEl.getContext('2d');
        clearCtx?.clearRect(0, 0, canvasEl.width, canvasEl.height);
      }
      onDone();
    }
  };

  rafId = requestAnimationFrame(step);

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
    resetVisuals();
  };
}
