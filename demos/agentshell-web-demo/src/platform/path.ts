import { unsupported } from './errors';
export async function homeDir(): Promise<string> { throw unsupported('local home directory'); }
export async function resolveResource(resource: string): Promise<string> {
  if (!resource || resource.includes('..') || resource.startsWith('/') || /^[a-z]+:/i.test(resource)) throw unsupported('local resource path');
  return new URL(`/resources/${resource}`, window.location.origin).href;
}
