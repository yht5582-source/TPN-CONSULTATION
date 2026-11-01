// Run: PW=<path to playwright-core> PW_EXE=<chromium headless shell> node tests.cjs
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright-core');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m}: got ${a}, expected ${b}`);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PW_EXE || undefined });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('file://' + path.join(__dirname, 'index.html'));

  // Every case's stated numbers must match the real engine after loading it.
  const results = await page.evaluate(() => CASES.map(c => {
    loadCase(c);
    const n = needs(), k = current(n);
    return { id: c.id, exp: c.exp, none: c.none, must: c.must || [], warn: c.warn || [], text: JSON.stringify(c.steps),
      tK: n.targetK, tP: n.targetP, tV: n.targetV, kcal: k.kcal, prot: k.protein, vol: k.vol, gir: gir(k, n),
      cons: k.constraints, warns: buildWarnings(n, k), draft: document.getElementById('draft').value };
  }));
  ok(results.length === 6, '6 cases');
  for (const r of results) {
    near(r.tK, r.exp.tK, 0.6, r.id + ' targetK');
    near(r.tP, r.exp.tP, 0.06, r.id + ' targetP');
    near(r.tV, r.exp.tV, 0.6, r.id + ' targetV');
    near(r.kcal, r.exp.kcal, 0.6, r.id + ' kcal');
    near(r.prot, r.exp.prot, 0.06, r.id + ' protein');
    near(r.vol, r.exp.vol, 0.6, r.id + ' volume');
    ok(r.gir.toFixed(2) === r.exp.gir.toFixed(2), `${r.id} GIR shown as ${r.gir.toFixed(2)}, case says ${r.exp.gir}`);
    if (r.none) ok(r.cons.length === 0, `${r.id} no constraints, got ${r.cons}`);
    for (const m of r.must) ok(r.cons.some(x => x.includes(m)), `${r.id} constraint ${m}`);
    for (const m of r.warn) ok(r.warns.some(x => x.includes(m)), `${r.id} warning ${m}`);
    ok(r.draft.includes('全靜脈營養會診回覆'), r.id + ' draft generated');
    // The prose must quote the same target numbers as the table.
    ok(r.text.includes(Math.round(r.exp.tK).toLocaleString('en-US')), r.id + ' prose quotes targetK');
  }

  // Worked numbers quoted in case and quiz prose, recomputed through the engine.
  const trial = await page.evaluate(() => {
    loadCase(CASES[1]);
    const n = needs(), p = products.find(x => x.id === 'smofp');
    const v = volumeFor(p, n, 'energy');
    loadCase(CASES[3]);
    const n4 = needs(), p4 = products.find(x => x.id === 'smofc');
    return { v, perKg: v / n.estimated, v4: volumeFor(p4, n4, 'energy') };
  });
  near(trial.v, 1883, 0, 'case 2 energy volume');
  near(trial.perKg, 36.2, 0.05, 'case 2 mL/kg');
  near(trial.v4, 351, 0, 'case 4 energy volume');

  const quiz = await page.evaluate(() => QUIZ);
  ok(quiz.length === 20, '20 questions');
  ok(quiz.filter(q => q[0] === 0).length === 10, '10 basic');
  ok(quiz.filter(q => q[0] === 1).length === 10, '10 advanced');
  const counts = [0, 0, 0, 0];
  quiz.forEach(q => counts[q[3]]++);
  ok(counts.every(c => c === 5), 'answers balanced A-D: ' + counts);
  quiz.forEach((q, i) => ok(q[2].length === 4 && q[4] && q[5], `Q${i + 1} complete`));
  const srcKeys = await page.evaluate(() => Object.keys(SRC));
  quiz.forEach((q, i) => ok(srcKeys.includes(q[5]), `Q${i + 1} source key`));

  // Calculation answers tied to the engine.
  const calc = await page.evaluate(() => {
    const set = (o) => { loadCase({ ...CASES[0], input: { ...CASES[0].input, ...o } }); return needs(); };
    const q10 = set({ sex: 'f', weight: 110, height: 170 });
    const q11 = set({ oralK: 300, otherK: 85 });
    return { q11: q11.targetK, adj: q10.adjusted, ibw: q10.ibw };
  });
  near(calc.q11, 1240, 0.01, 'Q11 target');
  near(calc.adj, calc.ibw + 0.4 * (110 - calc.ibw), 0.01, 'Q10 formula');

  // OliClinomel label TG limit (3 mmol/L) applies only to that product.
  const tg = await page.evaluate(() => {
    const warned = (product, trig) => {
      loadCase({ ...CASES[0], input: { ...CASES[0].input, trig }, rx: { ...CASES[0].rx, product } });
      const n = needs();
      return buildWarnings(n, current(n)).some(x => x.includes('3 mmol/L'));
    };
    return { oli300: warned('olic', 300), oli265: warned('olic', 265), oli266: warned('olic', 266), smof300: warned('smofc', 300), oli480: warned('olic', 480) };
  });
  ok(tg.oli300, 'Oli TG 300 warns');
  ok(tg.oli266, 'Oli TG 266 warns');
  ok(!tg.oli265, 'Oli TG 265 does not warn');
  ok(!tg.smof300, 'SMOF TG 300 has no Oli warning');
  ok(tg.oli480, 'Oli TG 480 warns');

  // Unit switch: same patient must give the same warnings in either unit.
  const units = await page.evaluate(() => {
    const out = {};
    const warns = () => { const n = needs(); return buildWarnings(n, current(n)); };
    CASES.forEach(c => {
      setLabUnit('mg'); loadCase(c); const a = warns();
      setLabUnit('si'); const b = warns();
      loadCase(c); const d = warns();
      out[c.id] = a.length === b.length && a.length === d.length && a.every(x => b.includes(x)) && a.every(x => d.includes(x));
    });
    setLabUnit('mg'); loadCase(CASES[5]);
    out.mgFields = ['mg','phos','sugar','trig'].map(id => document.getElementById(id).value);
    setLabUnit('si');
    out.siFields = ['phos','sugar','trig'].map(id => document.getElementById(id).value);
    out.siLabel = document.querySelector('[data-unit=trig]').textContent;
    document.getElementById('caseList').querySelector('button:nth-child(6)').click();
    const siCase = document.getElementById('caseBody').innerText;
    const siQuiz = document.getElementById('quizBody').innerText;
    const siMap = document.getElementById('mm').innerText;
    out.siText = { caseMg: /mg\/dL/.test(siCase), quizMg: /mg\/dL/.test(siQuiz), mapMg: /mg\/dL/.test(siMap), tg: siCase.includes('5.4 mmol/L'), token: /\{\{/.test(siCase + siQuiz + siMap) };
    setLabUnit('mg');
    out.back = ['phos','sugar','trig'].map(id => document.getElementById(id).value);
    const mgText = document.getElementById('caseBody').innerText + document.getElementById('quizBody').innerText + document.getElementById('mm').innerText;
    out.mgHasLabSi = /(血糖|TG|血磷|P|Mg)[^，。、]{0,6}[\d.]+ mmol\/L/.test(mgText);
    out.mgToken = /\{\{/.test(mgText);
    out.tg266si = (() => { setLabUnit('si'); loadCase({ ...CASES[0], input: { ...CASES[0].input, trig: 266 }, rx: { ...CASES[0].rx, product: 'olic' } }); return warns().some(x => x.includes('3 mmol/L')); })();
    out.wrongUnitSi = (() => { document.getElementById('sugar').value = 180; const w = warns().some(x => x.includes('可能填成 mg/dL')); document.getElementById('sugar').value = ''; return w; })();
    setLabUnit('mg');
    out.wrongUnitMg = (() => { document.getElementById('sugar').value = 10; const w = warns().some(x => x.includes('可能填成 mmol/L')); document.getElementById('sugar').value = ''; return w; })();
    try { localStorage.removeItem('tpn-lab-unit'); } catch {}
    return out;
  });
  for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']) ok(units[id], `${id} same warnings in both units`);
  ok(units.mgFields.join() === ',6.2,210,480', 'case 6 mg/dL fields: ' + units.mgFields);
  ok(units.siFields.join() === '2,11.7,5.4', 'case 6 SI fields: ' + units.siFields);
  ok(units.siLabel === 'mmol/L', 'field label switches');
  ok(units.back.join() === '6.2,210,480', 'switching back restores values: ' + units.back);
  ok(!units.siText.caseMg && !units.siText.quizMg && !units.siText.mapMg, 'no mg/dL in SI teaching text: ' + JSON.stringify(units.siText));
  ok(units.siText.tg && !units.siText.token, 'SI values rendered');
  ok(!units.mgHasLabSi && !units.mgToken, 'no lab mmol/L in mg/dL teaching text');
  ok(units.tg266si, 'Oli TG warning in SI mode');
  ok(units.wrongUnitSi, 'flags mg/dL value typed in SI mode');
  ok(units.wrongUnitMg, 'flags mmol/L value typed in mg/dL mode');

  // UI: tabs, quiz feedback, map layout, load-to-tool.
  await page.reload();
  await page.click('[data-tab=quiz]');
  ok(await page.locator('#tab-tool').isHidden(), 'tool hidden on quiz tab');
  await page.locator('[data-q="0"][data-o="1"]').click();
  ok((await page.locator('.q').first().innerText()).includes('答對'), 'quiz shows feedback');
  await page.click('[data-lv=adv]');
  ok(await page.locator('.q').count() === 10, 'advanced filter');
  await page.click('[data-tab=map]');
  ok(await page.locator('.mm-leaf').count() >= 40, 'map leaves');
  ok(await page.locator('#mm svg path').count() >= 40, 'map links drawn');
  const overlap = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.mm-leaf,.mm-br,.mm-root')].map(e => e.getBoundingClientRect());
    let n = 0;
    for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++)
      if (b[i].left < b[j].right - 1 && b[j].left < b[i].right - 1 && b[i].top < b[j].bottom - 1 && b[j].top < b[i].bottom - 1) n++;
    return n;
  });
  ok(overlap === 0, 'map nodes do not overlap: ' + overlap);
  await page.click('#mapToggle');
  ok(await page.locator('.mm-leaf:visible').count() === 0, 'collapse all');
  await page.click('#mapToggle');
  await page.click('[data-tab=cases]');
  await page.click('#caseList button:nth-child(4)');
  await page.click('#loadCase');
  ok(await page.locator('#tab-tool').isVisible(), 'load case opens tool');
  ok(await page.inputValue('#weight') === '38', 'case 4 weight loaded');
  ok(await page.locator('#result').innerText().then(t => t.includes('380')), 'case 4 result shown');

  for (const w of [390, 768, 1400]) {
    await page.setViewportSize({ width: w, height: 800 });
    for (const t of ['tool', 'cases', 'quiz', 'map']) {
      await page.click(`[data-tab=${t}]`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(over <= 0, `no page overflow ${t} @${w}: ${over}`);
    }
    const sw = await page.locator('[data-u=si]').boundingBox();
    ok(sw.x >= 0 && sw.x + sw.width <= w, `unit switch visible @${w}`);
    const lh = await page.evaluate(() => { document.querySelector('[data-tab=tool]').click(); const s = document.querySelector('[data-unit=trig]').parentElement; return s.getClientRects().length; });
    ok(lh === 1, `lab label stays on one line @${w}: ${lh}`);
  }
  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
