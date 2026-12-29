import {it,expect} from 'vitest';
import {configureLanguage,tr} from '../src/ui/language';
import {renderReport} from '../src/ui/report';
it('uses VS Code locale, escapes untrusted configuration and falls back to English',()=>{
  configureLanguage('zh-CN');
  const html=renderReport('inspect',{sections:{devices:{status:'partial',manual:'Review',issues:[],items:[{name:'<script>write()</script>'}]}}});
  expect(html).toContain('部分读取');
  expect(html).not.toContain('<script>');
  configureLanguage('fr-CA');
  expect(tr('OFFLINE')).toBe('OFFLINE');
});
