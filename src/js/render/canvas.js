/**
 * 高 DPI 画布管理器
 *
 * 这台一体机的实测情况：面板 3840×2160，系统缩放 300%，devicePixelRatio = 3，
 * 程序看到的 CSS 逻辑分辨率只有 1280×720。
 *
 * 三条硬规则（踩过就知道）：
 *  1. 绘制缓冲必须 = CSS 尺寸 × dpr，否则投到 86 寸屏上糊得没法看；
 *  2. 但 dpr 上限要压到 2 —— 4K 缓冲在 Iris Xe 核显上填充率扛不住，
 *     3 倍 DPR 的收益肉眼几乎看不出，代价却是掉到 20fps；
 *  3. 不要用 filter: blur / 多层 shadow，核显上这些是杀手。
 */

export const MAX_DPR = 2;

export class HiDPICanvas {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ maxDpr?: number }} [opts]
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    this.maxDpr = opts.maxDpr ?? MAX_DPR;
    this.cssWidth = 0;
    this.cssHeight = 0;
    this.dpr = 1;
    this.onResize = null;
  }

  /**
   * 按容器尺寸重建绘制缓冲。
   * @param {number} cssWidth
   * @param {number} cssHeight
   * @returns {boolean} 尺寸是否真的变了
   */
  resize(cssWidth, cssHeight) {
    const w = Math.max(1, Math.round(cssWidth));
    const h = Math.max(1, Math.round(cssHeight));
    const rawDpr = window.devicePixelRatio || 1;
    const dpr = Math.min(this.maxDpr, Math.max(1, rawDpr));

    if (w === this.cssWidth && h === this.cssHeight && dpr === this.dpr) return false;

    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;

    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;

    this.onResize?.(w, h, dpr);
    return true;
  }

  /** 把时间与缩放设好，之后调用方全部用 CSS 像素坐标绘图 */
  begin() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    return ctx;
  }

  clear(color = "#0f1620") {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** 屏幕坐标（clientX/clientY）→ CSS 逻辑坐标 */
  toLocal(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * this.cssWidth,
      y: ((clientY - r.top) / r.height) * this.cssHeight,
    };
  }
}

/**
 * 帧率监视器：用于 M0 验收和运行时自诊断。
 * 记录最近 N 帧的耗时，给出 P50/P95，避免被单帧抖动骗过去。
 */
export class FrameMonitor {
  constructor(size = 180) {
    this.size = size;
    this.buf = new Float64Array(size);
    this.idx = 0;
    this.count = 0;
    this.last = 0;
    this.dropped = 0; // 超过 20ms 的帧数（明显掉帧）
  }

  tick(now) {
    if (this.last) {
      const dt = now - this.last;
      if (dt > 0 && dt < 1000) {
        this.buf[this.idx] = dt;
        this.idx = (this.idx + 1) % this.size;
        this.count = Math.min(this.count + 1, this.size);
        if (dt > 20) this.dropped++;
      }
    }
    this.last = now;
  }

  stats() {
    if (!this.count) return { fps: 0, p50: 0, p95: 0, min: 0, max: 0, frames: 0, dropped: 0 };
    const arr = Array.from(this.buf.subarray(0, this.count)).sort((a, b) => a - b);
    const q = (p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    const p50 = q(0.5);
    return {
      fps: p50 > 0 ? 1000 / p50 : 0,
      p50,
      p95: q(0.95),
      min: arr[0],
      max: arr[arr.length - 1],
      frames: this.count,
      dropped: this.dropped,
    };
  }

  reset() {
    this.idx = 0;
    this.count = 0;
    this.last = 0;
    this.dropped = 0;
  }
}
