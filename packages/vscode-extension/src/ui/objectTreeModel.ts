import {tr} from './language';
import path from 'node:path';
import {
  EngineRuntimeState,
  ObjectMapEntry,
  ObjectMapManifest,
  StObjectKind,
} from '@codesys-anywhere/core';

export type AbstractIconKey =
  | 'program'
  | 'function-block'
  | 'function'
  | 'dut'
  | 'gvl'
  | 'action'
  | 'folder'
  | 'conflict';

export interface ObjectTreeNode {
  id: string;
  label: string;
  description: string;
  tooltip: string;
  iconKey: AbstractIconKey;
  nodeType: 'folder' | 'object';
  contextValue: 'stFolder' | 'stObject' | 'stObjectConflict';
  relPath?: string;
  guid?: string;
  kind?: StObjectKind;
  inspect?: 'inspect' | 'inspectLibraries' | 'inspectTasks' | 'inspectDevices';
  children: ObjectTreeNode[];
}

const KIND_SHORT_TAG: Record<StObjectKind, string> = {
  PROGRAM: 'PRG',
  FUNCTION_BLOCK: 'FB',
  FUNCTION: 'FC',
  DUT: 'DUT',
  GVL: 'GVL',
  ACTION: 'ACT',
  METHOD: 'MTH',
  PROPERTY: 'PRP',
  FOLDER: 'DIR',
  UNKNOWN: 'OBJ',
};

export function iconKeyForKind(kind: StObjectKind, hasConflict = false): AbstractIconKey {
  if (hasConflict) {
    return 'conflict';
  }
  switch (kind) {
    case 'PROGRAM':
      return 'program';
    case 'FUNCTION_BLOCK':
      return 'function-block';
    case 'FUNCTION':
      return 'function';
    case 'DUT':
      return 'dut';
    case 'GVL':
      return 'gvl';
    case 'ACTION':
    case 'METHOD':
    case 'PROPERTY':
      return 'action';
    default:
      return 'folder';
  }
}

export function buildObjectTreeNodes(
  manifest: ObjectMapManifest,
  state: EngineRuntimeState
): ObjectTreeNode[] {
  const entries = Object.values(manifest.objectsByGuid || {});
  if (entries.length === 0) {
    return [];
  }

  const queuedSet = new Set(state.queuedRelPaths || []);
  const conflictsByPath = state.conflicts || {};

  const folderMap = new Map<string, ObjectTreeNode>();
  const rootNodes: ObjectTreeNode[] = [];

  const ensureFolderChain = (dirPath: string): ObjectTreeNode | null => {
    const clean = dirPath.replace(/\\/g, '/').replace(/^\.$/, '').replace(/^\/+|\/+$/g, '');
    if (!clean) {
      return null;
    }
    const parts = clean.split('/').filter(Boolean);
    let currentKey = '';
    let parentFolder: ObjectTreeNode | null = null;

    for (const part of parts) {
      currentKey = currentKey ? `${currentKey}/${part}` : part;
      let node = folderMap.get(currentKey);
      if (!node) {
        node = {
          id: `folder:${currentKey}`,
          label: part,
          description: '',
          tooltip: currentKey,
          iconKey: 'folder',
          nodeType: 'folder',
          contextValue: 'stFolder',
          children: [],
        };
        folderMap.set(currentKey, node);
        if (parentFolder) {
          parentFolder.children.push(node);
        } else {
          rootNodes.push(node);
        }
      }
      parentFolder = node;
    }
    return parentFolder;
  };

  // Separate top-level POUs/DUTs/GVLs from child Actions/Methods so Actions nest cleanly under their parent POU!
  const parentPouNodesByKey = new Map<string, ObjectTreeNode>();
  const topEntries: ObjectMapEntry[] = [];
  const childEntries: ObjectMapEntry[] = [];

  for (const entry of entries) {
    if (entry.parentName) {
      childEntries.push(entry);
    } else {
      topEntries.push(entry);
    }
  }

  const makeObjectNode = (entry: ObjectMapEntry): ObjectTreeNode => {
    const hasConflict = Boolean(conflictsByPath[entry.relPath]);
    const isQueued = queuedSet.has(entry.relPath);
    const shortTag = KIND_SHORT_TAG[entry.kind] || 'ST';
    const badges: string[] = [shortTag];
    if (hasConflict) {
      badges.push(tr('CONFLICT'));
    } else if (isQueued) {
      badges.push(tr('PENDING'));
    }

    return {
      id: `obj:${entry.guid}`,
      label: entry.name,
      description: badges.join(' · '),
      tooltip: `${entry.name} (${entry.kind})\nPath: ${entry.relPath}\nGUID: ${entry.guid}`,
      iconKey: iconKeyForKind(entry.kind, hasConflict),
      nodeType: 'object',
      contextValue: hasConflict ? 'stObjectConflict' : 'stObject',
      relPath: entry.relPath,
      guid: entry.guid,
      kind: entry.kind,
      children: [],
    };
  };

  topEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  for (const entry of topEntries) {
    const dir = path.posix.dirname(entry.relPath);
    const folderNode = dir === '.' ? null : ensureFolderChain(dir);
    const objNode = makeObjectNode(entry);
    const lookupKey = `${dir === '.' ? '' : dir}/${entry.name}`.toLowerCase();
    parentPouNodesByKey.set(lookupKey, objNode);

    if (folderNode) {
      folderNode.children.push(objNode);
    } else {
      rootNodes.push(objNode);
    }
  }

  // Sort by nesting depth first so FB.Property registers before FB.Property.Get/Set!
  childEntries.sort(
    (a, b) =>
      (a.parentName?.split('.').length || 0) - (b.parentName?.split('.').length || 0) ||
      a.relPath.localeCompare(b.relPath)
  );
  for (const entry of childEntries) {
    const dir = path.posix.dirname(entry.relPath);
    const parentKey = `${dir === '.' ? '' : dir}/${entry.parentName}`.toLowerCase();
    const parentPou = parentPouNodesByKey.get(parentKey);
    const childNode = makeObjectNode(entry);
    const selfChainKey = `${dir === '.' ? '' : dir}/${entry.parentName}.${entry.name}`.toLowerCase();
    parentPouNodesByKey.set(selfChainKey, childNode);

    if (parentPou) {
      parentPou.children.push(childNode);
    } else {
      const folderNode = dir === '.' ? null : ensureFolderChain(dir);
      if (folderNode) {
        folderNode.children.push(childNode);
      } else {
        rootNodes.push(childNode);
      }
    }
  }

  return rootNodes;
}

