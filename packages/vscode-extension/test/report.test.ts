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

import en from '../package.nls.json';
import zh from '../package.nls.zh-cn.json';
import manifest from '../package.json';

it('maps every command by ID, including destructive commands',()=>{
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  for(const command of manifest.contributes.commands) {
    expect(command.title).toBe('%'+command.command+'%');
    expect(zh).toHaveProperty([command.command]);
  }
  expect(zh['codesysAnywhere.deleteObject']).toBe('删除 ST 对象');
  expect(zh['codesysAnywhere.acceptRemote']).toBe('采用 CODESYS 版本');
});
