// Run the packaged Windows executable in an isolated portable profile.
// CDP drives the real WebView2 and Rust bridge; only watcher arrival is emitted.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { floatingBrowser } from './helpers/floating-test-browser.mjs';
import { windowsNativePointer } from './helpers/windows-native-pointer.mjs';

assert.equal(process.platform, 'win32', 'This test requires actual Windows WebView2');
const binary = resolve(process.env.PICLITE_BINARY);
const directory = await mkdtemp(join(tmpdir(), 'piclite-native-ui-'));
const artifacts = resolve(process.env.ARTIFACTS || 'native-ui-artifacts');
await mkdir(artifacts, { recursive: true });
const executableName = `PicLiteNativeUITest-${process.pid}.exe`;
const executable = join(directory, executableName);
await copyFile(binary, executable);
await writeFile(join(directory, 'portable.txt'), 'Isolated CI test profile');
const sources = [];
for (let n = 1; n <= 3; n++) {
  const path = join(directory, `source-${n}.webp`);
  await copyFile('public/studio-coast.webp', path);
  sources.push(path);
}
const endpoint = 'http://127.0.0.1:9471';
const debugArguments = '--remote-debugging-port=9471 --remote-debugging-address=127.0.0.1';
const policyKey = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
// Hosted Windows runners can ignore environment overrides for elevated apps.
// Set only a uniquely named, temporary test executable's supported policy.
const useMachinePolicy = process.env.GITHUB_ACTIONS === 'true';
if (useMachinePolicy) {
  const policy = spawnSync('reg.exe',['add',policyKey,'/v',executableName,'/t','REG_SZ','/d',debugArguments,'/f','/reg:64'],{encoding:'utf8'});
  assert.equal(policy.status,0,policy.stdout + policy.stderr);
}
const app = spawn(executable, [], { env: { ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: debugArguments,
}, stdio: ['ignore', 'pipe', 'pipe'] });
let appLog = '';
app.stdout.on('data', b => { appLog += b; });
app.stderr.on('data', b => { appLog += b; });
app.on('error', e => { appLog += e.stack; });
async function targetFor(dropzone) {
  let lastObservation;
  for (let n = 0; n < 240; n++) {
    if (app.exitCode !== null) throw Error(`App exited: ${app.exitCode}\n${appLog}`);
    try {
      const pages = await fetch(endpoint + '/json/list', {signal:AbortSignal.timeout(3000)}).then(r => r.json());
      lastObservation = pages;
      // WebView2 reports targets as "webview", unlike Chrome's "page".
      const page = pages.find(p => p.webSocketDebuggerUrl && (p.url.includes('tauri.localhost') || p.url.startsWith('tauri://localhost')) && p.url.includes('window=dropzone') === dropzone);
      if (page) return page;
    } catch (error) { lastObservation = String(error); }
    await new Promise(r => setTimeout(r, 250));
  }
  const diagnostics = spawnSync('powershell.exe',['-NoProfile','-Command',`Get-CimInstance Win32_Process | Where-Object {$_.Name -match 'piclite|msedgewebview2'} | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Depth 2`],{encoding:'utf8'});
  throw Error('Timed out waiting for native WebView2\n' + JSON.stringify(lastObservation) + '\n' + diagnostics.stdout + '\n' + appLog);
}
const report = { platform: process.arch, cases: [], pages: [] };
const pointer = windowsNativePointer();
try {
  await floatingBrowser(async ({ evaluate: ev, wait }) => {
    await wait('!!window.picLite?.showDropzoneWindow');
    assert.equal(await ev('picLite.platform'), 'win32');
    await wait(`!!document.querySelector('[data-tool-id=workspace]')`);
    await ev(`(()=>{const key='piclite.workspacePlugins.v2';localStorage.setItem(key,JSON.stringify([{id:'convert',kind:'builtin',enabled:true}]));dispatchEvent(new StorageEvent('storage',{key}));})()`);
    await wait(`!!document.querySelector('[data-tool-id=convert]')`);
    await ev(`(()=>{const onFileDrop=picLite.onFileDrop;picLite.onFileDrop=callback=>{window.dropIntoPlugin=callback;return onFileDrop(callback)};document.querySelector('[data-tool-id=convert]').click()})()`);
    await wait(`!!document.querySelector('.converter-page') && typeof dropIntoPlugin==='function'`);
    await ev(`dropIntoPlugin({type:'drop',paths:${JSON.stringify(sources)}})`);
    await wait(`document.querySelectorAll('.converter-page .tool-queue-list article').length===${sources.length}`);
    for (const [format, extension, magic] of [['PNG', 'png', '89504e470d0a1a0a'], ['JPEG', 'jpg', 'ffd8ff']]) {
      await ev(`(()=>{[...document.querySelectorAll('.conversion-format-grid button')].find(b=>b.querySelector('strong').textContent===${JSON.stringify(format)}).click();})()`);
      await ev(`document.querySelector('.converter-page .tool-actions .primary').click()`);
      await wait(`(()=>{const rows=[...document.querySelectorAll('.converter-result-list article.done small')];return rows.length===${sources.length}&&rows.every(row=>row.title.endsWith('.${extension}'));})()`);
      const outputs = await ev(`Array.from(document.querySelectorAll('.converter-result-list article.done small'),row=>row.title)`);
      for (const output of outputs) {
        assert.equal((await readFile(output)).subarray(0, magic.length / 2).toString('hex'), magic);
      }
    }
    const prefs = { theme: 'dark', language: 'en', floatingStyle: 'immersive', interfaceFontScale: 150, autoCheckUpdates: false, clipboardWatcherEnabled: false, allowFloatingCapture: true };
    await ev(`localStorage.setItem('piclite.desktopPreferences.v1',${JSON.stringify(JSON.stringify(prefs))});localStorage.setItem('piclite.desktop.clop-settings.v1',JSON.stringify({appearance:'dark',language:'en',autoHideResults:false,clipboardOptimiser:false,updateCheckFrequency:'never',floatingDisplayMode:'stack',floatingActions:['downscale','undo','quality','copy','upload','save'],showCopyClearButtons:true,preset:{mode:'manual',quality:73,scale:80,format:'webp',stripMetadata:false,preventLarger:false,targetSizeKb:0}}));dispatchEvent(new StorageEvent('storage',{key:'piclite.desktopPreferences.v1'}));picLite.showDropzoneWindow()`);
  }, { endpoint, target: await targetFor(false) });

  await floatingBrowser(async ({ send, evaluate: ev, wait, click }) => {
    await wait('picLite?.windowLabel === "dropzone"');
    const move = async (x, y) => {
      await pointer.move({ x, y }, ev);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    };
    await ev('picLite.setContentProtected(false)');
    const preset = await ev('JSON.parse(localStorage.getItem("piclite.desktop.clop-settings.v1")).preset');
    for (const mode of ['list']) for (const [width,height] of [[246,188],[392,300]]) {
      await ev(`(()=>{picLite.resizeDropzoneWindow(${width},${height});const key='piclite.desktop.clop-settings.v1';localStorage.setItem(key,JSON.stringify({...JSON.parse(localStorage.getItem(key)),floatingDisplayMode:'${mode}'}));dispatchEvent(new StorageEvent('storage',{key}));})()`);
      await wait(`Math.abs(innerWidth-${width})<=1 && document.querySelector('main')?.classList.contains('display-${mode}')`);
      const empty=await ev(`(()=>{const f=document.querySelector('.floating-empty-footer'),r=f.getBoundingClientRect();return{bottom:r.bottom,hits:[...f.querySelectorAll('button')].map(b=>{const p=b.getBoundingClientRect();return p.width>0&&document.elementFromPoint(p.x+p.width/2,p.y+p.height/2)?.closest('button')===b})}})()`);
      assert.ok(Math.abs(height-empty.bottom-(width<=260?6:12))<2,JSON.stringify({mode,width,height,empty}));
      assert.equal(empty.hits.length,5);assert.ok(empty.hits.every(Boolean));
      report.cases.push({empty:true,mode,width,height});
    }
    await ev(`(()=>{const key='piclite.desktop.clop-settings.v1';localStorage.setItem(key,JSON.stringify({...JSON.parse(localStorage.getItem(key)),floatingDisplayMode:'stack'}));dispatchEvent(new StorageEvent('storage',{key}));})()`);
    let latestOutput;
    for (let n = 0; n < sources.length; n++) {
      const path = sources[n];
      const original = await readFile(path);
      const [result] = await ev(`picLite.quickCompressPaths([${JSON.stringify(path)}],{mode:'manual',quality:${70 + n},scale:80,format:'image/webp',stripMetadata:true,preventLarger:false,exportMode:'rename',exportSuffix:'-ci'})`);
      assert.ok(result?.output && !result.error, JSON.stringify(result));
      latestOutput = result.output;
      assert.ok((await readFile(result.output)).length > 0);
      assert.deepEqual(await readFile(path), original, 'Source file preserved');
      const event = { type: 'success', file: path, output: result.output, originalBytes: result.originalBytes, outputBytes: result.outputBytes, time: n + 1 };
      await ev(`window.__TAURI_INTERNALS__.invoke('plugin:event|emit',{event:'watcher:event',payload:${JSON.stringify(event)}})`);
      await wait(`document.querySelector('.floating-result-next')?.textContent === '1/${n + 1}' || (${n}===0 && !!document.querySelector('.result-metrics'))`);
    }
    await wait(`!!document.querySelector('.floating-footer button[title^="Choose local images"]:enabled')`);
    const active = '.integrated-result-card.active';
    await click(`${active} .result-actions [data-action="copy-file"]`);
    await wait(`document.querySelector('.automatic-badge')?.textContent === 'Compressed file copied'`);
    const compressed=await readFile(latestOutput);
    const fileClipboard = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',`Add-Type -AssemblyName System.Windows.Forms; $files=[Windows.Forms.Clipboard]::GetFileDropList(); if ($files.Count -ne 1) { throw 'Expected exactly one compressed file' }; @{name=[IO.Path]::GetFileName($files[0]); bytes=[Convert]::ToBase64String([IO.File]::ReadAllBytes($files[0])); image=[Windows.Forms.Clipboard]::ContainsImage()} | ConvertTo-Json -Compress`],{encoding:'utf8'});
    assert.equal(fileClipboard.status,0,fileClipboard.stderr);
    const pastedFile=JSON.parse(fileClipboard.stdout);
    assert.equal(pastedFile.image,false,'An exact file paste must not offer a competing bitmap');
    assert.equal(pastedFile.name,basename(latestOutput));
    assert.deepEqual(Buffer.from(pastedFile.bytes,'base64'),compressed);
    await click(`${active} [data-action="more"]`);
    const compatibleCopy = `${active} .floating-overflow-menu [data-action="copy"]`;
    await wait(`!!document.querySelector(${JSON.stringify(compatibleCopy)})`);
    await ev(`document.querySelector(${JSON.stringify(compatibleCopy)}).scrollIntoView({block:'nearest'})`);
    await click(compatibleCopy);
    await wait(`document.querySelector('.automatic-badge')?.textContent === 'Copied successfully'`);
    const clipboard = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-STA','-Command', `Add-Type -AssemblyName System.Windows.Forms; $stream=[Windows.Forms.Clipboard]::GetData('image/webp'); if ($null -eq $stream) { throw 'Missing original encoded image' }; @{files=@([Windows.Forms.Clipboard]::GetFileDropList()); image=[Windows.Forms.Clipboard]::ContainsImage(); encoded=[Convert]::ToBase64String($stream.ToArray())} | ConvertTo-Json -Compress`], {encoding:'utf8'});
    assert.equal(clipboard.status,0,clipboard.stderr);
    const copied=JSON.parse(clipboard.stdout);
    assert.equal(copied.image,true,'Image-only paste targets must recognise an image');
    assert.deepEqual(copied.files,[],'WebP clipboard results must not be advertised as file attachments');
    assert.deepEqual(Buffer.from(copied.encoded,'base64'),compressed,'Copied bytes and size must exactly match the compressed result');
    const imported=await ev('(async()=>{const image=await picLite.readClipboardImage();return {...image,data:Array.from(image.data)}})()');
    assert.deepEqual(Buffer.from(imported.data),compressed,'Native re-import must not decode WebP into PNG');
    assert.equal(imported.type,'image/webp');assert.equal(imported.name,basename(latestOutput));
    report.clipboard={image:true,exactCompressedBytes:compressed.length,reimport:{name:imported.name,type:imported.type,bytes:imported.data.length},fileMode:{name:pastedFile.name,bytes:compressed.length}};
    // Native resize commands cap logical dimensions at 520 × 420.
    for (const [width, height] of [[392,330],[520,420],[280,220],[246,188],[460,360]]) {
      await ev(`picLite.resizeDropzoneWindow(${width},${height})`);
      await wait(`Math.abs(innerWidth-${width})<=1 && Math.abs(innerHeight-${height})<=1`);
      for (const style of ['immersive']) for (const theme of ['light','dark']) {
        await ev(`localStorage.setItem('piclite.desktopPreferences.v1',JSON.stringify({...JSON.parse(localStorage.getItem('piclite.desktopPreferences.v1')),theme:'${theme}',floatingStyle:'${style}'}));dispatchEvent(new StorageEvent('storage',{key:'piclite.desktopPreferences.v1'}));document.activeElement?.blur()`);
        await wait(`document.querySelector('main')?.dataset.floatingStyle==='${style}' && document.documentElement.dataset.theme==='${theme}'`);
        await move(width-20,height*.4);
        await wait(`getComputedStyle(document.querySelector('.result-hover-actions')).opacity==='1'`);
        const layout = await ev(`(() => {
          const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}};
          const cards=[...document.querySelectorAll('.integrated-result-card')];
          return {actionsByCard:cards.map(card=>({card:rect(card),buttons:[...card.querySelectorAll('.result-actions button')].map(rect)})),footer:[...document.querySelectorAll('.floating-footer button')].map(b=>{const r=rect(b);return{...r,hit:document.elementFromPoint(r.x+r.w/2,r.y+r.h/2)?.closest('button')===b}}),filenames:document.querySelectorAll('.result-name,.floating-filename-badge').length,preview:!!document.querySelector('.result-card img')?.complete};
        })()`);
        assert.equal(layout.actionsByCard.length, 3);
        assert.ok(layout.actionsByCard.every(card=>card.buttons.length===6),JSON.stringify(layout.actionsByCard));
        for(const {card,buttons} of layout.actionsByCard) {
          assert.ok(buttons.every(b=>b.x>=card.x-1&&b.y>=card.y-1&&b.right<=card.right+1&&b.bottom<=card.bottom+1),JSON.stringify({card,buttons}));
          assert.equal(new Set(buttons.map(b=>Math.round(b.y))).size, 2);
          assert.equal(new Set(buttons.map(b=>Math.round(b.x))).size, 3);
        }
        assert.ok(layout.footer.every(b=>b.w>0&&b.h>0&&b.x>=0&&b.right<=width+1&&b.hit), JSON.stringify(layout.footer));
        assert.equal(layout.filenames, 0);
        if (style==='immersive' && width===392) assert.ok(layout.actionsByCard.every(card=>card.buttons.every(b=>b.w>=67&&b.w<=69)));
        if (style==='immersive' && width===520) assert.ok(layout.actionsByCard.every(card=>card.buttons.every(b=>b.w>=80&&b.w<=85)));
        if (style==='classic') assert.ok(layout.actionsByCard.every(card=>card.buttons.every(b=>b.w===(width<=340?38:42))));
        await click('[data-action="more"]');
        await wait('!!document.querySelector(".floating-overflow-menu")');
        await move(width+30,height+30);
        await wait('!document.querySelector(".floating-overflow-menu")');
        await wait(`getComputedStyle(document.querySelector('.result-hover-actions')).opacity==='0'`);
        assert.equal(await ev('getComputedStyle(document.querySelector(".result-metrics")).visibility'),'visible','mouse click focus must not pin the mask');
        const metric = await ev('document.querySelector(".result-metrics").textContent');
        await click('.floating-collapse-button');
        await wait('!!document.querySelector(".is-collapsed")');
        assert.equal(await ev('picLite.getFloatingCollapsed()'), true);
        await click('.floating-collapsed-logo');
        await wait('!!document.querySelector(".result-card")');
        assert.equal(await ev('picLite.getFloatingCollapsed()'), false);
        assert.equal(await ev('document.querySelector(".result-metrics").textContent'), metric);
        report.cases.push({width,height,style,theme,button:layout.actionsByCard[0].buttons[0].w,footer:layout.footer.length});
        console.log('PASS native WebView2',width,height,style,theme);
        if(width===392&&theme==='dark') {
          const shot=await send('Page.captureScreenshot',{format:'png'});
          await writeFile(join(artifacts,`${style}-${process.arch}.png`),Buffer.from(shot.data,'base64'));
        }
      }
    }
    await ev(`localStorage.setItem('piclite.desktopPreferences.v1',JSON.stringify({...JSON.parse(localStorage.getItem('piclite.desktopPreferences.v1')),floatingStyle:'immersive'}));dispatchEvent(new StorageEvent('storage',{key:'piclite.desktopPreferences.v1'}))`);
    await wait('!!document.querySelector(".floating-result-next")');
    for(let n=0;n<4;n++) {report.pages.push(await ev(`(()=>{const list=document.querySelector('.floating-list');return [...list.querySelectorAll('.floating-result-next')].find(b=>b.getBoundingClientRect().top>=0&&b.getBoundingClientRect().top<innerHeight)?.textContent})()`));await ev(`(()=>{const list=document.querySelector('.floating-list');[...list.querySelectorAll('.floating-result-next')].find(b=>b.getBoundingClientRect().top>=0&&b.getBoundingClientRect().top<innerHeight)?.click()})()`);}
    assert.deepEqual(report.pages,['1/3','2/3','3/3','1/3']);
    const order=async()=>{
      await wait('!!document.querySelector(".floating-list.list")');
      assert.equal(await ev('getComputedStyle(document.querySelector("main")).backgroundImage'),'none','expanded results have no shared image backdrop');
      await wait(`(()=>{const c=document.querySelector('.integrated-result-card').getBoundingClientRect();return Math.abs(c.width/c.height-innerWidth/innerHeight)<.01})()`);
      const cardLayout=await ev(`[...document.querySelectorAll('.integrated-result-card')].map(c=>{const r=c.getBoundingClientRect();return{width:r.width,height:r.height,image:!!c.querySelector('.floating-card-image img')}})`);
      assert.ok(cardLayout.every(c=>c.image&&Math.abs(c.width-460)<1&&Math.abs(c.height-360)<1),JSON.stringify(cardLayout));
      report.expanded=cardLayout;
      const images=await ev('[...document.querySelectorAll(".result-metrics")].map(i=>i.textContent)');
      assert.equal(await ev('!!document.querySelector(".floating-list.stack")'),false);
      return images;
    };
    await ev('document.querySelector(".floating-list").scrollTo(0,0)');
    const before=await order();assert.equal(before.length,3);assert.equal(new Set(before).size,3);
    await click('.floating-result-next');assert.deepEqual(await order(),before);
    await ev('document.querySelector(".floating-list").scrollTo(0,0)');
    assert.deepEqual(await ev('JSON.parse(localStorage.getItem("piclite.desktop.clop-settings.v1")).preset'),preset);
    await ev(`localStorage.setItem('piclite.cover-preset.v1',JSON.stringify({version:1,ui:{canvasW:'640',canvasH:'360',innerSize:'200',transparent:false,bgColor:'#1555aa',textContent:'Native cover',format:'image/webp',qualityNum:'77'},pos:{iconPos:{x:320,y:180},textPos:{x:320,y:300}},images:{bg:null}}));const original=picLite.quickCompressPaths.bind(picLite);picLite.quickCompressPaths=async(...args)=>{window.coverCompressionArgs=args;const result=await original(...args);window.coverCompressionResult=result;return result;}`);
    const beforeCover=await ev('document.querySelector(".result-metrics").textContent');
    await move(350,120);
    await click('.cover-window-trigger');
    await wait(`document.querySelector('.result-dimensions')?.textContent.includes('640') && document.querySelector('.automatic-badge').textContent.includes('Cover made')`);
    const cover=await ev('({args:coverCompressionArgs,result:coverCompressionResult,dimensions:document.querySelector(".result-dimensions").textContent})');
    assert.equal(cover.args[1].format,'image/webp');assert.equal(cover.args[1].quality,77);assert.equal(cover.args[1].scale,100);assert.match(cover.dimensions,/640.*360/);
    const coverBytes=await readFile(cover.result[0].output);assert.equal(coverBytes.toString('ascii',0,4),'RIFF');assert.equal(coverBytes.toString('ascii',8,12),'WEBP');
    await move(350,120);
    // Native test config keeps undo among the six direct actions.
    await click('.result-actions [data-action="undo"]');
    await wait(`document.querySelector('.result-metrics').textContent===${JSON.stringify(beforeCover)}`);
    assert.deepEqual(await ev('JSON.parse(localStorage.getItem("piclite.desktop.clop-settings.v1")).preset'),preset);
    report.cover={dimensions:cover.dimensions,format:cover.args[1].format,quality:cover.args[1].quality,bytes:coverBytes.length,undo:true};
    await ev(`picLite.selectImages=async()=>[{path:${JSON.stringify(sources[0])}}]`);
    await click('.floating-footer button[title^="Choose local images"]');
    await wait(`document.querySelectorAll('.floating-result-slot').length===4 && !document.querySelector('.result-state')`);
    report.status='passed';
    await writeFile(join(artifacts,'report.json'),JSON.stringify(report,null,2));
    console.log('PASS Windows packaged app: native compression, source preservation, 10 WebView2 layouts, menu focus recovery, isolated expanded backgrounds and native automatic cover/undo, footer hits, collapse/restore, cyclic paging, stable history and preset preservation');
  }, { endpoint, target: await targetFor(true), moveMouse: pointer.move });
} finally {
  pointer.close();
  await writeFile(join(artifacts,'app.log'),appLog);
  if (app.pid) spawnSync('taskkill', ['/PID',String(app.pid),'/T','/F'],{stdio:'ignore'});
  if (useMachinePolicy) spawnSync('reg.exe',['delete',policyKey,'/v',executableName,'/f','/reg:64'],{stdio:'ignore'});
  await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
