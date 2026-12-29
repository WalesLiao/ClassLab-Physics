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
  const s = Number(el?.props?.scale);
  return Number.isFinite(s) && s > 0 ? s : 1;
}
