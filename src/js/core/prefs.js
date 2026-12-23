/**
 * 首选项（老师 2026-12-20）：系统默认 + 每一个可放置元件的默认性质 + 快捷键。
 *
 * 保存位置：浏览器 localStorage（ClassLab 独立 Edge profile，本地持久化，不联网）。
 * 结构：{ system: {...}, elements: { [type]: {key:value} }, shortcuts: { action: "Ctrl+S" } }
 */

const PREFS_KEY = "classlab.preferences.v1";

export const SYSTEM_DEFAULTS = Object.freeze({
  g: 9.8,
  dragType: "linear",
  drag: 0,
  pixelsPerMeter: 60,
  // 启动时首页：实验 id（如 "series"）或 "__blank__"（空画布）
  startup: "series",
});

/** 可修改快捷键的默认绑定（action → 按键组合） */
export const DEFAULT_SHORTCUTS = Object.freeze({
  select: "V",
  pan: "H",
  wire: "W",
  lock: "L",
  rotateCW: "R",
  rotateCCW: "E",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  selectAll: "Ctrl+A",
  copy: "Ctrl+C",
  paste: "Ctrl+V",
  remove: "Delete",
  fit: "Ctrl+0",
  zoomIn: "Ctrl+=",
  zoomOut: "Ctrl+-",
  save: "Ctrl+S",
  saveAs: "Ctrl+Shift+S",
  open: "Ctrl+O",
  new: "Ctrl+N",
  fullscreen: "F11",
  pause: "Space",
  front: "]",
  back: "[",
});

/** 快捷键列表（首选项 UI 用）：中文标签 + 分组 */
export const SHORTCUT_DEFS = [
  { key: "select", label: "选择工具", group: "工具" },
  { key: "pan", label: "漫游工具", group: "工具" },
  { key: "wire", label: "连线工具", group: "工具" },
  { key: "undo", label: "撤销", group: "编辑" },
  { key: "redo", label: "重做", group: "编辑" },
  { key: "selectAll", label: "全选", group: "编辑" },
  { key: "copy", label: "复制", group: "编辑" },
  { key: "paste", label: "粘贴", group: "编辑" },
  { key: "remove", label: "删除选中", group: "编辑" },
  { key: "lock", label: "固定 / 解除固定", group: "编辑" },
  { key: "rotateCW", label: "顺时针旋转 90°", group: "编辑" },
  { key: "rotateCCW", label: "逆时针旋转 90°", group: "编辑" },
  { key: "front", label: "置于顶层", group: "图层" },
  { key: "back", label: "置于底层", group: "图层" },
  { key: "pause", label: "暂停 / 继续", group: "演示" },
  { key: "fit", label: "适应窗口", group: "视图" },
  { key: "zoomIn", label: "放大画布", group: "视图" },
  { key: "zoomOut", label: "缩小画布", group: "视图" },
  { key: "fullscreen", label: "全屏", group: "视图" },
  { key: "new", label: "新建画布", group: "文件" },
  { key: "open", label: "打开实验", group: "文件" },
  { key: "save", label: "保存实验", group: "文件" },
  { key: "saveAs", label: "另存为", group: "文件" },
];

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function cleanShortcuts(input) {
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_SHORTCUTS)) {
    const v = input && typeof input === "object" ? input[k] : undefined;
    out[k] = typeof v === "string" && v.trim() ? v.trim() : def;
  }
  return out;
}

function load() {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return normalize(parsed);
      }
    }
  } catch {
    /* 读失败就用默认 */
  }
  return { system: clone(SYSTEM_DEFAULTS), elements: {}, shortcuts: cleanShortcuts({}) };
}

function normalize(input) {
  const out = { system: clone(SYSTEM_DEFAULTS), elements: {}, shortcuts: cleanShortcuts(input?.shortcuts) };
  if (input && typeof input === "object") {
    if (input.system && typeof input.system === "object") {
      for (const k of Object.keys(SYSTEM_DEFAULTS)) {
        if (k in input.system && typeof input.system[k] === typeof SYSTEM_DEFAULTS[k]) {
          out.system[k] = input.system[k];
        }
      }
    }
    if (input.elements && typeof input.elements === "object") {
      for (const [type, ov] of Object.entries(input.elements)) {
        if (ov && typeof ov === "object" && !Array.isArray(ov)) {
          const clean = {};
          for (const [k, v] of Object.entries(ov)) {
            if (["number", "string", "boolean"].includes(typeof v)) clean[k] = v;
          }
          if (Object.keys(clean).length) out.elements[type] = clean;
        }
      }
    }
  }
  return out;
}

