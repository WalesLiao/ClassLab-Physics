/**
 * 撤销 / 重做。
 *
 * 策略：**快照式**，不是命令式。
 *
 * 为什么不记录命令：
 *   命令式要保证每个变更都有配对的逆操作，一旦漏一个（比如"拖元件"只在
 *   pointerup 记一次、中途还改过参数），历史就会错乱。这类 bug 极难复现。
 *   场景本身很小（实测 5 元件 ≈ 3.5KB，200 元件 ≈ 60KB），
 *   直接存快照最简单，也不会错。
 *
 * 上限 50 步：足够上一节课的所有操作，内存也就几 MB。
 */

const MAX_HISTORY = 50;

export class History {
  /**
   * @param {() => object} snapshot   产出当前场景的深拷贝
   * @param {(scene: object) => void} restore 应用一份快照
   */
  constructor(snapshot, restore) {
    this.snapshot = snapshot;
    this.restore = restore;
    this.undoStack = [];
    this.redoStack = [];
    this._coalesceKey = null;
    this._coalesceAt = 0;
    this.onChange = null;
  }

  /**
   * 在**修改之前**调用，记录改动前的状态。
   *
   * @param {string} [key] 合并键：短时间（400ms）内同 key 的连续操作只记一次。
   *   拖动元件时会连续触发很多次，必须合并，否则撤销一次只退回一个像素。
   */
  push(key = null) {
    const now = Date.now();
    if (key && key === this._coalesceKey && now - this._coalesceAt < 400) {
      this._coalesceAt = now;
      return; // 合并，不新增历史
    }
    this._coalesceKey = key;
    this._coalesceAt = now;

    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack.length = 0;
    this._notify();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    if (!this.undoStack.length) return false;
    const prev = this.undoStack.pop();
    this.redoStack.push(this.snapshot());
    if (this.redoStack.length > MAX_HISTORY) this.redoStack.shift();
    this.restore(prev);
    this._coalesceKey = null; // 撤销后不再合并
    this._notify();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    const next = this.redoStack.pop();
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.restore(next);
    this._coalesceKey = null;
    this._notify();
    return true;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this._coalesceKey = null;
    this._notify();
  }

  /** 载入新场景/新建后调用：历史作废，避免撤销回上一个场景 */
  reset() {
    this.clear();
  }

  stats() {
    return {
      undo: this.undoStack.length,
      redo: this.redoStack.length,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    };
  }

  _notify() {
    this.onChange?.(this.stats());
  }
}

/** 结构化深拷贝（场景里只有普通对象/数组/数字/字符串） */
export function cloneScene(scene) {
  return JSON.parse(JSON.stringify(scene));
}
