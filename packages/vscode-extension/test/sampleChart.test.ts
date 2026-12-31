import { Script } from 'node:vm';
import { expect, it } from 'vitest';
import { sampleChartHtml } from '../src/ui/sampleChart';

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