type OutlineRow = Record<string,unknown>;

/** Keep editable ST nodes keyed by GUID. A display path is never a source path. */
export function projectViews(roots:ObjectTreeNode[], rows:OutlineRow[] = [], library=false) {
  const devices:ObjectTreeNode[] = [], pous:ObjectTreeNode[] = [];
  const byGuid = new Map<string,ObjectTreeNode>();
  function index(nodes:ObjectTreeNode[]) {
    for(const node of nodes) {
      if(node.guid) byGuid.set(node.guid.toLowerCase(),node);
      index(node.children);
    }
  }
  index(roots);
  const parents:ObjectTreeNode[] = [];
  const hardware = new Set<ObjectTreeNode>();
  function metadata(id:string,label:string,inspect:ObjectTreeNode['inspect']):ObjectTreeNode {
    return {id,label,description:'',tooltip:label,iconKey:'folder',nodeType:'folder',contextValue:'stFolder',inspect,children:[]};
  }
  for(const [i,item] of rows.entries()) {
    const parent=typeof item.parent==='number' ? parents[item.parent] : undefined;
    const guid=String(item.guid||'').toLowerCase();
    const source=byGuid.get(guid);
    const inspect=item.kind==='libraries'?'inspectLibraries':item.kind==='task'?'inspectTasks':
      item.kind==='device'?'inspectDevices':'inspect';
    const node=source ? {...source,children:[] as ObjectTreeNode[]} :
      metadata('tree:'+i+':'+guid,String(item.name||tr('Object')),inspect);
    if(source) byGuid.delete(guid);
    parents.push(node);
    if(item.kind==='device'||item.kind==='application'||item.kind==='task') hardware.add(node);
    if(parent) parent.children.push(node);
    if(item.kind==='task' && Array.isArray(item.calls)) {
      for(const [j,call] of item.calls.entries()) {
        node.children.push(metadata('call:'+i+':'+j,String(call),'inspectTasks'));
      }
    }
  }
  // A top-level folder may contain a renamed device. Propagate its scope upwards.
  for(let i=parents.length-1;i>=0;i--) {
    const parent=parents[Number(rows[i].parent)];
    if(parent && hardware.has(parents[i])) hardware.add(parent);
  }
  parents.forEach((node,i)=>{
    if(rows[i].parent===-1) (hardware.has(node) && !library ? devices : pous).push(node);
  });

  // Older Bridges and unsynced additions may only have the local ST projection.
  function remaining(node:ObjectTreeNode):ObjectTreeNode[] {
    const children=node.children.flatMap(remaining);
    if(node.guid && !byGuid.has(node.guid.toLowerCase())) return children;
    return node.guid || children.length ? [{...node,children}] : [];
  }
  for(const node of roots.flatMap(remaining)) {
    const localDevice=node.nodeType==='folder' && (/^(device|设备|application)([ _-]?\d+)?$/i.test(node.label) ||
      node.children.some(c=>c.nodeType==='folder' && /^application/i.test(c.label)));
    (localDevice && !library ? devices : pous).push(node);
  }
  return {devices,pous};
}
