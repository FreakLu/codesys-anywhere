import crypto from 'node:crypto';
import {ConflictRecord} from '@codesys-anywhere/core';

export const digest=(text:string)=>crypto.createHash('sha256').update(text).digest('hex');

export function identity(c:ConflictRecord) {
  return digest(JSON.stringify([c.guid,c.relPath,c.reason,c.baseContent,c.localContent,c.remoteContent]));
}

export function draftStatus(c:ConflictRecord, text:string|undefined, dirty:boolean, savedHash?:string) {
  if (c.reason==='delete_modify') return 'Deleted in VS Code, edited in CODESYS';
  if (c.reason==='modify_delete') return 'Edited in VS Code, deleted in CODESYS';
  if (dirty) return 'Unsaved draft · save result.st';
  if (text===undefined) return c.reason==='dirty_editor_buffer'?'Save the ST file and sync again.':'Both sides edited the same lines';
  if (!text.trim() || /^(?:<{7}|={7}|>{7}|\|{7})/m.test(text)) return 'Review and save result.st without conflict markers.';
  if (text===(c.previewDiff || c.localContent) && savedHash!==digest(text)) return 'Review and save result.st first.';
  return 'Draft saved · awaiting application';
}
