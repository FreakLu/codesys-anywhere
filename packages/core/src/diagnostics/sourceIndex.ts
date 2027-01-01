import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function safeFile(root: string, relative: string, suffix = /\.st$/i) {
  if (
    !relative ||
    !suffix.test(relative) ||
    /[:\0]/.test(relative) ||
    relative.split(/[\\/]/).some((part) => !part || part === '..' || part === '.')
  )
    throw Error('Expected a relative file path inside the configured directory');
  const base = fs.realpathSync(root);
  let file = base;
  for (const part of relative.split(/[\\/]/)) {
    file = path.join(file, part);
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('Symbolic links are not supported');
  }
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error('Expected a regular file up to 4 MiB');
  return file;
}

export function safeSourceRoot(workspace: string, source: string) {
  const rel = path.relative(fs.realpathSync(workspace), fs.realpathSync(source));
  if (
    !rel ||
    path.isAbsolute(rel) ||
    rel.split(path.sep)[0] === '..' ||
    fs.lstatSync(source).isSymbolicLink()
  )
    throw Error('Source directory must be inside the workspace');
  return fs.realpathSync(source);
}

type Token = { v: string; k: string; line: number; column: number };
export type WatchReference = {
  name:string; line:number; start:number; end:number;
  role:'declaration'|'read'|'write';
  declarationEnd?:number; block?:number;
};
type Location = { file: string; object: string; line: number };
type Declaration = Location & {
  name: string;
  type: string;
  initial: string;
  address: string;
  section: string;
  parameterList: boolean;
};
type Hit = Location & {
  name: string;
  access: 'write' | 'read' | 'call';
  inputs: string[];
  conditions: string[];
  precedingBranches: string[];
  guards: string[];
  expression: string;
};
type Unit = {
  file: string;
  object: string;
  declarations: Declaration[];
  hits: Hit[];
  issues: string[];
  hash: string;
};
const upper = (s: string) => s.toUpperCase();
const identifier = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const keywords = new Set(
  'TRUE FALSE AND OR XOR NOT MOD AND_THEN OR_ELSE THEN ELSE END_IF END_CASE DO END_FOR END_WHILE RETURN EXIT TO BY OF IF ELSIF CASE FOR WHILE REPEAT UNTIL END_REPEAT'.split(
    ' ',
  ),
);
const join = (tokens: Token[]) => tokens.map((t) => t.v).join(' ');
const cache = new Map<string, Unit>();
let cachedRecords = 0;

