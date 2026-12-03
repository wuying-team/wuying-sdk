export { Window as WebviewWindow, getCurrentWindow as getCurrentWebviewWindow } from './window';
import { getCurrentWindow } from './window';
export async function getAllWebviewWindows() { return [getCurrentWindow()]; }
