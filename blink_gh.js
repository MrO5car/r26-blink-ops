// R26 Blink registration via GitHub Actions (clean egress): OAuth -> consent /register -> GeeTest -> SMS OTP -> OAuth complete -> GraphQL quizClaim
// env: PHONE COUNTRY CHANNEL SMS_URL OTP_MAX HEADLESS OUT
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const GT = fs.readFileSync(path.join(__dirname, 'geetest_js.js'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PHONE = process.env.PHONE || '+16722039431';
const COUNTRY = process.env.COUNTRY || 'US';
const CHANNEL = process.env.CHANNEL || 'SMS';
const SMS_URL = process.env.SMS_URL || ('https://www.receivesmsonline.net/receive-sms-online-' + PHONE.replace(/\D/g, '') + '.html');
const OTP_MAX = parseInt(process.env.OTP_MAX || '300', 10);
const OUT = process.env.OUT || 'result';

const R = { phone: PHONE, country: COUNTRY, channel: CHANNEL, sms_url: SMS_URL, ts: new Date().toISOString(), steps: [], net: [], sms_candidates: [] };
const log = (...a) => { const s = a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); console.log(s); R.steps.push(s.slice(0, 4000)); };

function stripHtml(s) {
  return s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
async function smsRows() {
  const r = await fetch(SMS_URL + (SMS_URL.includes('?') ? '&' : '?') + 't=' + Date.now(), { headers: { 'user-agent': UA, 'accept': 'text/html', 'cache-control': 'no-cache', 'pragma': 'no-cache' } });
  const html = await r.text();
  const rows = [];
  for (const m of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => stripHtml(c[1]));
    if (cells.length >= 3) rows.push({ from: cells[0], time: cells[cells.length - 2], msg: cells[cells.length - 1], key: cells.join(' | ') });
  }
  return { status: r.status, rows };
}
function extractCode(msg) {
  const m = msg.match(/(?:^|\D)(\d{4,8})(?:\D|$)/);
  return m ? m[1] : null;
}

async function gql(token, query, variables) {
  const r = await fetch('https://api.blink.sv/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': UA, ...(token ? { 'Authorization': 'Bearer ' + token } : {}) },
    body: JSON.stringify({ query, variables: variables || {} })
  });
  let body = ''; try { body = await r.text(); } catch (e) { body = 'ERR ' + e.message; }
  return { status: r.status, body };
}

