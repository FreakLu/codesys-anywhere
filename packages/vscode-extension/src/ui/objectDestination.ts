import path from 'node:path';
import type {ObjectMapEntry} from '@codesys-anywhere/core';
import {tr} from './language';

export function directory(rel:string) {
  const dir = path.posix.dirname(rel);
  return dir === '.' ? '' : dir;
}

export function destinations(entries:ObjectMapEntry[]) {
  const dirs = new Set<string>();
  for (const entry of entries) {
    const dir = directory(entry.relPath);
    if (!dir) dirs.add('');
    for (let part = dir; part; part = directory(part)) dirs.add(part);
  }
  if (!dirs.size) dirs.add('');
  return [...dirs].sort((a,b)=>Number(/(^|\/)Application$/i.test(b))-Number(/(^|\/)Application$/i.test(a)) || a.localeCompare(b));
}

export function destination(dir:string, name:string, parent?:string) {
  return [dir, (parent ? parent+'.' : '') + name + '.st'].filter(Boolean).join('/');
}

export function invalidName(name:string) {
  if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) || name.includes('__') || name === '_')
    return tr('Start with a letter or underscore. Use letters, digits and single underscores.');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]|program|function_block|function|var|end_var|if|then|else|type|end_type|true|false)$/i.test(name))
    return tr('Reserved name. Choose another identifier.');
  return undefined;
}