// Preserve physical line numbers, even across nested block comments and strings.
function lex(lines: string[], issues: string[]) {
  const tokens: Token[] = [];
  let nesting = 0,
    quote = '',
    pragma = false;
  const word =
    /%[IQM][XBWDL]?(?:\d+(?:\.\d+)*|\*)|[\p{L}_][\p{L}\p{N}_]*#(?:[\w.]+)|[\p{L}_][\p{L}\p{N}_]*|\d+#[\da-f_]+|\d+(?:\.\d+)?|:=|=>|<>|>=|<=|\.\.|./iuy;
  lines.forEach((s, n) => {
    for (let i = 0; i < s.length; ) {
      const c = s[i],
        pair = s.slice(i, i + 2);
      if (quote) {
        if (c === '$') {
          i += 2;
          continue;
        }
        if (c === quote) quote = '';
        i++;
        continue;
      }
      if (pragma) {
        if (c === '}') pragma = false;
        i++;
        continue;
      }
      if (pair === '(*') {
        nesting++;
        i += 2;
        continue;
      }
      if (nesting) {
        if (pair === '*)') {
          nesting--;
          i += 2;
        } else i++;
        continue;
      }
      if (pair === '//') break;
      if (c === '{') {
        if (/^\{\s*attribute\s+['"]parameterlist['"]\s*\}/i.test(s.slice(i)))
          tokens.push({ v: '{parameterlist}', k: '{parameterlist}', line: n + 1, column:i });
        pragma = true;
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        quote = c;
        i++;
        continue;
      }
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      word.lastIndex = i;
      const v = word.exec(s)?.[0] ?? c;
      if (tokens.length >= 200000) throw Error('ST file exceeds 200000 tokens');
      tokens.push({ v, k: upper(v), line: n + 1, column:i });
      i += v.length;
    }
  });
  if (nesting || quote || pragma) issues.push('Unclosed literal, comment or directive');
  return tokens;
}

function parse(file: string, text: string, object: string, hash: string, refs?:WatchReference[]): Unit {
  const lines = text.split(/\r\n?|\n/);
  const issues: string[] = [],
    declarations: Declaration[] = [],
    hits: Hit[] = [];
  const tokens = lex(lines, issues);
  const frames: { kind: string; label: string; prior: string[]; guards: string[] }[] = [];
  let section = '',
    statement: Token[] = [],
    parameterList = false;
  let block=0;
  // Token offsets use UTF-16, like VS Code. Never look up a name by substring.
  function record(name:string,role:Hit['access']|'declaration',first:Token,last:Token,semicolon?:Token) {
    if(!refs || role==='call') return;
    refs.push({name,role,line:last.line,start:first.line===last.line ? first.column : last.column,
      end:last.column+last.v.length,...(role==='declaration' ? {block,
        declarationEnd:semicolon?.line===last.line ? semicolon.column+1 : undefined} : {})});
  }
  function flush(semicolon?:Token) {
    const a = statement;
    statement = [];
    if (!a.length) return;
    const loc = (t: Token) => ({ file, object, line: t.line });
    if (section) {
      const colon = a.findIndex((t) => t.v === ':');
      if (colon < 1) return;
      const at = a.findIndex((t) => t.k === 'AT'),
        eq = a.findIndex((t) => t.v === ':=');
      const type = join(a.slice(colon + 1, eq < 0 ? undefined : eq)).slice(0, 500);
      const initial = eq < 0 ? '' : join(a.slice(eq + 1)).slice(0, 500);
      for (const t of a.slice(0, at < 0 ? colon : at)) {
        if (identifier.test(t.v)) {
          record(t.v,'declaration',t,t,semicolon);
          declarations.push({
            ...loc(t),
            name: t.v,
            section,
            parameterList,
            type,
            initial,
            address: at < 0 ? '' : a[at + 1]?.v,
          });
        }
      }
      return;
    }
    let level = 0;
    const reads: string[] = [],
      writes: Hit[] = [];
    const expression = join(a).slice(0, 400);
    const conditions = frames.slice(-12).map((f) => f.label.slice(0, 250));
    const guards = [...new Set(frames.flatMap((f) => f.guards))].slice(0, 32);
    const precedingBranches = frames.flatMap((f) => f.prior).slice(-12);
    if (a.length > 2048) {
      issues.push('Oversized statement at ' + a[0].line);
      return;
    }
    for (let i = 0; i < a.length; i++) {
      const t = a[i];
      const first = i;
      if (t.v === '(') {
        level++;
        continue;
      }
      if (t.v === ')') {
        level--;
        continue;
      }
      if (!identifier.test(t.v) || keywords.has(t.k) || a[i - 1]?.v === '.') continue;
      let name = t.v;
      while (i + 1 < a.length) {
        if (a[i + 1].v === '.' && a[i + 2]) {
          name += '.' + a[i + 2].v;
          i += 2;
        } else if (a[i + 1].v === '[') {
          let end = i + 2;
          let nesting = 1;
          for (; end < a.length; end++) {
            if (a[end].v === '[') nesting++;
            if (a[end].v === ']' && --nesting === 0) break;
          }
          if (nesting) issues.push('Unclosed index at ' + t.line);
          const index = a.slice(i + 2, end);
          if (index.some((v) => identifier.test(v.v))) issues.push('Dynamic index at ' + t.line);
          // A subscript is read even on the left side of an assignment.
          // Track its inputs without pretending to know which element was accessed.
          for (let j = 0; j < index.length; j++) {
            const token = index[j];
            if (!identifier.test(token.v) || keywords.has(token.k) || index[j - 1]?.v === '.') continue;
            let ref = token.v;
            while (index[j + 1]?.v === '.' && index[j + 2]) {
              ref += '.' + index[j + 2].v;
              j += 2;
            }
            const next = index[j + 1]?.v;
            if (next === ':=' || next === '=>') continue;
            const access = next === '(' ? 'call' : 'read';
            record(ref,access,token,index[j]);
            hits.push({ ...loc(token), name: ref, access, conditions, guards, precedingBranches, inputs: [], expression });
            if (access === 'read') reads.push(ref);
          }
          name += '[' + index.map((v) => v.v).join('') + ']';
          i = end;
        } else break;
      }
      const next = a[i + 1]?.v;
      if (level > 0 && (next === ':=' || next === '=>')) continue;
      const access = next === '(' ? 'call' : next === ':=' || a[first - 1]?.v === '=>' ? 'write' : 'read';
      record(name,access,t,a[i]);
      const hit: Hit = {
        ...loc(t),
        name,
        access,
        conditions,
        guards,
        precedingBranches,
        inputs: [],
        expression,
      };
      hits.push(hit);
      if (access === 'write' || (access === 'call' && declarations.some((d) => upper(d.name) === t.k)))
        writes.push(hit);
      else if (access === 'read') reads.push(name);
    }
    const inputs = [...new Set(reads)].slice(0, 64);
    if (reads.length > 64) issues.push('Input list limited at ' + a[0].line);
    for (const hit of writes) hit.inputs = inputs;
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i],
      key = t.k;
    if (frames.length > 128) throw Error('Excessive ST block nesting');
    if (key === '{parameterlist}') {
      parameterList = true;
      continue;
    }
    if (
      /^VAR(_(INPUT|OUTPUT|IN_OUT|GLOBAL|TEMP|STAT|EXTERNAL|INST|ACCESS|CONFIG))?$/.test(key) ||
      key === 'STRUCT'
    ) {
      statement = [];
      section = key;
      block++;
      while (['RETAIN', 'PERSISTENT', 'NON_RETAIN', 'CONSTANT'].includes(tokens[i + 1]?.k))
        section += ' ' + tokens[++i].k;
    } else if (key === 'END_VAR' || key === 'END_STRUCT') {
      flush();
      section = '';
      parameterList = false;
    } else if (t.v === ';') {
      flush(t);
    } else if (section) statement.push(t);
    else if (
      [
        'PROGRAM',
        'FUNCTION',
        'FUNCTION_BLOCK',
        'METHOD',
        'ACTION',
        'PROPERTY',
        'TYPE',
        'END_PROGRAM',
        'END_FUNCTION',
        'END_FUNCTION_BLOCK',
        'END_ACTION',
        'END_METHOD',
        'END_TYPE',
        'END_PROPERTY',
      ].includes(key)
    ) {
      while (
        tokens[i + 1]?.line === t.line &&
        !tokens[i + 1].k.startsWith('VAR') &&
        tokens[i + 1].k !== 'STRUCT'
      )
        i++;
    } else if (['IF', 'ELSIF', 'CASE', 'WHILE', 'FOR'].includes(key)) {
      flush();
      const end = key === 'CASE' ? 'OF' : key === 'WHILE' || key === 'FOR' ? 'DO' : 'THEN';
      while (tokens[i + 1] && tokens[i + 1].k !== end && tokens[i + 1].v !== ';') statement.push(tokens[++i]);
      if (tokens[i + 1]?.k === end) i++;
      else issues.push('Incomplete condition at ' + t.line);
      const label = key + ' ' + join(statement).slice(0, 250);
      const start = hits.length;
      const prev = key === 'ELSIF' ? frames.pop() : undefined;
      flush();
      const prior = prev ? [...prev.prior, prev.label].slice(-12) : [];
      const guards = [
        ...(prev?.guards ?? []),
        ...hits
          .slice(start)
          .filter((h) => h.access === 'read')
          .map((h) => h.name),
      ].slice(0, 32);
      frames.push({ kind: key === 'ELSIF' ? 'IF' : key, label, prior, guards });
    } else if (key === 'ELSE') {
      flush();
      const f = frames.at(-1);
      if (f) f.label = 'ELSE after ' + [...f.prior, f.label].join(' / ').slice(0, 220);
    } else if (key.startsWith('END_')) {
      flush();
      frames.pop();
    } else if (key === ':' && frames.at(-1)?.kind === 'CASE') {
      const f = frames.at(-1)!;
      f.label = f.label.split(' → ')[0] + ' → ' + join(statement);
      statement = [];
    } else statement.push(t);
  }
  flush();
  if (frames.length || section) issues.push('Incomplete control or declaration block');
  return { file, object, declarations, hits, issues: [...new Set(issues)], hash };
}

/** Resolve only the selected editor buffer, without scanning other project files. */
export function watchReferences(text:string) {
  const refs:WatchReference[]=[];
  parse('',text,'','',refs);
  return refs;
}

export function variableLine(text:string, name:string) {
  return parse('',text,'','').declarations.find(d=>upper(d.name)===upper(name))?.line;
}

export function indexSources(root: string, names: Map<string, string>) {
  const units: Unit[] = [];
  let totalHits = 0;
  let bytes = 0;
  function walk(dir: string) {
    for (const ent of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) throw Error('Unsupported link in source tree');
      if (ent.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!ent.isFile() || !/\.st$/i.test(ent.name)) continue;
      const file = path.relative(root, abs).split(path.sep).join('/');
      const source = safeFile(root, file);
      bytes += fs.statSync(source).size;
      if (bytes > 32 * 1024 * 1024 || units.length >= 5000)
        throw Error('Source scan exceeds 32 MiB or 5000 files');
      const text = fs.readFileSync(source, 'utf8');
      const object = names.get(file) || ent.name.slice(0, -3);
      const hash = createHash('sha256').update(text).digest('hex');
      const key = JSON.stringify([root, file, object]);
      const prev = cache.get(key);
      const u = prev?.hash === hash ? prev : parse(file, text, object, hash);
      totalHits += u.hits.length + u.declarations.length;
      if (totalHits > 300000) throw Error('Static index exceeds 300000 records');
      units.push(u);
      if (prev) cachedRecords -= prev.declarations.length + prev.hits.length;
      cache.delete(key);
      cache.set(key, u);
      cachedRecords += u.declarations.length + u.hits.length;
      while (cache.size > 512 || cachedRecords > 100000) {
        const oldest = cache.keys().next().value!;
        const evicted = cache.get(oldest)!;
        cachedRecords -= evicted.declarations.length + evicted.hits.length;
        cache.delete(oldest);
      }
    }
  }
  walk(root);
  return units;
}
export function traceIndex(units: Unit[], variable: string, scope: string, direction: string, depth: number) {
  const declarations = units.flatMap((u) => u.declarations);
  const qualifiedName = variable.split(/[.[]/).slice(0, 2).join('.');
  const exact = declarations.some((d) => upper(d.object + '.' + d.name) === upper(qualifiedName));
  const rootName = exact ? qualifiedName : variable.split(/[.[]/)[0];
  const roots = declarations.filter(
    (d) =>
      (!scope || d.file === scope || upper(d.object) === upper(scope)) &&
      [d.name, d.object + '.' + d.name].some((n) => upper(n) === upper(rootName)),
  );
  const id = (d: Declaration) => d.file + '::' + upper(d.name);
  const localIndex = new Map<string, Declaration[]>();
  const qualifiedIndex = new Map<string, Declaration[]>();
  const byName = new Map<string, Declaration[]>();
  for (const d of declarations) {
    const k = upper(d.name);
    const local = id(d),
      qualified = upper(d.object) + '.' + k;
    if (!localIndex.has(local)) localIndex.set(local, []);
    localIndex.get(local)!.push(d);
    if (!qualifiedIndex.has(qualified)) qualifiedIndex.set(qualified, []);
    qualifiedIndex.get(qualified)!.push(d);
    if (!d.section.startsWith('VAR_GLOBAL')) continue;
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k)!.push(d);
  }
  const unresolved = new Set<string>();
  function resolve(file: string, name: string) {
    const parts = upper(name).split(/[.[]/);
    const candidates = byName.get(parts[0]) || [];
    const local = localIndex.get(file + '::' + parts[0]);
    const qualified = parts[1] ? qualifiedIndex.get(parts[0] + '.' + parts[1]) : undefined;
    const matching = local ?? qualified ?? candidates;
    if (matching.length === 1) return id(matching[0]);
    if (unresolved.size < 20) unresolved.add(name);
    return '';
  }
  if (roots.length !== 1) return { status: roots.length ? 'ambiguous' : 'not-found', items: roots };
  const hits = units
    .flatMap((u) => u.hits)
    .filter((h) => h.access !== 'call' || h.inputs.length > 0)
    .map((h) => ({
      ...h,
      symbol: resolve(h.file, h.name),
      guardSources: h.guards.map((n) => resolve(h.file, n)).filter(Boolean),
      sources: h.inputs.map((n) => resolve(h.file, n)).filter(Boolean),
    }));
  const items: ((typeof hits)[number] & { depth: number })[] = [];
  let frontier = new Set([id(roots[0])]);
  const seen = new Set<string>();
  for (let level = 0; level < depth && frontier.size; level++) {
    for (const key of frontier) seen.add(key);
    const next = new Set<string>();
    for (const h of hits) {
      if (
        direction === 'references'
          ? frontier.has(h.symbol)
          : h.access !== 'read' &&
            (direction === 'upstream'
              ? frontier.has(h.symbol)
              : [...h.sources, ...h.guardSources].some((k) => frontier.has(k)))
      ) {
        items.push({ ...h, depth: level + 1 });
        if (direction !== 'references')
          for (const k of direction === 'upstream' ? [...h.sources, ...h.guardSources] : [h.symbol])
            if (k && !seen.has(k)) next.add(k);
      }
    }
    frontier = next;
  }
  return {
    status: 'static-candidates',
    declaration: roots[0],
    items,
    unresolvedInWorkspace: [...unresolved],
    multipleWriterCandidates:
      hits.filter((h) => h.symbol === id(roots[0]) && h.access === 'write').length > 1,
  };
}

export function callChain(units: Unit[], entry: string, depth: number) {
  const items: (Hit & { target: string; depth: number })[] = [];
  let frontier = units.filter((u) => upper(u.object) === upper(entry) || u.file === entry);
  if (frontier.length !== 1) throw Error('Select one entry object by relative path');
  const seen = new Set<Unit>();
  for (let i = 1; i <= depth; i++) {
    const next = new Set<Unit>();
    for (const u of frontier) {
      if (seen.has(u)) continue;
      seen.add(u);
      for (const h of u.hits.filter((h) => h.access === 'call')) {
        const type = u.declarations.find((d) => upper(d.name) === upper(h.name))?.type || h.name;
        const candidates = units.filter((v) => upper(v.object) === upper(type));
        if (candidates.length === 1) next.add(candidates[0]);
        items.push({ ...h, target: candidates.length === 1 ? candidates[0].file : 'unresolved', depth: i });
      }
    }
    frontier = [...next];
  }
  return items;
}

// Compare explicit named CAN arguments only. Driver-specific positional conventions are unknown.
export function frameCandidates(units: Unit[]) {
  return units.flatMap((u) =>
    u.hits
      .filter((h) => h.access === 'call' && /can/i.test(h.name))
      .map((h) => {
        const field = (keys: string) =>
          new RegExp('\\b(?:' + keys + ')\\s*:=\\s*([\\w#]+)\\s*(?=,|\\))', 'i').exec(h.expression)?.[1];
        const literal = field('ID|CAN_ID|COB_ID|MessageId');
        const id =
          literal && /^(16#[0-9a-f]+|[0-9]+)$/i.test(literal) ? Number(literal.replace(/^16#/, '0x')) : null;
        const buffer = field('Data|Buffer|Payload');
        const bits = buffer
          ? u.hits
              .filter((b) => upper(b.name).startsWith(upper(buffer) + '[') && /\[\d+\]\.\d+$/.test(b.name))
              .map((b) => ({ bit: b.name.slice(buffer.length), access: b.access, line: b.line }))
          : [];
        return {
          file: h.file,
          line: h.line,
          call: h.name,
          id,
          buffer,
          bits: bits.slice(0, 100),
          limited: bits.length > 100,
          length: field('DLC|Length'),
          extended: field('Extended|IDE|ExtendedFrame'),
          direction: /send|transmit|write|tx/i.test(h.name)
            ? 'tx'
            : /receive|recv|read|rx/i.test(h.name)
              ? 'rx'
              : 'unknown',
        };
      }),
  );
}

export function compareFrames(local: Unit[], other: Unit[]) {
  const tx = frameCandidates(local).filter((f) => f.direction === 'tx');
  return frameCandidates(other)
    .filter((f) => f.direction === 'rx')
    .map((receiver) => {
      const candidates = tx.filter((f) => receiver.id !== null && receiver.id === f.id);
      const sender = candidates.length === 1 ? candidates[0] : undefined;
      const review: string[] = [];
      if (!sender) review.push('No unique sender by literal ID');
      else {
        for (const key of ['length', 'extended'] as const) {
          if (sender[key] && receiver[key] && upper(sender[key]) !== upper(receiver[key]))
            review.push(key + ' arguments differ');
        }
        if (!sender.limited && !receiver.limited && sender.buffer && receiver.buffer) {
          for (const b of receiver.bits.filter((b) => b.access === 'read')) {
            if (!sender.bits.some((a) => a.bit === b.bit && a.access === 'write'))
              review.push('No explicit local bit write found for ' + b.bit);
          }
        }
      }
      return { receiver, sender, review: [...new Set(review)] };
    });
}
