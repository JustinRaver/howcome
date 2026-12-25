/** The part of `node:path` that answers use. The program is the only file, in the folder `/`. */

export const resolve = (path: string): string => (path.startsWith('/') ? path : `/${path}`);
export const join = (...parts: string[]): string => parts.join('/').replace(/\/+/g, '/');
export const relative = (_from: string, to: string): string => to.slice(1);
