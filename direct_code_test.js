// Direct Blink auth API test: /auth/phone/captcha -> solve GeeTest in-page -> /auth/phone/code
// usage: node direct_code_test.js <phone> [channel] [outprefix]
const { chromium } = require('playwright');
const fs = require('fs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GT = fs.readFileSync(__dirname + '/geetest_js.js', 'utf8');
const PHONE = process.argv[2] || '+16722039431';
const CHANNEL = process.argv[3] || 'sms';
const OUT = process.argv[4] || '/tmp/r26c/dc';

(async () => {
  // 1. get captcha challenge
  const cap = await (await fetch('https://api.blink.sv/auth/phone/captcha', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }, body: '{}' })).json();
  console.log('CAPTCHA', JSON.stringify(cap));
  const { id, challengeCode } = cap.result || {};
  if (!id) throw new Error('no captcha');

  const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1300,900'] });
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'America/Chicago' });
  const page = await ctx.newPage();
  const gapi = [];
  page.on('response', async r => { const u = r.url(); if (/geevisit\.com|geetest\.com/.test(u) && /validate|ajax|get\.php|gettype/.test(u)) { let b = ''; try { b = await r.text(); } catch (e) { } gapi.push({ u: u.slice(0, 150), s: r.status(), b: b.slice(0, 400) }); } });
  page.on('requestfailed', r => { if (/geetest|geevisit/.test(r.url())) console.log('REQFAIL', r.url().slice(0, 100), r.failure() && r.failure().errorText); });
  const gtjs = fs.readFileSync(__dirname + '/gt.js', 'utf8');
  await page.route('https://consent.blink.sv/__r26.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body><div id="captcha"></div><script>' + gtjs + '</script></body></html>' }));
  await page.goto('https://consent.blink.sv/__r26.html', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(() => typeof window.initGeetest === 'function', { timeout: 10000 });
  await page.evaluate(([id, ch]) => {
    window.__cap = null; window.__gtRes = null;
    window.initGeetest({ gt: id, challenge: ch, offline: false, new_captcha: true, product: 'bind', lang: 'en' }, (captchaObj) => {
      window.__cap = captchaObj;
      captchaObj.appendTo('#captcha');
      captchaObj.onReady(() => { captchaObj.verify(); });
      captchaObj.onSuccess(() => { try { window.__gtRes = captchaObj.getValidate(); } catch (e) { window.__gtRes = { err: String(e) }; } });
      captchaObj.onError((e) => { window.__gtErr = String(e); });
    });
  }, [id, challengeCode]);
  await sleep(1500);
  await page.evaluate(GT).catch(() => { });

  let g = null;
  for (let i = 0; i < 90; i++) {
    await sleep(500);
    await page.evaluate(GT).catch(() => { });
    g = await page.evaluate(() => window.__gtShift && window.__gtShift()).catch(() => null);
    if (g && g.ok && g.piece && g.knob && g.conf > 0.5) break;
    if (i === 30) await page.evaluate(GT).catch(() => { });
    if (i % 20 === 0) console.log('WAIT_GEO', i, JSON.stringify(g && {ok:g.ok, err:g.err}), 'gapi', gapi.length, JSON.stringify(gapi.slice(-1)).slice(0, 200));
  }
  console.log('SHIFT', JSON.stringify(g));
  if (!g || !g.ok) { await page.screenshot({ path: OUT + '_nogeo.png' }); throw new Error('no geo'); }
  await sleep(700);
  const g2 = await page.evaluate(() => window.__gtShift()).catch(() => null);
  if (g2 && g2.ok && g2.shift !== g.shift) { console.log('UNSTABLE', g.shift, '->', g2.shift); g = g2; }
  const dx = g.shift, kx = g.knob.cx, ky = g.knob.cy;
  await page.evaluate(async ([kx, ky, dx]) => {
    const btn = document.querySelector('.geetest_slider_button');
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const pid = 7 + Math.floor(Math.random() * 100);
    const ev = (type, x, y, extra) => btn.dispatchEvent(new PointerEvent(type, Object.assign({ bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: pid, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1 }, extra || {})));
    ev('pointerdown', kx, ky, { button: 0, buttons: 1 });
    await sleep(60 + Math.random() * 60);
    const steps = 36;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const x = kx + dx * e + (t > 0.9 ? (Math.random() - 0.5) * 0.8 : 0);
      const y = ky + (Math.random() - 0.5) * 1.2;
      ev('pointermove', x, y);
      await sleep(12 + Math.random() * 20 + (t > 0.85 ? 25 : 0));
    }
    ev('pointermove', kx + dx, ky);
    await sleep(120 + Math.random() * 120);
  }, [kx, ky, dx]);
  await page.evaluate(() => {
    const btn = document.querySelector('.geetest_slider_button');
    const r = btn.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
    for (let pid = 0; pid <= 110; pid++) btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: pid, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0 }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
  });
  let res = null;
  for (let i = 0; i < 20; i++) {
    await sleep(600);
    res = await page.evaluate(() => window.__gtRes).catch(() => null);
    if (res) break;
  }
  console.log('GETVALIDATE', JSON.stringify(res));
  console.log('GAPI_LAST', JSON.stringify(gapi.slice(-2)).slice(0, 700));
  await page.screenshot({ path: OUT + '_solved.png' }).catch(() => { });
  await browser.close();
  if (!res || !res.geetest_validate) throw new Error('no validate');

  // 2. post /auth/phone/code directly
  const body = { phone: PHONE, challengeCode: res.geetest_challenge, validationCode: res.geetest_validate, secCode: res.geetest_seccode, channel: CHANNEL };
  const hdrs = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' };
  if (process.env.SPOOF_IP) { hdrs['x-real-ip'] = process.env.SPOOF_IP; hdrs['x-forwarded-for'] = process.env.SPOOF_IP; }
  const r = await fetch('https://api.blink.sv/auth/phone/code', { method: 'POST', headers: hdrs, body: JSON.stringify(body) });
  const t = await r.text();
  console.log('CODE_RESP', r.status, t.slice(0, 600), 'SPOOF=' + (process.env.SPOOF_IP || ''));
  fs.writeFileSync(OUT + '_result.json', JSON.stringify({ captcha: cap, shift: g, validate: res, body, code_status: r.status, code_body: t, spoof: process.env.SPOOF_IP || null, gapi }, null, 1));
})().catch(e => { console.error('ERR', e.stack || e); process.exit(1); });
