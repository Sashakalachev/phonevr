const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-gl=swiftshader','--enable-unsafe-swiftshader'] });
  const p = await (await b.newContext({ viewport:{width:915,height:412}, deviceScaleFactor:2, permissions:['camera'] })).newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
  await p.goto('http://localhost:8765/index.html?mock');
  await p.click('#go');
  await p.waitForFunction(() => document.getElementById('start').style.display==='none',null,{timeout:60000});
  await p.waitForTimeout(1000);
  const shot = n => p.screenshot({ path: '/home/claude/phonevr/screens/'+n });
  const g = () => p.evaluate(() => ({ st: __game.st, score: __game.score, lives: __game.lives, orbs: __game.orbs.map(o=>o.type) }));
  await p.evaluate(() => { __vr.setMode('catch'); __mock.auto=false; __mock.pinch=0; __mock.cx=.8; __mock.cy=.62; __mock.s=.12; });
  await p.waitForTimeout(700);
  await shot('10-game-menu.png');
  console.log('menu', JSON.stringify(await g()));
  // касание старт-шара рукой
  await p.evaluate(() => { const s=__vr.slots[0]; __game.orbs[0].pos.copy(s.tip); });
  await p.waitForTimeout(300);
  console.log('start', JSON.stringify(await g()));
  // синяя: касание
  await p.evaluate(() => { __game.orbs.slice().forEach(o=>{}); const s=__vr.slots[0]; __game.spawnOrb('blue', s.tip.clone()); });
  await p.waitForTimeout(300);
  console.log('blue', JSON.stringify(await g()));
  // золотая: схватить щипком и бросить в портал
  await p.evaluate(() => { __game.orbs.splice(0).forEach(o=>o.mesh.parent.remove(o.mesh)); const s=__vr.slots[0]; __game.spawnOrb('gold', s.tip.clone()); __mock.pinch=1; });
  await p.waitForTimeout(500);
  console.log('grab', JSON.stringify(await p.evaluate(()=>({held: !!__game.hs[0].holding}))));
  await p.evaluate(() => { __mock.cx=.7; __mock.cy=.5; });
  await p.waitForTimeout(250);
  await shot('11-game-holding.png');
  await p.evaluate(() => { __mock.pinch=0; });
  await p.waitForTimeout(2500);
  console.log('throw', JSON.stringify(await g()));
  // красная без щипка: урон
  await p.evaluate(() => { const s=__vr.slots[0]; __game.spawnOrb('red', s.tip.clone()); });
  await p.waitForTimeout(300);
  console.log('red', JSON.stringify(await g()));
  // игра идёт сама: пусть налетят шарики
  await p.evaluate(() => { __mock.cx=.1; __mock.cy=.9; });
  await p.waitForTimeout(5000);
  await shot('12-game-play.png');
  console.log('play', JSON.stringify(await g()), JSON.stringify(errs));
  await b.close();
})();