let prefs = load();

export function getPreferences() {
  return clone(prefs);
}

export function setPreferences(next) {
  prefs = normalize(next);
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 忽略存储失败 */
  }
  return getPreferences();
}

export function resetPreferences() {
  prefs = { system: clone(SYSTEM_DEFAULTS), elements: {}, shortcuts: cleanShortcuts({}) };
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(PREFS_KEY);
  } catch {
    /* 忽略 */
  }
  return getPreferences();
}

/** 某类元件的默认性质覆盖（没有则 null） */
export function getElementOverride(type) {
  return prefs.elements[type] ? clone(prefs.elements[type]) : null;
}

/** 键盘事件 → 可读快捷键字符串（首选项快捷键录入用） */
export function comboFromEvent(ev) {
  const k = ev.key;
  if (["Shift", "Control", "Alt", "Meta"].includes(k)) return "";
  const mods = [];
  if (ev.ctrlKey || ev.metaKey) mods.push("Ctrl");
  if (ev.altKey) mods.push("Alt");
  // 字母大小写由 Shift 产生，不单独记 Shift（保持 "V" 这种简洁写法）
  if (ev.shiftKey && k.length > 1) mods.push("Shift");
  let keyName = k;
  if (k === " ") keyName = "Space";
  else if (k.length === 1) keyName = k.toUpperCase();
  else if (k === "Esc") keyName = "Escape";
  return [...mods, keyName].join("+");
}

/** 判断键盘事件是否匹配绑定的快捷键字符串 */
export function matchesShortcut(ev, binding) {
  if (!binding) return false;
  const parts = String(binding).split("+").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return false;
  // "Ctrl+=" 绑定在 = 或 + 键都可用；"Ctrl+-" 同理
  let want = parts.pop();
  const wantLower = want.toLowerCase();
  const needCtrl = parts.some((p) => p.toLowerCase() === "ctrl");
  const needAlt = parts.some((p) => p.toLowerCase() === "alt");
  const needShift = parts.some((p) => p.toLowerCase() === "shift");
  const hasCtrl = ev.ctrlKey || ev.metaKey;
  if (hasCtrl !== needCtrl || !!ev.altKey !== needAlt) return false;
  // Shift 必须精确匹配；唯一例外：无修饰符的单字母快捷键，用 Shift 打大写字母也算
  const bareLetter = parts.length === 0 && /^[a-z]$/.test(wantLower);
  if (needShift !== ev.shiftKey) {
    if (!(bareLetter && ev.shiftKey)) return false;
  }
  const key = ev.key;
  if (wantLower === "space") return ev.code === "Space" || key === " ";
  if (wantLower === "delete") return key === "Delete" || key === "Backspace";
  if (wantLower === "esc" || wantLower === "escape") return key === "Escape";
  if (want === "=" || wantLower === "=") return key === "=" || key === "+";
  if (want === "-" || wantLower === "-") return key === "-" || key === "_";
  if (wantLower === "ctrl" || wantLower === "alt" || wantLower === "shift") return false;
  return key.toLowerCase() === wantLower;
}

/** 返回冲突的快捷键描述（无冲突返回 null） */
export function findShortcutConflict(shortcuts) {
  const seen = new Map();
  for (const [k, v] of Object.entries(cleanShortcuts(shortcuts))) {
    const norm = String(v).toLowerCase().replace(/\s+/g, "");
    if (!norm) continue;
    if (seen.has(norm)) {
      const a = SHORTCUT_DEFS.find((s) => s.key === seen.get(norm))?.label || seen.get(norm);
      const b = SHORTCUT_DEFS.find((s) => s.key === k)?.label || k;
      return `快捷键冲突：「${a}」与「${b}」都是 ${v}`;
    }
    seen.set(norm, k);
  }
  return null;
}
