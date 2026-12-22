const { chromium } = require('playwright');
const fs=require('fs');
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const errs=[];
  // эталон: оригинал на three 0.160
  const r = await (await b.newContext({ viewport:{width:915,height:412} })).newPage();
  r.on('pageerror',e=>errs.push('ref '+e.message));
  await r.route('**/three@0.160.0/**', rt=>rt.fulfill({contentType:'text/javascript',body:fs.readFileSync('/home/claude/phonevr/ref/three160.module.js')}));
  await r.goto('file:///home/claude/phonevr/ref/wormhole.html');
  await r.waitForTimeout(4000);
  await r.evaluate(()=>{document.body.classList.add('off');sim.set(14);});
  await r.waitForTimeout(1500);
  await r.screenshot({path:'/home/claude/phonevr/ref/ref-A.png'});
  await r.evaluate(()=>{sim.set(-14);}); await r.waitForTimeout(1500);
  await r.screenshot({path:'/home/claude/phonevr/ref/ref-B.png'});
  // порт
  const p = await (await b.newContext({ viewport:{width:915,height:412}, deviceScaleFactor:1, permissions:['camera'] })).newPage();
  p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error'||m.type()==='warning')errs.push(m.text().slice(0,300))});
  await p.goto('http://localhost:8765/index.html?mock');
  await p.click('#go');
  await p.waitForFunction(() => document.getElementById('start').style.display==='none',null,{timeout:60000});
  await p.waitForTimeout(800);
  await p.evaluate(() => { __vr.setMode('worm'); __vr.state.menuOpen=false; __mock.auto=false; __mock.cx=2; });
  await p.waitForTimeout(6000);
  const shot = n => p.screenshot({ path: '/home/claude/phonevr/screens/'+n });
  await p.evaluate(()=>{__vr.state.stereo=false; dispatchEvent(new Event('resize'));}); await p.waitForTimeout(1500);
  await shot('30-worm-A.png');
  console.log('A', await p.evaluate(()=>({l:__wh.l, mode:__vr.state.mode})));
  await p.evaluate(()=>{__wh.l=-14;}); await p.waitForTimeout(2500);
  await shot('31-worm-B.png');
  console.log('errs', JSON.stringify(errs));
  await b.close();
})();
