'use strict';
// 新生表單（新手村規格書 §2）。公開頁面：這裡不放學生資料、學校清單、試算表 ID；
// 學校清單與所有檢查都在專用收件程式（私人 repo 的 共用學生資料庫/intake-gas/）。
(function () {
  // 兩個值都是公開資訊：CLIENT_ID 同儀表板；API_URL 是收件程式的網頁應用程式網址，部署後填入。
  const CLIENT_ID = '863861496583-i8ttdlflo03fscvcbvdc3hibqds4v7rn.apps.googleusercontent.com';
  const API_URL = 'https://script.google.com/macros/s/AKfycbxmVCNr-uYo0ZZiIo2YASMFACfZ4aa2loYg8PXl3B6iWviEjv_q7kqg6uuWUHP37etH/exec';

  const GRADES = [['J1', '國一'], ['J2', '國二'], ['J3', '國三'], ['S1', '高一'], ['S2', '高二'], ['S3', '高三']];
  const MATH_CHOICES = [['A', '數A'], ['B', '數B'], ['unsure', '不確定']];
  const VOC_DEPTS = [['business', '商管設計類（數B）'], ['industrial', '工科類（數C）'], ['unsure', '不確定']];

  /* ---------- 純函式（tests/join-client.test.js 直接測） ---------- */

  // 同收件程式 IntakeCore.gs 的 intakeIsSchoolEmail：網域是 edu 或 edu.xx（例如 .edu.tw）。
  function isSchoolEmail(email) {
    const e = String(email || '').trim().toLowerCase(), at = e.lastIndexOf('@');
    if (at < 0) return false;
    return /(^|\.)edu(\.[a-z]{2,3})?$/.test(e.slice(at + 1));
  }

  function levelOf(grade) { return /^J/.test(grade) ? 'junior' : /^S/.test(grade) ? 'senior' : ''; }

  // 依目前選擇決定要出現哪些題目（§2.2）。
  function visibleFields(form, schools) {
    const level = levelOf(form.grade);
    const list = level && schools ? schools[level] || [] : [];
    const known = form.school && form.school !== '__other' ? list.find((s) => s.name === form.school) : null;
    const pickedSchool = form.school === '__other' || !!known;
    const type = level === 'senior' ? (known && known.type ? known.type : form.school_type || '') : '';
    return {
      school: !!level,
      schoolOther: form.school === '__other',
      schoolType: level === 'senior' && pickedSchool && !(known && known.type),
      mathChoice: type === '普高' && (form.grade === 'S2' || form.grade === 'S3'),
      vocDept: type === '高職',
      type: type,
    };
  }

  // 送給收件程式的內容；只帶目前看得到的題目。
  function payload(form, schools) {
    const v = visibleFields(form, schools);
    const out = { formal_name: String(form.formal_name || '').trim(), grade: form.grade || '' };
    if (form.school === '__other') out.school_other = String(form.school_other || '').trim();
    else out.school = form.school || '';
    if (v.schoolType) out.school_type = form.school_type || '';
    if (v.mathChoice) out.math_choice = form.math_choice || 'unsure';
    if (v.vocDept) out.vocational_dept = form.voc_dept || 'unsure';
    return out;
  }

  // 前端只先擋明顯漏填，其餘以後端為準。
  function missing(form, schools) {
    const v = visibleFields(form, schools);
    if (!String(form.formal_name || '').trim()) return '請填姓名';
    if (!form.grade) return '請選學段與年級';
    if (!form.school) return '請選學校';
    if (v.schoolOther && !String(form.school_other || '').trim()) return '請填學校名稱';
    if (v.schoolType && !form.school_type) return '請選普高或高職';
    return '';
  }

  function bindTokenFromHash(hash) {
    const m = /(?:^#|&)bind=([A-Za-z0-9_-]{32,128})(?:&|$)/.exec(String(hash || ''));
    return m ? m[1] : '';
  }

  function bindLink(base, token) { return String(base).split('#')[0] + '#bind=' + token; }

  // 綁定 token 一讀到就從網址拿掉（只留在記憶體）：登入中、預覽中、失敗時網址都不帶 token，
  // 複製網址、截圖、瀏覽紀錄都不會外流。win 是 window（測試傳替身）。
  function consumeBindToken(win) {
    const hash = String(win.location.hash || '');
    const token = bindTokenFromHash(hash);
    if (!/(?:^#|&)bind=/.test(hash)) return token;
    const rest = hash.replace(/^#/, '').split('&').filter((p) => !/^bind=/.test(p)).join('&');
    try { win.history.replaceState(null, '', win.location.pathname + win.location.search + (rest ? '#' + rest : '')); } catch (e) { /* 舊瀏覽器：不影響綁定 */ }
    return token;
  }

  // 團班、家教各一個網址（?class=group／?class=tutor），畫面只出現自己那一類的說明。
  // 只影響文字和要不要顯示 Classroom 按鈕，不存進申請；類別仍由老師確認建檔時選。
  function trackFromSearch(search) {
    const m = /[?&]class=(group|tutor)(?:&|$)/.exec(String(search || ''));
    return m ? m[1] : '';
  }

  function trackSearch(search, track) {
    const rest = String(search || '').replace(/^\?/, '').split('&').filter((p) => p && !/^class=/.test(p));
    return '?' + rest.concat('class=' + track).join('&');
  }

  const TRACK_NAMES = { group: '團班', tutor: '家教' };

  // LINE 的內建瀏覽器不能用 Google 登入。網址帶 openExternalBrowser=1 時，LINE 會改用手機的瀏覽器開（LINE 提供的參數）。
  function isLineBrowser(ua) { return /(^|\s)Line\/\d/i.test(String(ua || '')); }

  function externalSearch(search) {
    const rest = String(search || '').replace(/^\?/, '').split('&').filter((p) => p && !/^openExternalBrowser=/.test(p));
    return '?' + rest.concat('openExternalBrowser=1').join('&');
  }

  // 收件程式回的 Classroom 連結（只有團班高中生有）；不是 Classroom 網址就當成沒有。
  function classroomOf(data) {
    const c = data && data.classroom;
    return c && c.label && /^https:\/\/classroom\.google\.com\//.test(String(c.url || '')) ? c : null;
  }

  // 送出（或綁定）後的下一步。有 Classroom 按鈕時指向按鈕；沒有類別（舊的綁定連結）或沒有按鈕時用中性說法。
  function nextStepTexts(track, hasButton) {
    const join = hasButton ? '按下面的按鈕，加入你年級的 Classroom。'
      : track === 'tutor' ? '等老師開好你的 Classroom 課程，再用在這裡登入的同一個帳號，照老師給的連結加入。'
        : '照老師給你的方式加入 Classroom，要用在這裡登入的同一個帳號。';
    return [join, '老師確認資料後，會幫你開通學習進度頁。'];
  }

  // 登入前還不知道年級，團班先說明會出現按鈕。
  function guideNextTexts(track) {
    const texts = nextStepTexts(track);
    if (track === 'group') texts[0] = '畫面會出現「加入 Classroom」的按鈕，按下去加入你年級的班。沒有出現按鈕，就照老師給的方式加入。';
    return texts;
  }

  // 登入前的說明：[標題, 是否編號, 各項]。
  function guideSections(track) {
    return [
      ['先準備', false, [
        '你自己的 Google 帳號和密碼，建議用個人 Gmail。學校帳號有時加不進 Classroom。',
        '不要用爸媽或同學的帳號。之後上 Classroom、看學習進度，都用這個帳號。',
      ]],
      ['怎麼填', true, [
        '按最下面的 Google 登入按鈕，選你自己的帳號。',
        '看「目前登入」是不是你的帳號；不是就按「換帳號」。',
        '填姓名（真實全名），選年級和學校。找不到學校就選「其他」，自己打校名。',
        '如果有問數A、數B或科別，照學校的課選；不知道就選「不確定」。',
        '按「送出」，看到「已送出！」才算完成。',
      ]],
      ['送出之後', true, guideNextTexts(track)],
      ['遇到問題', false, [
        '從 LINE 打開後不能登入：改用 Chrome 或 Safari 開這個網址。',
        '填錯了：老師確認前，用同一個帳號、同一個姓名再填一次，就會更新。姓名填錯請告訴老師。',
        '沒有 Google 帳號或忘記密碼：先告訴老師。',
      ]],
    ];
  }

  const Logic = { isSchoolEmail, levelOf, visibleFields, payload, missing, bindTokenFromHash, bindLink, consumeBindToken, GRADES,
    trackFromSearch, trackSearch, nextStepTexts, guideSections, isLineBrowser, externalSearch, classroomOf };
  if (typeof module !== 'undefined' && module.exports) { module.exports = Logic; return; }
  if (typeof window !== 'undefined') window.JoinLogic = Logic;
  if (typeof document === 'undefined') return;

  /* ---------- 畫面 ---------- */

  const root = document.getElementById('app');
  const state = { idToken: null, info: null, bindToken: consumeBindToken(window), track: trackFromSearch(window.location.search), schoolOk: false, form: {}, busy: false };

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === null || v === undefined || v === false) return;
      if (k === 'on') Object.entries(v).forEach(([ev, fn]) => node.addEventListener(ev, fn));
      else if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v === true ? '' : v);
    });
    children.flat().forEach((c) => { if (c !== null && c !== undefined && c !== false) node.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return node;
  }
  function show(...nodes) { root.replaceChildren(...nodes.filter(Boolean)); window.scrollTo(0, 0); }
  function flash(box, text, bad) { box.replaceChildren(text ? el('p', { class: bad ? 'msg bad' : 'msg', role: bad ? 'alert' : 'status', text }) : ''); }

  async function api(body) {
    if (window.JOIN_PREVIEW) return window.JOIN_PREVIEW.call(Object.assign({ idToken: state.idToken }, body));
    const ctrl = window.AbortController ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
    try {
      const r = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ idToken: state.idToken }, body)), signal: ctrl ? ctrl.signal : undefined });
      return await r.json();
    } catch (e) {
      return { ok: false, code: 'network', message: '連線失敗，請確認網路後再試一次' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function configured() { return !!(window.JOIN_PREVIEW || (CLIENT_ID && API_URL)); }

  function pageTitle() { return (TRACK_NAMES[state.track] || '') + '新生資料'; }

  // 網址沒帶類別（先前發出去的連結、QR 碼）：先選一次，再進各自的頁面。
  function showChooser() {
    show(el('section', { class: 'card' },
      el('h1', { text: '新生資料' }),
      el('p', { text: '你上的是哪一種課？不確定就先問老師。' }),
      el('div', { class: 'tracks' }, Object.keys(TRACK_NAMES).map((t) =>
        el('a', { class: 'track', href: trackSearch(window.location.search, t), text: TRACK_NAMES[t] })))));
  }

  function guide() {
    return el('div', { class: 'guide' },
      el('p', { text: '這個表單用來建立你的上課資料。請先看完說明，再按最下面的按鈕登入。' }),
      guideSections(state.track).map(([title, ordered, items]) => [
        el('h2', { text: title }),
        el(ordered ? 'ol' : 'ul', {}, items.map((text) => el('li', { text }))),
      ]).flat());
  }

  function showLogin(note) {
    state.idToken = null; state.info = null; state.schoolOk = false;
    const box = el('div', { class: 'signin' });
    // 換帳號或登入失敗回到這裡時（有 note）只留短說明，不用再捲過整份。
    const full = !state.bindToken && !note;
    show(el('section', { class: 'card' },
      el('h1', { text: state.bindToken ? '綁定你的帳號' : pageTitle() }),
      full ? guide() : el('p', { text: state.bindToken
        ? '老師幫你填好資料了。請用你之後要上 Classroom 的 Google 帳號登入，把帳號綁到這筆資料。'
        : '請用你之後要上 Classroom 的 Google 帳號登入。這個帳號也是之後看學習進度的帳號。' }),
      full ? null : el('p', { class: 'hint', text: '建議用個人 Gmail；學校帳號有時加不進 Classroom。' }),
      note ? el('p', { class: 'msg', role: 'status', text: note }) : null,
      box));
    if (!configured()) { box.textContent = '系統尚未完成設定。'; return; }
    renderSignIn(box);
  }

  function renderSignIn(box) {
    if (!window.google || !google.accounts) {
      if (document.readyState === 'complete') box.textContent = '無法載入 Google 登入，請確認網路後重新整理。';
      else {
        box.textContent = '正在準備登入按鈕…';
        window.addEventListener('load', () => { if (box.isConnected) renderSignIn(box); }, { once: true });
      }
      return;
    }
    box.textContent = '';
    google.accounts.id.initialize({ client_id: CLIENT_ID, callback: (r) => { state.idToken = r.credential; afterLogin(); }, auto_select: false });
    google.accounts.id.renderButton(box, { theme: 'outline', size: 'large', text: 'signin_with', locale: 'zh-TW', width: 280 });
  }

  function switchAccount() {
    if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
    showLogin('請選擇要用的帳號。');
  }

  function accountBar() {
    return el('div', { class: 'account' },
      el('span', {}, '目前登入：', el('strong', { text: state.info.email })),
      el('button', { type: 'button', class: 'link', on: { click: switchAccount }, text: '換帳號' }));
  }

  async function afterLogin() {
    show(el('p', { class: 'card', text: '讀取中…' }));
    const r = await api({ action: 'init' });
    if (!r.ok) { showLogin(r.message || '登入失敗，請再試一次'); return; }
    state.info = r.data;
    route();
  }

  function route() {
    const info = state.info;
    if (info.school_account && !state.schoolOk && !info.is_teacher) return showSchoolConfirm();
    if (state.bindToken) return showBind();
    if (info.is_teacher) return showForm('proxy');
    return showForm('self');
  }

  // 學校帳號：多問一次，照收並標記（§2.1）。
  function showSchoolConfirm() {
    show(el('section', { class: 'card' }, accountBar(),
      el('h2', { text: '這看起來是學校帳號' }),
      el('p', { text: '學校帳號有時加不進 Classroom。如果你有個人 Gmail，建議換成個人 Gmail。' }),
      el('p', { text: '確定要用這個帳號嗎？之後加不進 Classroom 時，老師會給你連結換帳號。' }),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'primary', on: { click: switchAccount }, text: '換成個人 Gmail' }),
        el('button', { type: 'button', on: { click: () => { state.schoolOk = true; route(); } }, text: '確定用這個學校帳號' }))));
  }

  function choiceGroup(label, name, options, value, onPick) {
    return el('fieldset', { class: 'choices' }, el('legend', { text: label }),
      el('div', { class: 'chips' }, options.map(([v, text]) => el('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(value === v), 'data-name': name,
        on: { click: () => onPick(v) }, text,
      }))));
  }

  function showForm(mode) {
    const f = state.form, info = state.info;
    const v = visibleFields(f, info.schools);
    const msg = el('div', { class: 'msg-box', 'aria-live': 'polite' });
    const rerender = () => { showForm(mode); };
    const level = levelOf(f.grade);
    const schoolList = level ? (info.schools[level] || []) : [];
    const name = el('input', { id: 'f-name', maxlength: '20', autocomplete: 'off', value: f.formal_name || '', on: { input: (e) => { f.formal_name = e.target.value; } } });
    const other = v.schoolOther ? el('input', { id: 'f-school-other', maxlength: '30', autocomplete: 'off', placeholder: '學校名稱', value: f.school_other || '',
      on: { input: (e) => { f.school_other = e.target.value; } } }) : null;
    const submit = el('button', { type: 'submit', class: 'primary wide', text: mode === 'proxy' ? '送出並產生綁定連結' : '送出' });
    const form = el('form', { class: 'card', novalidate: true, on: { submit: (e) => { e.preventDefault(); send(mode, msg, submit); } } },
      accountBar(),
      el('h1', { text: mode === 'proxy' ? '老師代填' + (state.track ? '（' + TRACK_NAMES[state.track] + '）' : '') : pageTitle() }),
      mode === 'proxy'
        ? el('p', { class: 'hint', text: '照學生口述填寫。借用平板時不要登入學生的帳號；送出後把綁定連結給學生，學生有自己的裝置時再綁帳號。' })
        : el('p', { class: 'hint', text: '幫兄弟姊妹填也可以：送出後按「再填一位」。' }),
      el('label', { for: 'f-name', class: 'q' }, '姓名', el('span', { class: 'req', text: '（必填，可用鍵盤的麥克風）' })),
      name,
      choiceGroup('學段＋年級（必填）', 'grade', GRADES, f.grade, (g) => {
        if (levelOf(g) !== levelOf(f.grade)) { f.school = ''; f.school_type = ''; }
        f.grade = g; rerender();
      }),
      v.school ? choiceGroup('學校（必填）', 'school', schoolList.map((s) => [s.name, s.name]).concat([['__other', '其他']]), f.school, (s) => {
        f.school = s; f.school_type = ''; rerender();
      }) : null,
      other ? el('label', { for: 'f-school-other', class: 'q', text: '學校名稱' }) : null,
      other,
      v.schoolType ? choiceGroup('普高還是高職？（必填）', 'school_type', [['普高', '普高'], ['高職', '高職']], f.school_type, (t) => { f.school_type = t; rerender(); }) : null,
      v.mathChoice ? choiceGroup('數A 還是數B？', 'math_choice', MATH_CHOICES, f.math_choice, (m) => { f.math_choice = m; rerender(); }) : null,
      v.vocDept ? choiceGroup('科別', 'voc_dept', VOC_DEPTS, f.voc_dept, (d) => { f.voc_dept = d; rerender(); }) : null,
      msg, submit);
    show(form);
  }

  async function send(mode, msg, button) {
    if (state.busy) return;
    const f = state.form, schools = state.info.schools;
    const problem = missing(f, schools);
    if (problem) { flash(msg, problem, true); return; }
    state.busy = true; button.disabled = true; flash(msg, '送出中…');
    // track 只讓收件程式決定要不要回 Classroom 連結，不存進申請。
    const r = await api({ action: mode === 'proxy' ? 'proxySubmit' : 'submit', form: payload(f, schools), track: state.track });
    state.busy = false; button.disabled = false;
    if (!r.ok) {
      if (r.code === 'unauthorized') { showLogin(r.message); return; }
      flash(msg, r.message || '送出失敗，請再試一次', true);
      return;
    }
    state.form = {};
    if (mode === 'proxy') showProxyDone(r.data); else showDone(r.data);
  }

  function nextSteps(data) {
    const c = classroomOf(data);
    return el('div', { class: 'next' }, el('h2', { text: '接下來' }),
      el('ol', {}, nextStepTexts(state.track, !!c).map((text) => el('li', { text }))),
      c ? el('div', { class: 'classroom' },
        el('a', { class: 'big-link', href: c.url, target: '_blank', rel: 'noopener', text: '加入' + c.label + ' Classroom' }),
        el('p', {}, '打開後先看右上角，是不是這個帳號：', el('strong', { text: state.info.email })),
        el('p', { text: '不是的話，先切換成這個帳號，再按「加入」。' })) : null);
  }

  function showDone(data) {
    show(el('section', { class: 'card' }, accountBar(),
      el('h1', { text: data.overwritten ? '已更新你先前送出的資料' : '已送出！' }),
      el('p', { text: '老師確認後就會建立你的資料。' }),
      data.mine && data.mine.length ? el('div', {}, el('p', { class: 'hint', text: '這個帳號送出、等老師確認的：' }),
        el('ul', {}, data.mine.map((m) => el('li', { text: m.formal_name + '（' + m.grade_label + '）' })))) : null,
      nextSteps(data),
      el('div', { class: 'actions' }, el('button', { type: 'button', on: { click: () => showForm('self') }, text: '再填一位' }))));
  }

  function showProxyDone(data) {
    // 綁定連結多半用 LINE 傳，帶上「用外部瀏覽器開」的參數。
    const link = bindLink(location.origin + location.pathname + externalSearch(location.search), data.bind_token);
    const until = new Date(data.bind_expires_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
    const status = el('p', { class: 'hint', 'aria-live': 'polite' });
    show(el('section', { class: 'card' }, accountBar(),
      el('h1', { text: '已代填：' + data.formal_name }),
      el('p', { text: '把下面的綁定連結給學生（可傳 LINE 或印成 QR 碼）。學生用自己的 Google 帳號打開一次，帳號就會綁到這筆資料。' }),
      el('p', { class: 'warn', text: '連結只能用一次，' + until + ' 前有效。這個畫面離開後就看不到了；遺失時到管理入口「新生申請」重新產生。' }),
      el('textarea', { class: 'link-box', readonly: true, rows: '3', 'aria-label': '綁定連結', text: link }),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'primary', on: { click: () => copy(link, status) }, text: '複製連結' }),
        el('button', { type: 'button', on: { click: () => showForm('proxy') }, text: '再代填一位' })),
      status));
  }

  function copy(text, status) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => { status.textContent = '已複製'; }, () => { status.textContent = '無法自動複製，請長按連結手動複製'; });
    } else status.textContent = '無法自動複製，請長按連結手動複製';
  }

  async function showBind() {
    if (state.info.is_teacher) {
      show(el('section', { class: 'card' }, accountBar(), el('h1', { text: '這是學生的綁定連結' }),
        el('p', { text: '請讓學生用自己的 Google 帳號打開這個連結，不要用老師帳號綁定。' })));
      return;
    }
    show(el('p', { class: 'card', text: '讀取中…' }));
    const r = await api({ action: 'bindPreview', token: state.bindToken });
    if (!r.ok) {
      if (r.code === 'unauthorized') { showLogin(r.message); return; }
      show(el('section', { class: 'card' }, accountBar(), el('h1', { text: '無法綁定' }), el('p', { class: 'msg bad', role: 'alert', text: r.message })));
      return;
    }
    const d = r.data, msg = el('div', { class: 'msg-box', 'aria-live': 'polite' });
    const go = el('button', { type: 'button', class: 'primary wide', text: '綁定到這個帳號' });
    go.addEventListener('click', async () => {
      if (state.busy) return;
      state.busy = true; go.disabled = true; flash(msg, '處理中…');
      const b = await api({ action: 'bind', token: state.bindToken, track: state.track });
      state.busy = false; go.disabled = false;
      if (!b.ok) { flash(msg, b.message || '綁定失敗，請再試一次', true); return; }
      state.bindToken = '';
      show(el('section', { class: 'card' }, accountBar(), el('h1', { text: '綁定完成' }),
        el('p', { text: b.data.name_hint + ' 的資料已經綁到這個帳號。' }), nextSteps(b.data)));
    });
    show(el('section', { class: 'card' }, accountBar(),
      el('h1', { text: '確認是你的資料' }),
      el('dl', { class: 'facts' }, el('dt', { text: '姓名' }), el('dd', { text: d.name_hint }),
        el('dt', { text: '年級' }), el('dd', { text: d.grade_label })),
      el('p', { class: 'hint', text: '為了保護個資，姓名只顯示頭尾。不是你的資料就不要綁定，請告訴老師。' }),
      el('p', { text: '確定要把這筆資料綁到上面這個帳號嗎？綁定連結只能用一次。' }),
      msg, go));
  }

  // 留在 LINE 裡面就不顯示登入（登入會被 Google 擋），改請學生用手機的瀏覽器開。綁定連結的 token 要一起帶出去。
  function showLeaveLine() {
    const url = window.location.origin + window.location.pathname + externalSearch(window.location.search);
    const link = state.bindToken ? bindLink(url, state.bindToken) : url;
    const status = el('p', { class: 'hint', 'aria-live': 'polite' });
    show(el('section', { class: 'card' },
      el('h1', { text: '請改用瀏覽器開啟' }),
      el('p', { text: '你現在是在 LINE 裡面看這個網頁，這裡不能登入 Google。' }),
      el('a', { class: 'big-link', href: link, text: '用瀏覽器開啟' }),
      el('h2', { text: '按了沒有反應？' }),
      el('p', { text: '按「複製網址」，再打開 Chrome 或 Safari，把網址貼到最上面的網址列。' }),
      el('div', { class: 'actions' }, el('button', { type: 'button', on: { click: () => copy(link, status) }, text: '複製網址' })),
      status));
  }

  if (isLineBrowser((window.JOIN_PREVIEW && window.JOIN_PREVIEW.userAgent) || navigator.userAgent)) showLeaveLine();
  else if (state.track || state.bindToken) showLogin();
  else showChooser();
})();
