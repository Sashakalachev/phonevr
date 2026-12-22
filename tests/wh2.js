const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-gl=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport:{width:915,height:412}, permissions:['camera'] })).newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  await p.goto('http://localhost:8765/index.html?mock');
  await p.click('#go');
  await p.waitForFunction(() => document.getElementById('start').style.display==='none',null,{timeout:60000});
  await p.evaluate(() => { __vr.setMode('worm'); __vr.state.menuOpen=false; __mock.auto=false; __mock.cx=2; });
  await p.waitForTimeout(4000);
  const l0 = await p.evaluate(()=>__wh.l);
  // имитация ходьбы: акселерометр с колебанием ~2 м/с² на частоте шага
  await p.evaluate(async () => {
    for (let i=0;i<120;i++){ const z=9.8+2.4*Math.sin(i*0.9); dispatchEvent(Object.assign(new Event('devicemotion'),{accelerationIncludingGravity:{x:.3,y:.2,z}})); await new Promise(r=>setTimeout(r,40)); }
  });
  await p.waitForTimeout(1500);
  const r1 = await p.evaluate(()=>({l:__wh.l, steps:__wh.steps, pending:__wh.pending}));
  // покой: без колебаний шагов быть не должно
  await p.evaluate(async () => { for (let i=0;i<60;i++){ dispatchEvent(Object.assign(new Event('devicemotion'),{accelerationIncludingGravity:{x:.3,y:.2,z:9.8+.05*Math.sin(i)}})); await new Promise(r=>setTimeout(r,30)); } });
  const r2 = await p.evaluate(()=>({steps:__wh.steps}));
  // поза: имитация AR — меняем headPos вперёд на 1 м
  await p.evaluate(()=>{ __wh.dbgPose=true; __wh.lastPos.copy(__vr.headPos); });
  const lp = await p.evaluate(()=>__wh.l);
  await p.evaluate(async()=>{ for(let i=1;i<=10;i++){ __vr.headPos.z -= .1; await new Promise(r=>setTimeout(r,120)); } });
  await p.waitForTimeout(500);
  const lq = await p.evaluate(()=>({l:__wh.l, pose:__wh.poseMode()}));
  await p.evaluate(()=>{ __wh.dbgPose=false; __vr.state.stereo=true; dispatchEvent(new Event('resize')); __vr.state.menuOpen=true; });
  await p.waitForTimeout(2500);
  await p.screenshot({path:'/home/claude/phonevr/screens/32-worm-stereo-walk.png'});
  console.log(JSON.stringify({l0,r1,r2,lp,lq,errs}));
  await b.close();
})();
