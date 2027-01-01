import { captureSignalNames, captureSamples, summarizeCapture } from '@codesys-anywhere/core';
import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { sampleChartHtml } from '../src/ui/sampleChart';

it('keeps local suggestions in live mode and overview in offline replay',()=>{
  const lane=[{name:'Main.Motor.Speed',kind:'number' as const,points:[]}];
  for(const replay of [false,true]) {
    const html=sampleChartHtml('test',lane,375,undefined,true,true,replay,!replay);
    expect(html.includes('id="variable"')).toBe(!replay);
    expect(html.includes('id="overview"')).toBe(replay);
    expect(()=>new Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1])).not.toThrow();
  }
});

it('starts Watch with empty lanes and keeps the interactive chart in the same webview', () => {
  const html = sampleChartHtml('', [{ name: 'Main.caSimWave', kind: 'number', points: [] }], 375, undefined, true);
  expect(html).toContain('Freeze display');
  expect(html).toContain('Main.caSimWave');
  expect(html).toContain('id="cancel"');
  const source = html.match(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/)![1];
  expect(() => new Script(source)).not.toThrow();
});

it('renders local sample gaps without embedding untrusted labels in the chart script', () => {
  const html = sampleChartHtml('file.csv', [{
    name: '</script><script>alert(1)</script>',
    kind: 'bool',
    points: [{ timeMs: 0, value: false }, { timeMs: 100, value: null }, { timeMs: 200, value: true }],
  }], 150);
  expect(html).toContain('data-gaps="[[0,200]]"');
  expect(html).toContain('↑ 0   ↓ 0');
  expect(html).toContain('&lt;script&gt;');
  expect(html.match(/<script/g)).toHaveLength(1);
  const [, nonce, source] = html.match(/<script nonce="([a-f0-9]+)">([\s\S]*?)<\/script>/)!;
  expect(html).toContain("script-src 'nonce-" + nonce + "'");
  expect(source).not.toContain('alert(1)');
  expect(() => new Script(source)).not.toThrow();
});

it('matches offline capture summaries and exposes an interrupted window without filling an edge', () => {
  const input = {
    durationMs: 1000, elapsedMs: 520, intervalMs: 250, endReason: 'cancelled', missedSlots: 1,
    frames: [
      { timeMs: 0, slot: 0, readMs: 5, values: { Enable: false, Speed: 0 } },
      { timeMs: 500, slot: 2, readMs: 5, values: { Enable: true, Speed: 42 } },
    ],
  };
  expect(captureSignalNames(input)).toEqual(['Enable', 'Speed']);
  const { points, capture } = captureSamples(input, 'Enable');
  const html = sampleChartHtml('sample.capture.json', [{ name: 'Enable', points, kind: 'bool' }], 900, capture);
  expect(html).toContain('cancelled');
  expect(html).toContain('520 / 1000 ms');
  expect(html).toContain('data-gaps="[[0,500]]"');
  expect(html).toContain('↑ 0   ↓ 0');
  expect(html).not.toContain('Speed');
  expect(summarizeCapture(input, 'Enable', 'bool', 900).summary).toMatchObject({
    status: 'partial', changes: 0, missing: 1, capture,
  });
});