(async () => {
  const headless = process.env.HEADLESS === '1';
  const browser = await chromium.launch({ headless, executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--window-size=1300,900'] });
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'America/Chicago' });
  const page = await ctx.newPage();
  page.on('requestfailed', r => { const u = r.url(); if (/blink\.sv|geetest|geevisit|receivesmsonline/.test(u)) log('REQFAIL', r.method(), u.slice(0, 110), (r.failure() && r.failure().errorText) || ''); });
  page.on('response', async r => {
    const u = r.url();
    if (/oauth\.blink\.sv\/oauth2\/token|dashboard\.blink\.sv\/(api|account|settings|keys|dashboard|$)|consent\.blink\.sv/.test(u) || /oauth\.blink\.sv\/oauth2\/auth/.test(u) || (/geevisit\.com|geetest\.com/.test(u) && /validate|ajax|result|get\.php/.test(u))) {
      let b = ''; try { b = await r.text(); } catch (e) { }
      const req = r.request();
      if (R.net.length < 80) R.net.push({ url: u.slice(0, 160), method: req.method(), status: r.status(), ct: (r.headers()['content-type'] || '').slice(0, 40), req: (req.postData() || '').slice(0, 500), body: b.slice(0, 1800) });
    }
  });

  // 1. dashboard -> oauth -> consent /register
  await page.goto('https://dashboard.blink.sv/api/auth/signin', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.click('button[type=submit]').catch(() => { });
  await page.waitForURL(/consent\.blink\.sv/, { timeout: 30000 }).catch(() => { });
  await page.waitForLoadState('networkidle').catch(() => { });
  log('STEP1_URL', page.url().slice(0, 140));
  await page.goto(page.url().replace('/login', '/register'));
  await page.waitForSelector('input#phone', { timeout: 20000 });
  await sleep(700);

  // 2. phone + channel
  await page.selectOption('select[name=phoneCountry]', COUNTRY).catch(e => log('selectCountryErr', e.message));
  await page.click('input#phone');
  let digits = PHONE.replace(/\D/g, '');
  if (COUNTRY === 'US' && digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  await page.keyboard.type(digits, { delay: 55 });
  log('PHONE_VAL', await page.inputValue('input#phone'));
  await page.click('button#accept');
  await page.waitForSelector('select#channel', { timeout: 10000 });
  await sleep(400);
  await page.selectOption('select#channel', CHANNEL);
  await sleep(200);
  await page.click('button#accept');

  // 3. GeeTest: template-match shift + retries
  async function waitShift() {
    let g = null;
    for (let i = 0; i < 40; i++) { await sleep(500); await page.evaluate(GT).catch(() => { }); g = await page.evaluate(() => window.__gtShift && window.__gtShift()).catch(() => null); if (g && g.ok && g.piece && g.knob && g.conf > 0.5) break; }
    return g;
  }
  async function gtResult(ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await sleep(600);
      const last = R.net.filter(n => /geevisit|geetest/.test(n.url)).slice(-3);
      if (last.some(n => /"success"\s*:\s*(1|true)/.test(n.body))) return { ok: true, via: 'ajax', body: last[last.length - 1].body.slice(0, 200) };
      const box = await page.evaluate(() => { const b = document.querySelector('.geetest_panel_box'); return b ? { has: true, txt: (b.innerText || '').replace(/\s+/g, ' ').slice(0, 140) } : { has: false, txt: '' }; }).catch(() => ({ has: false }));
      if (!box.has) return { ok: true, via: 'closed' };
      if (/beat|success|congrat|通过|成功/i.test(box.txt)) return { ok: true, via: 'panel', body: box.txt };
    }
    const box = await page.evaluate(() => { const b = document.querySelector('.geetest_panel_box'); return b ? (b.innerText || '').replace(/\s+/g, ' ').slice(0, 140) : ''; }).catch(() => '');
    return { ok: false, body: box };
  }
  let gtOk = false;
  for (let attempt = 1; attempt <= 3 && !gtOk; attempt++) {
    let g = await waitShift();
    if (!g || !g.ok) { log('NO_GEO', attempt, JSON.stringify(g)); break; }
    await sleep(700);
    const g2 = await page.evaluate(() => window.__gtShift && window.__gtShift()).catch(() => null);
    if (g2 && g2.ok && g2.shift !== g.shift) { log('GEO_UNSTABLE', g.shift, '->', g2.shift); g = g2; }
    log('GEO', attempt, JSON.stringify({ shift: g.shift, conf: g.conf, pieceN: g.pieceN, holeN: g.holeN, piece: g.piece, knob: g.knob, W: g.W, scaleX: g.scaleX }));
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
    const gr = await gtResult(9000);
    log('GT_RESULT', attempt, JSON.stringify(gr));
    if (gr.ok) { gtOk = true; break; }
    // retry: refresh widget
    const rf = await page.$('.geetest_refresh, .geetest_reset_tip_content, .geetest_ghost_refresh');
    if (rf) await rf.click().catch(() => { });
    await sleep(3000);
  }
  log('GEETEST_DONE', 'ok=' + gtOk);
  await page.screenshot({ path: OUT + '_aftercaptcha.png' }).catch(() => { });

  // 4. find OTP input (server action handled GeeTest and (hopefully) sent SMS)
  async function inspect() {
    return await page.evaluate(() => {
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const ins = Array.from(document.querySelectorAll('input')).filter(e => e.type !== 'hidden' && vis(e)).map(e => ({ name: e.name, id: e.id, type: e.type, autocomplete: e.autocomplete, inputmode: e.inputMode, maxLength: e.maxLength, value: e.value }));
      const btns = Array.from(document.querySelectorAll('button')).filter(vis).map(b => ({ id: b.id, type: b.type, text: (b.innerText || '').trim().slice(0, 30) }));
      return { url: location.href, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 1200), inputs: ins, buttons: btns };
    });
  }
  let st = await inspect();
  log('AFTER_GT_URL', st.url.slice(0, 140));
  log('AFTER_GT_TEXT', st.text.slice(0, 500));
  log('AFTER_GT_INPUTS', JSON.stringify(st.inputs));
  let otpInput = null;
  for (let i = 0; i < 45; i++) {
    st = await inspect();
    if (i % 10 === 0) log('WAIT_OTP_UI', i, st.url.slice(0, 100), JSON.stringify(st.text.slice(0, 200)));
    if (/UnauthorizedIP|Not authorized|Something went wrong|invalid code/i.test(st.text) && st.inputs.filter(x => /code|otp|pin/i.test((x.name || '') + (x.id || '') + (x.autocomplete || ''))).length === 0) break;
    otpInput = st.inputs.find(x => /code|otp|pin/i.test((x.name || '') + (x.id || '') + (x.autocomplete || '') + (x.inputmode || '')) || x.autocomplete === 'one-time-code') || null;
    if (otpInput && st.inputs.length > 0 && st.buttons.some(b => b.type === 'submit' || b.id === 'accept')) break;
    await sleep(1000);
  }
  log('OTP_PAGE', JSON.stringify({ url: st.url.slice(0, 140), otpInput, inputs: st.inputs, buttons: st.buttons, text: st.text.slice(0, 350) }));

  // 5. SMS polling + OTP entry
  let oauthDone = false;
  if (otpInput) {
    const base = await smsRows().catch(e => ({ status: 0, rows: [], err: e.message }));
    const baseKeys = new Set(base.rows.map(r => r.key));
    log('SMS_BASELINE', 'status=' + base.status, 'rows=' + base.rows.length);
    const cands = [];
    const seenCand = new Set();
    const t0 = Date.now();
    let entered = new Set();
    while (Date.now() - t0 < OTP_MAX * 1000) {
      let sr;
      try { sr = await smsRows(); } catch (e) { log('SMS_FETCH_ERR', e.message); await sleep(2500); continue; }
      for (const row of sr.rows) {
        if (baseKeys.has(row.key)) continue;
        const code = extractCode(row.msg);
        if (!code) continue;
        let sc = 1;
        if (/blink/i.test(row.msg)) sc = 4; else if (/galoy|verif|code|otp|pin|token/i.test(row.msg)) sc = 2;
        if (!seenCand.has(row.key)) {
          seenCand.add(row.key); cands.push({ code, score: sc, msg: row.msg.slice(0, 200), from: row.from, time: row.time });
          log('SMS_NEW', 'score=' + sc, 'code=' + code, JSON.stringify(row.msg.slice(0, 160)));
        }
      }
      // choose best not-entered candidate
      const pick = cands.filter(c => !entered.has(c.code)).sort((a, b) => b.score - a.score)[0];
      const waited = (Date.now() - t0) / 1000;
      if (pick && (pick.score >= 2 || waited > 60 || /blink/i.test(pick.msg))) {
        entered.add(pick.code);
        log('ENTER_OTP', pick.code, 'score=' + pick.score);
        // re-find input + fill
        let s2 = await inspect();
        const inp = s2.inputs.find(x => /code|otp|pin/i.test((x.name || '') + (x.id || '') + (x.autocomplete || '') + (x.inputmode || '')) || x.autocomplete === 'one-time-code') || otpInput;
        const sel = inp.id ? ('#' + inp.id) : (inp.name ? ('input[name="' + inp.name + '"]') : null);
        if (!sel) { log('NO_SEL'); break; }
        await page.fill(sel, pick.code).catch(async e => { log('FILL_ERR', e.message); await page.click(sel); await page.keyboard.type(pick.code, { delay: 60 }); });
        const btn = s2.buttons.find(b => b.id === 'accept') || s2.buttons.find(b => b.type === 'submit') || s2.buttons.find(b => /next|verify|continue|submit|confirm/i.test(b.text));
        if (btn) {
          if (btn.id) await page.click('#' + btn.id).catch(async e => log('CLICK_ERR', e.message));
          else await page.click('button:has-text("' + btn.text.replace(/"/g, '') + '")').catch(async e => { log('CLICK2_ERR', e.message); await page.keyboard.press('Enter'); });
        } else { await page.keyboard.press('Enter'); }
        // watch result
        for (let k = 0; k < 25; k++) {
          await sleep(1000);
          const s3 = await inspect().catch(() => null);
          if (!s3) break;
          if (/dashboard\.blink\.sv/.test(s3.url) && !/\/api\/auth\/signin/.test(s3.url)) { oauthDone = true; break; }
          if (/invalid|incorrect|wrong|expired|too many|try again/i.test(s3.text)) { log('OTP_REJECTED', pick.code, s3.text.slice(0, 200)); entered.add(pick.code + '@rej'); break; }
          if (!/code|verif|otp|pin|enter/i.test(s3.text) && !s3.inputs.some(x => /code|otp|pin/i.test((x.name || '') + (x.id || '')))) { log('OTP_STATE_CHANGE', s3.url.slice(0, 110), s3.text.slice(0, 220)); }
        }
        if (oauthDone) break;
        // refresh inspect state for next round
        st = await inspect().catch(() => st);
        if (st && st.inputs && st.inputs.length === 0) break;
        await sleep(2000);
      } else {
        await sleep(2500);
      }
      if ((Date.now() - t0) % 30000 < 2600) log('WAIT_SMS', 'elapsed=' + Math.round(waited) + 's cands=' + cands.length);
    }
    R.sms_candidates = cands;
  } else {
    log('NO_OTP_INPUT_STATE');
  }

  // 6. wait for dashboard
  if (!oauthDone) {
    for (let k = 0; k < 60; k++) { await sleep(1000); const s3 = await inspect().catch(() => null); if (s3 && /dashboard\.blink\.sv/.test(s3.url) && !/\/api\/auth\/signin/.test(s3.url)) { oauthDone = true; break; } if (s3 && /dashboard\.blink\.sv/.test(s3.url) === false && k % 10 === 0) log('WAIT_DASH', s3.url.slice(0, 120), s3.text.slice(0, 160)); }
  }
  await page.waitForLoadState('networkidle').catch(() => { });
  await sleep(2500);
  log('FINAL_URL', page.url().slice(0, 160));
  const fin = await inspect().catch(() => null);
  log('FINAL_TEXT', (fin && fin.text || '').slice(0, 800));
  const links = await page.evaluate(() => Array.from(document.querySelectorAll('a')).map(a => ({ t: (a.innerText || '').trim().slice(0, 30), h: a.getAttribute('href') })).filter(x => x.h).slice(0, 40)).catch(() => []);
  log('LINKS', JSON.stringify(links));
  await page.screenshot({ path: OUT + '_final.png', fullPage: true }).catch(() => { });
  const cookies = await ctx.cookies();
  await ctx.storageState({ path: 'state.json' }).catch(() => { });
  const ls = await page.evaluate(() => { const o = {}; for (const k of Object.keys(localStorage)) o['ls:' + k] = localStorage.getItem(k).slice(0, 300); for (const k of Object.keys(sessionStorage)) o['ss:' + k] = sessionStorage.getItem(k).slice(0, 300); return o; }).catch(() => ({}));
  log('STORAGE', JSON.stringify(ls).slice(0, 1500));

  // 7. extract access token from captured net bodies
  let token = null;
  for (const n of R.net) {
    const m = (n.body || '').match(/"access_token"\s*:\s*"([^"]+)"/);
    if (m) { token = m[1]; break; }
  }
  if (!token) {
    for (const c of cookies) {
      if (/access|token|session/i.test(c.name) && c.value.length > 40) log('COOKIE_CAND', c.name, c.domain, c.value.slice(0, 40) + '…len' + c.value.length);
    }
  }
  R.token_found = !!token; R.token = token;
  R.cookies = cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path, httpOnly: c.httpOnly, secure: c.secure, expires: c.expires, len: c.value.length, value: (c.name.length < 40 ? c.value.slice(0, 2000) : '') }));

  if (token) {
    const meQ = `{ me { id phoneNumber language createdAt defaultAccount { id defaultWallet { id walletCurrency } wallets { id balance walletCurrency } quiz { id amount completed notBefore } } apiKeys { id name readOnly revoked scopes } } }`;
    const me = await gql(token, meQ);
    log('GQL_ME', me.status, me.body.slice(0, 1500));
    R.me = me.body;
    try {
      const md = JSON.parse(me.body);
      const quiz = (((md.data || {}).me || {}).defaultAccount || {}).quiz || [];
      R.quiz = quiz;
      for (const q of quiz) {
        if (q.completed) continue;
        const claims = [
          `mutation($id: ID!){ quizClaim(input:{id:$id}) { errors { message code } quizzes { id amount completed } } }`,
          `mutation($id: ID!){ quizClaim(input:{id:$id, skipRewards:false}) { errors { __typename } quizzes { id amount completed } } }`
        ];
        for (const cq of claims) {
          const c = await gql(token, cq, { id: q.id });
          log('GQL_QUIZCLAIM', q.id, c.status, c.body.slice(0, 900));
          R.quizclaim = (R.quizclaim || []) + [{ id: q.id, status: c.status, body: c.body.slice(0, 1500) }];
          if (c.status === 200 && !/"errors"\s*:\s*\[\s*\{/.test(c.body)) break;
        }
      }
      const me2 = await gql(token, meQ);
      log('GQL_ME2', me2.status, me2.body.slice(0, 1500));
      R.me2 = me2.body;
    } catch (e) { log('GQL_ERR', e.message); }
    // api key create
    const ak = await gql(token, `mutation { apiKeyCreate(input:{name:"r26-gh"}) { apiKey { id name readOnly scopes } apiKeySecret errors { message } } }`);
    log('GQL_APIKEY', ak.status, ak.body.slice(0, 1200));
    R.apikey = ak.body.slice(0, 2000);
  } else {
    log('NO_ACCESS_TOKEN_CAPTURED');
  }

  R.oauthDone = oauthDone;
  fs.writeFileSync(OUT + '.json', JSON.stringify(R, null, 1));
  console.log('RESULT_JSON_START');
  console.log(JSON.stringify({ oauthDone, token_found: !!token, quiz: R.quiz || null, me: (R.me || '').slice(0, 1200), quizclaim: R.quizclaim || null, apikey: R.apikey || null }));
  console.log('RESULT_JSON_END');
  await browser.close();
})().catch(e => { console.error('ERR', e && e.stack || e); try { fs.writeFileSync(OUT + '.json', JSON.stringify(R, null, 1)); } catch (x) { } process.exit(1); });
