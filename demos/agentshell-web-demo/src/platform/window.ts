import { listen, emit, emitTo, type EventCallback, type UnlistenFn } from './event';
import { unsupported } from './errors';
export class LogicalPosition { readonly type = 'Logical'; constructor(public x: number, public y: number) {} }
export class PhysicalPosition { readonly type = 'Physical'; constructor(public x: number, public y: number) {} }
export class LogicalSize { readonly type = 'Logical'; constructor(public width: number, public height: number) {} }
export class PhysicalSize { readonly type = 'Physical'; constructor(public width: number, public height: number) {} }
export interface Monitor { name: string | null; size: PhysicalSize; position: PhysicalPosition; scaleFactor: number; workArea: { position: PhysicalPosition; size: PhysicalSize } }
function browserMonitor(): Monitor {
  const size = new PhysicalSize(window.screen.width, window.screen.height);
  return { name: null, size, position: new PhysicalPosition(0, 0), scaleFactor: window.devicePixelRatio || 1, workArea: { position: new PhysicalPosition(0, 0), size: new PhysicalSize(window.screen.availWidth, window.screen.availHeight) } };
}
export async function currentMonitor(): Promise<Monitor> { return browserMonitor(); }
export async function monitorFromPoint(_x: number, _y: number): Promise<Monitor | null> { return null; }
export async function cursorPosition(): Promise<PhysicalPosition> { throw unsupported('global cursor position'); }
function browserListener<T>(name: string, callback: EventCallback<T>, payload: () => T): UnlistenFn {
  const handle = () => callback({ event: name, id: 0, payload: payload() });
  window.addEventListener(name, handle);
  return () => window.removeEventListener(name, handle);
}
class BrowserWindow {
  // A single browser renderer has no native privileged window. Auth adapts
  // its presentation role in memory after the SDK has verified the session.
  get label(): string { return document.documentElement.dataset.windowLabel === 'main' ? 'main' : 'web'; }
  async show(): Promise<void> { /* Browser visibility belongs to the user agent. */ }
  async unminimize(): Promise<void> { /* No native window is owned by this application. */ }
  async setFocus(): Promise<void> { window.focus(); }
  async isMaximized(): Promise<boolean> { return document.fullscreenElement !== null; }
  async outerPosition(): Promise<PhysicalPosition> { return new PhysicalPosition(window.screenX, window.screenY); }
  async outerSize(): Promise<PhysicalSize> { return new PhysicalSize(window.outerWidth, window.outerHeight); }
  async innerSize(): Promise<PhysicalSize> { return new PhysicalSize(window.innerWidth, window.innerHeight); }
  async scaleFactor(): Promise<number> { return window.devicePixelRatio || 1; }
  async theme(): Promise<'light' | 'dark'> { return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  async setBackgroundColor(_color: unknown): Promise<void> { /* Original CSS owns the browser background. */ }
  async setTheme(_theme: unknown): Promise<void> { /* Original CSS and media queries own the browser theme. */ }
  async listen<T>(event: string, callback: EventCallback<T>) { return listen(event, callback); }
  async emit<T>(event: string, payload?: T) { return emit(event, payload); }
  async emitTo<T>(target: string, event: string, payload?: T) { return emitTo(target, event, payload); }
  async onResized(callback: EventCallback<PhysicalSize>) { return browserListener('resize', callback, () => new PhysicalSize(window.innerWidth, window.innerHeight)); }
  async onFocusChanged(callback: EventCallback<boolean>) {
    const offFocus = browserListener('focus', callback, () => document.hasFocus());
    const offBlur = browserListener('blur', callback, () => document.hasFocus());
    return () => { offFocus(); offBlur(); };
  }
  async onMoved(_callback: EventCallback<PhysicalPosition>): Promise<UnlistenFn> { return () => {}; }
  async close(): Promise<void> { throw unsupported('native window close'); }
  async destroy(): Promise<void> { throw unsupported('native window destruction'); }
  async hide(): Promise<void> { throw unsupported('native window hiding'); }
  async minimize(): Promise<void> { throw unsupported('native window minimization'); }
  async toggleMaximize(): Promise<void> { throw unsupported('native window maximization'); }
  async startDragging(): Promise<void> { throw unsupported('native window dragging'); }
  async setIgnoreCursorEvents(_ignore: boolean): Promise<void> { throw unsupported('native pointer passthrough'); }
  async setPosition(_position: unknown): Promise<void> { throw unsupported('native window positioning'); }
  async setSize(_size: unknown): Promise<void> { throw unsupported('native window resizing'); }
  async setDecorations(_enabled: boolean): Promise<void> { throw unsupported('native window decorations'); }
  async setTitle(value: string): Promise<void> { document.title = value; }
  async onCloseRequested(_callback: unknown): Promise<UnlistenFn> { return () => {}; }
  async onDragDropEvent(_callback: unknown): Promise<UnlistenFn> { return () => {}; }
}
const current = new BrowserWindow();
export function getCurrentWindow(): BrowserWindow { return current; }
export class Window extends BrowserWindow {
  constructor(_label: string, _options?: unknown) { super(); throw unsupported('multiple native windows'); }
  static async getByLabel(label: string): Promise<BrowserWindow | null> { return label === current.label ? current : null; }
  static async getAll(): Promise<BrowserWindow[]> { return [current]; }
}
