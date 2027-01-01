import fs from 'node:fs';
import path from 'node:path';
import { safeFile, safeSourceRoot } from './sourceIndex';
import { expandRecording } from './watchRecording';
import type { MonitorSample } from './monitorSamples';

export function readCaptureFile(workspace: string, file: string): unknown {
  const folder = safeSourceRoot(workspace, path.join(workspace, '.codesys-anywhere', 'evidence'));
  const source = safeFile(folder, file, /\.capture\.json$/i);
  return expandRecording(JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, '')));
}

export function captureSignalNames(input: unknown): string[] {
  if (!input || typeof input !== 'object' || !('frames' in input) || !Array.isArray(input.frames))
    throw Error('Invalid capture');
  if (!input.frames.length) return [];
  const values: unknown = input.frames[0]?.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw Error('Invalid capture frame');
  const names = Object.keys(values);
  if (names.length > 8 || names.some(n => !n.trim() || n.length > 256))
    throw Error('Invalid capture signal list');
  return names;
}

export function readEvidenceRows(workspace: string, file: string) {
  const folder = safeSourceRoot(workspace, path.join(workspace, '.codesys-anywhere', 'evidence'));
  const lines = fs
    .readFileSync(safeFile(folder, file, /\.(csv|log)$/i), 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const csv = /\.csv$/i.test(file);
  if (csv && lines.shift()?.trim() !== 'time,signal,value')
    throw Error('Expected time,signal,value CSV header');
  const previous = new Map<string, { value: string | null; time: string }>();
  return lines.flatMap((line, i) => {
    if (!line.trim()) return [];
    const row = i + (csv ? 2 : 1);
    const parts = csv
      ? line.split(',')
      : line.match(/^\((\d+(?:\.\d+)?)\)\s+(\S+)\s+([a-f0-9]{3}|[a-f0-9]{8})#((?:[a-f0-9]{2}){0,8})$/i);
    if (!parts || (csv && (parts.length !== 3 || !parts[0].trim() || !parts[1].trim() || line.includes('"'))))
      throw Error('Unsupported evidence format at line ' + row);
    const time = csv ? parts[0] : parts[1],
      signal = csv ? parts[1] : parts[2] + ':' + parts[3];
    const value = csv ? parts[2].trim() || null : parts[4];
    const last = previous.get(signal);
    previous.set(signal, { value, time });
    const delta =
      last && Number.isFinite(Number(time)) && Number.isFinite(Number(last.time))
        ? Number(time) - Number(last.time)
        : null;
    return [
      {
        row,
        time,
        signal,
        value,
        delta,
        changed: last?.value == null || value == null ? null : last.value !== value,
      },
    ];
  });
}

function sampleNumber(text: string, row: number) {
  const value = Number(text);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text) ||
      !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    throw Error('Expected a finite, safely representable number at line ' + row);
  return value;
}

function sampleValue(text: string | null, kind: 'bool' | 'number', row: number) {
  if (text === null) return null;
  if (kind === 'number') return sampleNumber(text, row);
  if (/^(true|1)$/i.test(text)) return true;
  if (/^(false|0)$/i.test(text)) return false;
  throw Error('Expected true, false, 1 or 0 at line ' + row);
}

export function signalSamples(
  rows: ReturnType<typeof readEvidenceRows>,
  variable: string,
  kind: 'bool' | 'number',
  unit: 'ms' | 's',
): MonitorSample[] {
  const scale = unit === 's' ? 1000 : 1;
  const samples = rows
    .filter(({ signal }) => signal === variable)
    .map(({ time, value, row }) => ({
      timeMs: sampleNumber(time.trim(), row) * scale,
      value: sampleValue(value, kind, row),
    }));
  if (!samples.length) throw Error('No matching signal in CSV');
  return samples;
}
