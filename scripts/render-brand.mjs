import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const dir='assets/brand/';
const tmp=mkdtempSync(join(tmpdir(),'anywhere-icons-'));
try {
  const targets=[['app-icon',1024],['app-icon',256],['mark-dark',1024],['mark-light',1024]];
  const sources=targets.map(([name,size])=>[size,Buffer.from(readFileSync(dir+name+'.svg','utf8')
    .replace('width="1024" height="1024"','width="'+size+'" height="'+size+'"')).toString('base64')]);
  const html=join(tmp,'icons.html');
  writeFileSync(html,`<body hidden><script>
    Promise.all(${JSON.stringify(sources)}.map(async ([size,svg])=>{
      const img=new Image();
      img.src='data:image/svg+xml;base64,'+svg;
      await img.decode();
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=size;
      canvas.getContext('2d').drawImage(img,0,0,size,size);
      return canvas.toDataURL().split(',')[1];
    })).then(data=>document.body.textContent=data.join('|'));
  </script>`);
  const browser=process.env.CHROME_BIN || (process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'chromium');
  const dom=execFileSync(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--virtual-time-budget=4000','--user-data-dir='+join(tmp,'profile'),'--dump-dom',pathToFileURL(html).href],{encoding:'utf8',maxBuffer:8000000});
  const files=dom.match(/<body[^>]*>([A-Za-z0-9+/=|]+)<\/body>/)?.[1].split('|');
  if(files?.length!==targets.length)throw Error('Could not render all logo sizes');
  targets.forEach(([name,size],i)=>writeFileSync(dir+name+'-'+size+'.png',Buffer.from(files[i],'base64')));
  copyFileSync(dir+'app-icon-256.png','packages/vscode-extension/resources/icons/extension-icon.png');
} finally {rmSync(tmp,{recursive:true,force:true});}
