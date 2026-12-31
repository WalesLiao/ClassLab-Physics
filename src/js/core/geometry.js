/**
 * 圆弧角度规范化：0°=向右，顺时针为正（与 canvas 屏幕坐标一致）。
 * 统一处理负角、跨 0° 和 ≥360° 的全圆，确保绘制与碰撞使用同一段弧。
 * @returns {{start:number,end:number,full:boolean}} 弧度；end 始终 ≥ start
 */
export function normalizeArcRange(arcStart, arcEnd) {
  const TWO = Math.PI * 2;
  const rawS = Number.isFinite(Number(arcStart)) ? Number(arcStart) : 0;
  const rawE = Number.isFinite(Number(arcEnd)) ? Number(arcEnd) : 360;
  let a0 = ((rawS % 360) + 360) % 360;
  let a1 = ((rawE % 360) + 360) % 360;
  let start = (a0 * Math.PI) / 180;
  let end = (a1 * Math.PI) / 180;
  if (Math.abs(rawE - rawS) >= 360 - 1e-9) return { start, end: start + TWO, full: true };
  if (end < start - 1e-9) end += TWO;
  return { start, end, full: false };
}

/** 元件用户缩放倍率（所有物理几何/线宽/命中框共用；无效值按 1）。 */
export function userScaleOf(el) {
  // 1.3.5：这些力学元件没有通用缩放；尺寸直接来自 radius/length/height/thickness。
  if (["ball", "track", "incline", "smoothTrack", "circularTrack", "conveyor", "rope", "rod"].includes(el?.type)) return 1;
  const s = Number(el?.props?.scale);
  return Number.isFinite(s) && s > 0 ? s : 1;
}

/**
 * 1.3.5：力学元件的精确碰撞箱（世界坐标 AABB）。
 * 尺寸来自半径/长度/高度/厚度本身，不是通用缩放倍率；这是物理碰撞体
 * 使用的范围，不含选择框的装饰性 padding。绳/杆为连接线段的胶囊包围盒。
 * @param {object} el 元件
 * @param {{ppm?:number, anchorTarget?:{x:number,y:number}}} [opts]
 */
export function mechanicalCollisionBox(el, opts = {}) {
  const p = el?.props || {};
  const k = userScaleOf(el);
  const type = el?.type;
  const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);
  if (type === "ball" || type === "pendulumBob") {
    const r = finite(p.radius, type === "ball" ? 10 : 12) * k;
    return { x: el.x - r, y: el.y - r, w: 2 * r, h: 2 * r };
  }
  if (type === "track" || type === "incline" || type === "smoothTrack") {
    let deg;
    if (type === "smoothTrack") deg = Number(el.rot) || 0;
    else {
      deg = Number(p.angle) || 0;
      deg = ((deg % 360) + 360) % 360;
      if (deg > 90 && deg <= 270) deg -= 180;
      else if (deg > 270) deg -= 360;
    }
    const a = (deg * Math.PI) / 180;
    const halfL = finite(p.length, 320) * k / 2;
    const halfT = finite(p.thickness, 10) * k / 2;
    const ex = Math.abs(Math.cos(a)) * halfL + Math.abs(Math.sin(a)) * halfT;
    const ey = Math.abs(Math.sin(a)) * halfL + Math.abs(Math.cos(a)) * halfT;
    return { x: el.x - ex, y: el.y - ey, w: ex * 2, h: ey * 2 };
  }
  if (type === "conveyor") {
    // 与绘制一致：先转 el.rot，再按 -angle 倾斜；物理碰撞体是长×高的矩形。
    const a = (((Number(el.rot) || 0) - finite(p.angle, 0)) * Math.PI) / 180;
    const halfL = finite(p.length, 300) * k / 2;
    const halfH = finite(p.height, 14) * k / 2;
    const ex = Math.abs(Math.cos(a)) * halfL + Math.abs(Math.sin(a)) * halfH;
    const ey = Math.abs(Math.sin(a)) * halfL + Math.abs(Math.cos(a)) * halfH;
    return { x: el.x - ex, y: el.y - ey, w: ex * 2, h: ey * 2 };
  }
  if (type === "circularTrack") {
    const outer = (finite(p.radius, 120) + finite(p.thickness, 8) / 2) * k;
    const arc = normalizeArcRange(p.arcStart ?? 0, p.arcEnd ?? 360);
    const angles = [arc.start, arc.end];
    for (const base of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      for (let n = -2; n <= 2; n++) {
        const a = base + n * Math.PI * 2;
        if (a >= arc.start - 1e-9 && a <= arc.end + 1e-9) angles.push(a);
      }
    }
    const xs = angles.map((a) => Math.cos(a) * outer);
    const ys = angles.map((a) => Math.sin(a) * outer);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    return { x: el.x + minX, y: el.y + minY, w: maxX - minX, h: maxY - minY };
  }
  if (type === "rope" || type === "rod") {
    const ppm = finite(Number(opts.ppm), finite(Number(el?._ppm), 60));
    const target = opts.anchorTarget || el?._anchorTarget;
    let ex, ey;
    if (target) { ex = target.x - el.x; ey = target.y - el.y; }
    else { ex = 0; ey = finite(p.length, 1.2) * ppm * k; }
    const dist = Math.hypot(ex, ey);
    const maxLen = finite(p.length, 1.2) * ppm * k;
    const sag = type === "rope" && target && dist > 1 && dist < maxLen - 2 ? Math.min(80, (maxLen - dist) * 0.35) : 0;
    const linePad = (type === "rod" ? 5 / 2 : 2 / 2) * k + 5 * k + 1; // 线宽/2 + 端点接线环半径5 +1
    const xs = [0, ex, ex / 2], ys = [0, ey, ey / 2 + sag];
    const minX = Math.min(...xs) - linePad, maxX = Math.max(...xs) + linePad;
    const minY = Math.min(...ys) - linePad, maxY = Math.max(...ys) + linePad;
    return { x: el.x + minX, y: el.y + minY, w: maxX - minX, h: maxY - minY };
  }
  return null;
}
