const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport:{width:915,height:412}, permissions:['camera'] })).newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  await p.goto('http://localhost:8765/index.html?mock');
  await p.click('#go');
  await p.waitForFunction(() => document.getElementById('start').style.display==='none',null,{timeout:60000});
  await p.evaluate(() => { __vr.setMode('worm'); __vr.state.menuOpen=false; __mock.auto=false; __mock.cx=.5; __mock.cy=.6; __mock.s=.16; __mock.pinch=0; });
  await p.waitForTimeout(5000);
  const pr = async()=>p.evaluate(()=>({r:__vr.slots[0].ratio, pinch:__vr.slots[0].pinch}));
  const open=await pr();
  await p.evaluate(()=>{__mock.pinch=1}); await p.waitForTimeout(1500);
  const closed=await pr();
  await p.evaluate(()=>{__mock.pinch=0}); await p.waitForTimeout(1500);
  const open2=await pr();
  await p.evaluate(()=>{__mock.pinch=0.5}); await p.waitForTimeout(1500);
  const half=await pr();
  await p.evaluate(()=>{__mock.pinch=0}); await p.waitForTimeout(1200);
  await p.screenshot({path:'/home/claude/phonevr/screens/33-worm-hand.png'});
  // слабая ходьба: амплитуда ~0.8 м/с²
  const l0=await p.evaluate(()=>__wh.l);
  await p.evaluate(async () => { for (let i=0;i<150;i++){ const z=9.8+0.9*Math.sin(i*0.8); dispatchEvent(Object.assign(new Event('devicemotion'),{accelerationIncludingGravity:{x:.3,y:.2,z}})); await new Promise(r=>setTimeout(r,25)); } });
  await p.waitForTimeout(800);
  const w=await p.evaluate(()=>({l:__wh.l,steps:__wh.steps}));
  console.log(JSON.stringify({open,closed,open2,half,l0,w,errs}));
  await b.close();
})();
