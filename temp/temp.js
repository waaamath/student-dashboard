/* 臨時帳密（老師用）。名單與密碼只放記憶體，不寫進瀏覽器儲存空間。 */
(() => {
  'use strict';
  const CLIENT_ID = '863861496583-i8ttdlflo03fscvcbvdc3hibqds4v7rn.apps.googleusercontent.com';
  const API_URL = 'https://script.google.com/macros/s/AKfycbxvwBJFQMB-fsjs4Nbw1HhQVZVgcFqIWjOTiYAt04A-rviphe3xK7MmKCwluvJ8pAkv/exec';
  const REASONS = { no_gmail: '還沒有 Gmail', blocked: 'Google 登入受阻' };
  const HELP = { no_gmail: '學生補上 Gmail、用 Google 登入成功後，這組會自動停用。', blocked: '不會自動停用，要你按停用，或等到期。' };
  const ERRORS = {
    busy: '系統正在處理另一件事，請等一分鐘再按一次。', exists: '這位學生已經有一組，請在下面的清單按「換一組」。',
    not_eligible: '這位學生的名冊資料還沒準備好，請等下一次整點同步後再試。', not_active: '這組已經到期或停用，請重新產生。',
    forbidden: '這個頁面只給老師使用。', unavailable: '沒有完成，請重新整理清單後再試一次。',
  };
  const host = document.getElementById('temp-app');
  let token = null, data = null, slip = null, busy = false, note = '', error = '', query = '', reason = 'no_gmail', chosen = '';

  const el = (tag, props, ...children) => {
    const n = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'on') Object.entries(v).forEach(([name, fn]) => n.addEventListener(name, fn));
      else n.setAttribute(k, v === true ? '' : v);
    });
    children.flat(Infinity).filter(Boolean).forEach(x => n.append(x));
    return n;
  };
  const button = (text, click, props = {}) => el('button', { type: 'button', text, disabled: busy, on: { click }, ...props });
  const day = ms => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'numeric', day: 'numeric' }).format(ms);

  async function api(action, body = {}) {
    if (window.TEMP_PREVIEW) return window.TEMP_PREVIEW(action, body);   // tests/preview-temp.html 用
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const r = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, idToken: token, action }), signal: ctrl.signal });
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  function signedOut(text) {
    token = null; data = null; slip = null; busy = false; note = ''; error = text || ''; query = ''; chosen = '';
    render();
  }
  /** 一次只做一件事。回傳成功的結果；失敗顯示原因並回 null。 */
  async function call(action, body) {
    const mine = token;
    let res;
    try { res = await api(action, body); } catch (_) { res = { ok: false, code: 'network' }; }
    if (mine !== token) return null;
    if (res.ok) return res;
    if (res.code === 'invalid_token') { signedOut('登入已過期，請重新登入。'); return null; }
    if (res.code === 'forbidden') { signedOut(ERRORS.forbidden); return null; }
    error = ERRORS[res.code] || (res.code === 'network' ? '連線中斷，不確定有沒有完成。請先按「重新整理清單」確認。' : ERRORS.unavailable);
    return null;
  }
  async function run(work) {
    if (busy) return;
    busy = true; error = ''; note = ''; render();
    try { await work(); } finally { busy = false; render(); }
  }
  async function refresh() {
    const res = await call('temp.list');
    if (res) data = res;
  }
  async function create(sid, why, name) {
    const res = await call('temp.create', { sid, reason: why });
    if (res) slip = { name, account: res.account, password: res.password, exp: res.exp, reason: why };
    return !!res;
  }
  const makeNew = st => run(async () => {
    slip = null;
    if (await create(st.sid, reason, st.name)) { chosen = ''; query = ''; }
    const keep = error; await refresh(); error = keep || error;
  });
  const replace = a => {
    if (!confirm(`換一組給 ${a.name}？舊的帳號密碼會立刻不能用。`)) return;
    run(async () => {
      slip = null;
      const off = await call('temp.disable', { sid: a.sid });
      if (off && !off.done) error = '舊的已停用，但還沒清理完。請等五分鐘後再產生新的。';
      else if (off && !await create(a.sid, a.reason, a.name) && token) error = '舊的已停用，新的沒有成功，請再按一次產生。';
      const keep = error; await refresh(); error = keep || error;
    });
  };
  const disable = a => {
    if (!confirm(`停用 ${a.name} 的臨時帳密？停用後不能恢復，要重新產生。`)) return;
    run(async () => {
      const res = await call('temp.disable', { sid: a.sid });
      if (res) { note = res.done ? `已停用 ${a.name} 的臨時帳密。` : `已停用 ${a.name}，系統會在幾分鐘內清理完。`; slip = null; }
      const keep = error; await refresh(); error = keep || error;
    });
  };
  const extend = a => run(async () => {
    const res = await call('temp.extend', { sid: a.sid });
    if (res) note = `${a.name} 延長到 ${day(res.exp)}。`;
    const keep = error; await refresh(); error = keep || error;
  });

  function slipNode() {
    const url = new URL('../', location.href).href;
    const text = `學生儀表板臨時帳號\n${slip.name}\n網址：${url}\n帳號：${slip.account}\n密碼：${slip.password}\n可用到：${day(slip.exp)}\n登入頁請按「用臨時帳號登入」。`;
    return el('div', { class: 'slip' }, el('h2', { text: `${slip.name} 的臨時帳號` }),
      el('dl', null, el('dt', { text: '網址' }), el('dd', { text: url }),
        el('dt', { text: '帳號' }), el('dd', { class: 'code', text: slip.account }),
        el('dt', { text: '密碼' }), el('dd', { class: 'code', text: slip.password }),
        el('dt', { text: '可用到' }), el('dd', { text: day(slip.exp) })),
      el('p', { class: 'note', text: '打開網址後，按「用臨時帳號登入」。每次重新開啟網頁都要再輸入一次。' }),
      el('p', { class: 'note screen error', text: '密碼只顯示這一次，請先複製或列印。' }),
      el('div', { class: 'row' },
        button('複製', async e => {
          const b = e.currentTarget;
          try { await navigator.clipboard.writeText(text); b.textContent = '已複製'; } catch (_) { b.textContent = '無法複製，請手動抄寫'; }
        }, { class: 'primary' }),
        button('列印', () => window.print()), button('我記下來了，關閉', () => { slip = null; render(); })));
  }
  function createNode() {
    const used = new Set(data.accounts.map(a => a.sid));
    const list = el('select', { 'aria-label': '學生', on: { change: e => { chosen = e.target.value; go.disabled = busy || !chosen; } } });
    const fill = () => {
      const q = query.trim();
      const hits = data.students.filter(s => !q || s.name.includes(q));
      if (!hits.some(s => s.sid && s.sid === chosen && !used.has(s.sid))) chosen = '';
      list.replaceChildren(el('option', { value: '', text: hits.length ? '請選擇學生' : '找不到符合的學生' }), ...hits.map(s => el('option', {
        value: s.sid, disabled: !s.sid || used.has(s.sid),
        text: `${s.name}${s.className ? '（' + s.className + '）' : ''}${s.note ? '－' + s.note : used.has(s.sid) ? '－已經有一組' : ''}` })));
      list.value = chosen;
      go.disabled = busy || !chosen;
    };
    const search = el('input', { type: 'search', placeholder: '輸入姓名找學生', on: { input: e => { query = e.target.value; fill(); } } });
    search.value = query;
    const help = el('p', { class: 'note', text: HELP[reason] });
    const why = el('select', { on: { change: e => { reason = e.target.value; help.textContent = HELP[reason]; } } },
      Object.entries(REASONS).map(([value, text]) => el('option', { value, text })));
    why.value = reason;
    const go = button(busy ? '處理中…' : '產生臨時帳密', () => {
      const st = data.students.find(s => s.sid === chosen);
      if (st) makeNew(st);
    }, { class: 'primary' });
    fill();
    return el('section', null, el('h2', { text: '發一組新的' }), el('label', null, '找學生', search), el('label', null, '學生', list),
      el('label', null, '原因', why), help, go, el('p', { class: 'note', text: '可用 30 天，到期前可以延長。剛加進名冊的學生，要等下一次整點同步後才看得到資料。' }));
  }
  function accountNode(a) {
    const days = Math.ceil((a.exp - Date.now()) / 86400000), on = a.state === 'active' && days > 0;
    const state = on ? `可用到 ${day(a.exp)}${days <= 7 ? `（剩 ${days} 天）` : ''}` : a.state === 'creating' ? '建立中' : '停用清理中，請等幾分鐘';
    return el('li', null, el('strong', { text: a.name }), a.className ? `　${a.className}` : null,
      el('div', { text: `帳號 ${a.account || '－'}・${REASONS[a.reason] || ''}` }), el('div', { class: on && days <= 7 ? 'soon' : 'note', text: state }),
      on ? el('div', { class: 'row' }, button('延長 30 天', () => extend(a)), button('換一組', () => replace(a)), button('停用', () => disable(a))) : null);
  }
  function render() {
    const head = el('div', { class: 'top' }, el('h1', { text: '臨時帳密' }), token ? button('登出', () => {
      window.google?.accounts.id.disableAutoSelect(); signedOut();
    }) : null);
    const alert = error ? el('p', { class: 'error', role: 'alert', text: error }) : note ? el('p', { role: 'status', text: note }) : null;
    const back = el('p', null, el('a', { href: '../', text: '回學生儀表板' }));
    if (!token) {
      const box = el('div');
      host.replaceChildren(...[head, alert, el('section', null, el('p', { text: '請用老師的 Google 帳號登入。' }), box), back].filter(Boolean));
      signIn(box);
      return;
    }
    host.replaceChildren(...[head, slip ? slipNode() : null, alert,
      data ? createNode() : el('p', { text: busy ? '讀取中…' : '還沒有讀到清單。' }),
      data ? el('section', null, el('h2', { text: `使用中（${data.accounts.length}）` }),
        data.accounts.length ? el('ul', null, data.accounts.map(accountNode)) : el('p', { class: 'note', text: '目前沒有臨時帳密。' })) : null,
      button('重新整理清單', () => run(refresh)), back].filter(Boolean));
  }
  function signIn(box) {
    if (!window.google || !google.accounts) {
      if (document.readyState === 'complete') { box.textContent = '無法載入 Google 登入，請確認網路後重新整理。'; return; }
      box.textContent = '正在準備登入按鈕…';
      window.addEventListener('load', () => { if (box.isConnected) signIn(box); }, { once: true });
      return;
    }
    box.textContent = '';
    google.accounts.id.initialize({ client_id: CLIENT_ID, auto_select: false, callback: r => { token = r.credential; error = ''; run(refresh); } });
    google.accounts.id.renderButton(box, { theme: 'outline', size: 'large', text: 'signin_with', locale: 'zh-TW', width: 280 });
  }
  if (window.TEMP_PREVIEW) { token = 'preview'; run(refresh); } else render();
})();
