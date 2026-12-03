// Presentation-only progress for text already received from the SDK.
const MAX_PENDING_CHARS = 480;
function catchUp(row) {
  if (row.target.length - row.visible.length <= MAX_PENDING_CHARS) return;
  let end = row.target.length - MAX_PENDING_CHARS;
  // Never expose half of a surrogate pair while skipping an oversized backlog.
  if (end > 0 && row.target.charCodeAt(end - 1) >= 0xd800 && row.target.charCodeAt(end - 1) <= 0xdbff) end++;
  row.visible = row.target.slice(0, end);
}
export class StreamPrinter {
  constructor() { this.rows = new Map(); }

  reconcile(entries, { instant = false } = {}) {
    const retained = new Set();
    for (const { key, text, animateNew = false, complete = false } of entries) {
      retained.add(key);
      const target = String(text ?? '');
      const previous = this.rows.get(key);
      if (!previous) {
        const row = { target, visible: instant || complete || !animateNew ? target : '' };
        catchUp(row);
        this.rows.set(key, row);
      } else if (instant || complete || !target.startsWith(previous.target)) {
        // Replacements, deletions and redactions must be visible immediately.
        this.rows.set(key, { target, visible: target });
      } else {
        previous.target = target;
        catchUp(previous);
      }
    }
    for (const key of this.rows.keys()) if (!retained.has(key)) this.rows.delete(key);
  }

  display(key) { return this.rows.get(key)?.visible ?? ''; }
  pending(key) { const row = this.rows.get(key); return !!row && row.visible !== row.target; }
  hasPending() { for (const row of this.rows.values()) if (row.visible !== row.target) return true; return false; }
  reset() { this.rows.clear(); }

  advance() {
    const changed = new Map();
    for (const [key, row] of this.rows) {
      if (row.visible === row.target) continue;
      const remaining = row.target.length - row.visible.length;
      const budget = Math.min(160, Math.max(16, Math.ceil(remaining / 3)));
      let end = row.visible.length;
      for (let count = 0; count < budget && end < row.target.length; count++) {
        end += row.target.codePointAt(end) > 0xffff ? 2 : 1;
      }
      row.visible = row.target.slice(0, end);
      changed.set(key, row.visible);
    }
    return changed;
  }
}
