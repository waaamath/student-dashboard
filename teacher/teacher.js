/* Teacher video assignments. Personal roster data stays in this session's memory. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../video/logic.js'));
  else {
    root.TeacherVideo = factory(root.VideoLogic);
    if (root.document.getElementById('teacher-app')) root.TeacherVideo.create().init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (logic) {
  'use strict';
  const CLIENT_ID = '863861496583-i8ttdlflo03fscvcbvdc3hibqds4v7rn.apps.googleusercontent.com';
  const API_URL = 'https://script.google.com/macros/s/AKfycbxvwBJFQMB-fsjs4Nbw1HhQVZVgcFqIWjOTiYAt04A-rviphe3xK7MmKCwluvJ8pAkv/exec';
  const CONFIG = { apiKey: 'AIzaSyDLKj9cZ0ZM4kKlR2IUtodVnEOzsKiKB5o', authDomain: 'student-dashboard-513701.firebaseapp.com',
    projectId: 'student-dashboard-513701', appId: '1:863861496583:web:67cafde64a8351b7ca83a2' };
  async function firebase() {
    const [a, b, c] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'),
    ]);
    const app = a.getApps().find(x => x.name === 'teacher-video') || a.initializeApp(CONFIG, 'teacher-video');
    const auth = b.getAuth(app);
    // Firebase must not persist the Google account's display name/email on this page.
    await b.setPersistence(auth, b.inMemoryPersistence);
    return { ...b, ...c, auth, db: c.getFirestore(app) };
  }
  async function api(token, action) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ idToken: token, action }), signal: ctrl.signal });
      if (!r.ok) throw new Error('network');
      return await r.json();
    } finally { clearTimeout(timer); }
  }
  function subFromToken(token) {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const sub = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))).sub;
    if (typeof sub !== 'string' || !sub) throw new Error('identity');
    return sub;
  }
  // ── 小考提醒（2026-11-30，個人化教學系統 2-3）───────────────────────────────
  // 符合條件的講解＝摘要 viewing 裡有正式回報（reportId）的 gid，去掉目前待問（pendingAsks），只留目錄 kind 為講解（exa）的。
  // 也就是「看懂」加上「待問後老師已解決」；同一題只算一次。計數＝這個集合減掉 quiz/state 的 baseline。
  const QUIZ_REMIND = 10, QUIZ_SNOOZE_MORE = 5, QUIZ_KEEP = 20;
  function quizQualified(summary, exaGids) {
    const pending = new Set(Object.keys(summary?.pendingAsks || {}));
    return Object.entries(summary?.viewing || {})
      .filter(([gid, v]) => v && v.reportId && !pending.has(gid))
      .map(([gid]) => Number(gid)).filter(gid => Number.isInteger(gid) && exaGids.has(gid)).sort((a, b) => a - b);
  }
  // state 不存在＝啟用（meta/quiz.enabledAt）之後才加入的學生，baseline 是空集合。
  function quizCount(summary, exaGids, state) {
    const base = new Set(Array.isArray(state?.baseline) ? state.baseline : []);
    const count = quizQualified(summary, exaGids).filter(gid => !base.has(gid)).length;
    const snooze = Number.isInteger(state?.snoozeAt) ? state.snoozeAt : null;
    return { count, remind: snooze === null ? count >= QUIZ_REMIND : count >= snooze + QUIZ_SNOOZE_MORE, snoozed: snooze !== null };
  }
  function create(options = {}) {
    const win = options.window || window, doc = options.document || document;
    const host = options.host || doc.getElementById('teacher-app');
    const el = options.el || ((tag, props, ...children) => {
      const n = doc.createElement(tag);
      Object.entries(props || {}).forEach(([k, v]) => {
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') n.textContent = v;
        else if (k === 'on') Object.entries(v).forEach(([name, fn]) => n.addEventListener(name, fn));
        else n.setAttribute(k, v === true ? '' : v);
      });
      children.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false).forEach(x => n.append(x));
      return n;
    });
    let sdk, sdkPromise, authSerial = Promise.resolve(), generation = 0, unsubs = [], watchSerial = 0;
    let token, roster = [], selected = null, records = new Map(), catalogs = new Map(), catalogLoads = new Map(), chapters = [], chapterKey = '';
    // groupDrag＝任務組清單正在拖的組（{ id }）；和草稿積木的 dragFrom 分開。
    let dragFrom = null, groupDrag = null, renderQueued = false, menuGid = null;
    let draft = [], pendingAssign = null, resolves = new Map(), busy = false, ready = false, message = '', error = '', retry;
    let detailStops = [], detailTicket = 0, detailRefresh, checked = new Set(), unlocked = new Set(), templates = [], modal = null;
    let filter = 'all', classFilter = '', today = [], scheduleReason = '', batch = null, previewMode = false;
    let scheduleLoaded = false;
    let searchText = '', searchInput = null, studentResults = null, composing = false, rosterTouched = false, checkedExpanded = false;
    let editing = null, pendingEdit = null, insertBefore = null, showRecalled = false;
    // 小考提醒：meta/quiz 沒有 enabledAt 時整個不顯示、也不讀 quiz/state。exa＝講解 gid（讀全部章目錄算出，本次開頁快取）。
    let quiz = { enabled: false, exa: null, catalogFailed: false, states: new Map() };
    // 影片類題自動出卷（階段 2）：auto.modes＝每位學生 settings/autoVariant 的 mode（沒有文件＝manual）；
    // auto.jobs＝collection group 讀到的全部工作（sid → 清單）；auto.beat＝meta/autoWorker；skip＝這次指派取消勾選。
    // 規則還沒部署或讀不到時 unavailable＝true：只是不顯示這些功能，不擋影片指派。
    // picked＝列印面板勾選要改成送印的工作（sid/id）。presenceAt＝上次寫老師頁打卡的時間（階段 3）。
    let auto = { modes: new Map(), jobs: new Map(), jobsLoaded: false, beat: null, beatLoaded: false, unavailable: false, skip: false, answers: new Map(), picked: new Set() };
    // 看完自動接下一組（2026-12-14）：modes＝每位學生 settings/videoFlow.autoNext（沒有文件＝關＝false）；
    // held＝左欄「看完了、等開放」：只對開關關、摘要目前組還沒開始看的學生，監聽那一份組文件看 held（held 不進摘要）。
    // stops＝sid → { id, stop }。讀不到設定時 unavailable＝true：只是不顯示開關，不擋指派。
    const freshNext = () => ({ modes: new Map(), held: new Map(), stops: new Map(), valid: null, unavailable: false });
    let nextFlow = freshNext();
    let presenceAt = 0;
    let historyMore, expandEvents, dropGroup, thumbObserver, thumbNodes = [], thumbCache = new Map(), thumbPopup = null;
    // 選積木欄：游標（roving focus）停在哪個 gid、鍵盤停留自動跳大圖的計時器、釘住大圖時點目錄要吞掉的那一下。
    let catalogCursor = null, catalogRows = [], previewTimer = null, previewTicket = 0, swallowClick = false, rendering = false;
    const AUTO_PREVIEW_KEY = 'teacher.autoPreview';
    let autoPreview = (() => { try { return win.localStorage?.getItem(AUTO_PREVIEW_KEY) !== '0'; } catch (_) { return true; } })();
    const later = (fn, ms) => (win.setTimeout || setTimeout)(fn, ms);
    const cancelLater = id => (win.clearTimeout || clearTimeout)(id);
    const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
    const rec = () => records.get(selected);
    const state = r => logic.derive(r.groups, r.events, r.summary);
    const multiple = () => checked.size >= 2;
    const marksFor = (r, gid) => ({ understood: (r.summary.understoodGids || []).includes(gid),
      pending: !!r.summary.pendingAsks?.[gid], assigned: (r.summary.activeGroups || []).some(g => g.gids.includes(gid)) });
    const metadata = i => catalogs.get(`${i.book}_${i.chapter}`)?.items.find(x => x.gid === i.gid);
    function storedItem(i, youtubeId, old = i) {
      const items = catalogs.get(`${i.book}_${i.chapter}`)?.items;
      const order = items?.findIndex(item => item.gid === i.gid) ?? -1;
      const snapshot = order >= 0
        ? { label: [...items[order].label].slice(0, 80).join(''), section: items[order].section, order }
        : { label: old.label, section: old.section, order: old.order };
      return { gid: i.gid, youtubeId: youtubeId.trim(), book: i.book, chapter: i.chapter,
        ...Object.fromEntries(Object.entries(snapshot).filter(([, value]) => value !== undefined)) };
    }
    const label = i => metadata(i)?.label || '積木 ' + i.gid;
    // 畫面不顯示組號（seq 只用來排序，收回或插隊會跳號、出現小數）；要指出是哪一組時用第一個積木。
    const groupName = g => `「${label(g.items[0])}」開頭的這組`;
    // 有類題（目錄 has_variant：只算 stale=0 的類題，只有講解會有）；給右欄標記、已指派組展開清單的標記與中欄「本組 N 題講解有類題」。
    const hasVariant = i => (metadata(i) || i).has_variant === true;
    const place = i => `${logic.bookLabel(i.book)}・第 ${i.chapter} 章`;
    const button = (text, click, props = {}) => el('button', { type: 'button', text, disabled: busy, on: { click }, ...props });
    const studentRef = sid => sdk.doc(sdk.db, 'students', sid);
    const collectionRef = (sid, name) => sdk.collection(sdk.db, 'students', sid, name);
    const live = gen => { if (gen !== generation) throw new Error('stale session'); };
    const confirm = text => (options.confirm || win.confirm.bind(win))(text);
    const dirty = () => editing ? JSON.stringify(draft.map(i => i.gid)) !== editing.key : draft.length > 0;
    function discard() { return !dirty() || confirm('有尚未儲存的修改，確定放棄並切換？'); }
    function clearEditor() { menuGid = null; editing = null; pendingEdit = null; insertBefore = null; draft = []; }
    function closeThumb() { thumbPopup?.remove?.(); thumbPopup = null; }
    // kind（只有選積木欄用）：'hover' 滑鼠停留、'auto' 鍵盤停留自動跳、'pin' 放大鈕釘住。
    function showThumb(box, data, pinned = false, gid = null, kind = null) {
      if (!data || thumbPopup?.pinned && !pinned) return;
      closeThumb();
      const popup = el('div', { class: 'thumb-popup', role: 'dialog', 'aria-label': '積木預覽', on: {
        mouseleave: () => { if (!popup.pinned) closeThumb(); } } },
        el('img', { src: data.url, alt: '積木題目放大圖', width: data.w, height: data.h }),
        pinned ? button('關閉預覽（Esc）', closeThumb, { disabled: false }) : null);
      // A pinned layer lives outside the app root, so it survives re-renders until Esc or an outside click.
      popup.pinned = pinned; popup.gid = gid; popup.catalog = !!kind; popup.kind = kind; popup.anchor = box;
      const rect = box.getBoundingClientRect?.();
      if (rect && popup.style) {
        // Estimate: 8px padding each side, borders, plus the pinned close button row.
        const width = Math.min(data.w + 18, win.innerWidth - 32), height = Math.min(data.h * Math.min(1, (width - 18) / data.w) + (pinned ? 66 : 20), win.innerHeight - 32);
        // Prefer the side away from this row's checkbox. Hover layers pass clicks through.
        let left = rect.left >= width + 24 ? rect.left - width - 12 : rect.right + 12;
        left = Math.max(16, Math.min(left, win.innerWidth - width - 16));
        let top = Math.max(16, Math.min(rect.top, win.innerHeight - height - 16));
        if (left < rect.right && left + width > rect.left) top = rect.bottom + height + 16 <= win.innerHeight ? rect.bottom + 8 : Math.max(16, rect.top - height - 8);
        Object.assign(popup.style, { left: left + 'px', top: top + 'px', width: width + 'px' });
      }
      if (pinned) popup.classList?.add('is-pinned');
      doc.body?.append(popup); thumbPopup = popup;
    }
    // catalog＝選積木欄：縮圖只是整格的一部分（點了＝勾選，由整格處理），不能聚焦、不攔點擊；
    // 滑鼠停留照舊跳大圖，釘住改用標題旁的放大鈕（box.zoom，沒圖就跟縮圖一起隱藏）。
    // 裁切（12-09 方案 B）：講解 is-exa 裁掉「講解★★」標題列、露前兩行；重點與其他 kind 走 is-focus 只露標題列（CSS 依寬度等比）。
    function thumbnail(item, catalog = false) {
      let data = null;
      const box = catalog
        ? el('span', { class: 'thumb-slot catalog-thumb ' + (item.kind === 'exa' ? 'is-exa' : 'is-focus'), 'aria-hidden': 'true', on: {
          mouseenter: () => showThumb(box, data, false, item.gid, 'hover'),
          mouseleave: () => { if (!thumbPopup?.pinned) closeThumb(); } } })
        : el('button', { type: 'button', class: 'thumb-slot', 'aria-label': `預覽 ${label(item)}`, on: {
          mouseenter: () => showThumb(box, data), mouseleave: () => { if (!thumbPopup?.pinned) closeThumb(); },
          focus: () => showThumb(box, data), blur: () => { if (!thumbPopup?.pinned) closeThumb(); },
          click: e => { e?.stopPropagation?.(); if (thumbPopup?.pinned && thumbPopup.gid === item.gid) closeThumb(); else showThumb(box, data, true, item.gid); } } });
      box.gid = item.gid;
      const hide = () => { box.hidden = true; if (box.zoom) box.zoom.hidden = true; };
      // 鍵盤自動跳圖與放大鈕可能比懶載入早：先載入再顯示；載入期間游標已移走（ticket 變了）就不顯示。
      box.preview = async (kind, ticket) => {
        await box.loadThumb();
        if (!data || box.hidden || ticket !== undefined && ticket !== previewTicket) return;
        showThumb(box, data, kind === 'pin', item.gid, kind);
      };
      box.loadThumb = async () => {
        if (box.loaded) return;
        if (!thumbCache.has(item.gid)) {
          const gen = generation;
          thumbCache.set(item.gid, (async () => {
            try {
              const d = options.thumbnail ? await options.thumbnail(item.gid) : previewMode ? null : await sdk.getDocFromServer(sdk.doc(sdk.db, 'thumbs', String(item.gid)));
              const value = d?.exists ? d.exists() && d.data() : d;
              if (!value || gen !== generation) return null;
              const bytes = value.image?.toUint8Array ? value.image.toUint8Array() : value.image;
              if (!bytes || !value.w || !value.h) return null;
              const url = win.URL.createObjectURL(new win.Blob([bytes], { type: 'image/webp' }));
              return { url, w: value.w, h: value.h };
            } catch (_) { return null; }
          })());
        }
        data = await thumbCache.get(item.gid);
        if (box.loaded) return;
        if (!data) { hide(); return; }
        const image = el('img', { src: data.url, alt: '', width: data.w, height: data.h, on: { error: () => { data = null; hide(); } } });
        box.replaceChildren(image); box.classList?.add('is-loaded'); box.loaded = true;
      };
      thumbNodes.push(box); return box;
    }
    function observeThumbs() {
      thumbObserver?.disconnect();
      if (!win.IntersectionObserver) return; // Keep text-only when lazy observation is unavailable.
      thumbObserver = new win.IntersectionObserver(entries => entries.forEach(entry => {
        if (entry.isIntersecting) { thumbObserver.unobserve(entry.target); entry.target.loadThumb(); }
      }), { threshold: 0.01 });
      thumbNodes.forEach(n => thumbObserver.observe(n));
    }
    function stopAutoPreview() { if (previewTimer !== null) cancelLater(previewTimer); previewTimer = null; previewTicket++; }
    function setAutoPreview(on) {
      autoPreview = !!on;
      try { win.localStorage?.setItem(AUTO_PREVIEW_KEY, autoPreview ? '1' : '0'); } catch (_) { /* 記不住就只影響這次開頁 */ }
      if (!autoPreview) { stopAutoPreview(); if (thumbPopup?.kind === 'auto') closeThumb(); }
    }
    // 只捲選積木欄本身（等同 scrollIntoView({block:'nearest'})，但不會連整頁一起捲）；量不到位置時退回 scrollIntoView。
    function revealRow(row) {
      const column = doc.getElementById('catalog-column'), r = row.getBoundingClientRect?.(), c = column?.getBoundingClientRect?.();
      if (!r || !c) { row.scrollIntoView?.({ block: 'nearest' }); return; }
      if (r.top < c.top + column.clientTop) column.scrollTop -= c.top + column.clientTop - r.top;
      else if (r.bottom > c.top + column.clientTop + column.clientHeight) column.scrollTop += r.bottom - (c.top + column.clientTop + column.clientHeight);
    }
    // 把游標移到 gid 那列（只改 tabindex 與外框，不重畫）。key＝鍵盤移動：聚焦、捲到看得見、關掉舊大圖、停 180ms 再自動跳圖。
    function setCursor(gid, key = false) {
      catalogCursor = gid;
      let row = null;
      catalogRows.forEach(r => { const on = r.gid === gid; if (on) row = r; r.setAttribute?.('tabindex', on ? '0' : '-1'); r.classList?.toggle('is-active', on); });
      if (!key || !row) return;
      row.focus?.({ preventScroll: true }); revealRow(row);
      stopAutoPreview(); closeThumb();
      if (!autoPreview) return;
      const ticket = previewTicket;
      previewTimer = later(() => {
        previewTimer = null;
        if (ticket !== previewTicket || catalogCursor !== gid) return;
        catalogRows.find(r => r.gid === gid)?.thumb?.preview('auto', ticket);
      }, 180);
    }
    // 整格點擊：點到按鈕、連結、輸入框（含勾選框本身）不另外動作；拖選文字時不勾；停用時不勾（沿用勾選框的 disabled）。
    function catalogClick(e, row, box) {
      const target = e?.target;
      if (target?.closest?.('button, a, select, textarea')) { setCursor(row.gid); return; }
      setCursor(row.gid); row.focus?.({ preventScroll: true });
      if (target?.closest?.('input')) return;
      if (String(win.getSelection?.() ?? '')) return;
      if (!box.disabled) box.click();
    }
    function catalogKey(e, row, box) {
      if (e.target !== row || e.altKey || e.ctrlKey || e.metaKey) return;
      const i = catalogRows.indexOf(row), last = catalogRows.length - 1;
      const next = { ArrowDown: Math.min(i + 1, last), ArrowUp: Math.max(i - 1, 0), Home: 0, End: last }[e.key];
      if (next !== undefined) { e.preventDefault?.(); if (catalogRows[next] !== row) setCursor(catalogRows[next].gid, true); return; }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault?.();
      if (e.repeat || box.disabled) return;
      box.click();
    }
    function stopDetails() { detailTicket++; detailStops.forEach(f => f()); detailStops = []; detailRefresh = null; }
    function stopListeners() { watchSerial++; unsubs.forEach(f => f()); unsubs = []; stopDetails(); }
    function reset() {
      quiz = { enabled: false, exa: null, catalogFailed: false, states: new Map() };
      auto = { modes: new Map(), jobs: new Map(), jobsLoaded: false, beat: null, beatLoaded: false, unavailable: false, skip: false, answers: new Map(), picked: new Set() };
      nextFlow.stops.forEach(s => s.stop()); nextFlow = freshNext();
      presenceAt = 0;
      thumbObserver?.disconnect(); closeThumb(); stopAutoPreview(); catalogCursor = null; catalogRows = []; swallowClick = false;
      thumbCache.forEach(p => p.then(d => { if (d?.url) win.URL.revokeObjectURL(d.url); })); thumbCache.clear(); thumbNodes = [];
      clearEditor(); historyMore = null; expandEvents = null; dropGroup = null; showRecalled = false;
      generation++; stopListeners(); token = null; roster = []; selected = null; records = new Map();
      catalogs = new Map(); catalogLoads = new Map(); chapters = []; chapterKey = ''; draft = []; resolves = new Map(); pendingAssign = null;
      ready = false; busy = false; message = ''; error = ''; retry = null;
      checked.clear(); unlocked.clear(); templates = []; modal = null; batch = null; filter = 'all'; classFilter = ''; today = []; scheduleReason = ''; previewMode = false;
      scheduleLoaded = false; searchText = ''; composing = false; rosterTouched = false; checkedExpanded = false; renderQueued = false; studentResults = null;
      if (searchInput) searchInput.value = '';
    }
    function fail(action, text = '暫時無法讀寫影片任務，請檢查網路後再試一次。') {
      error = text; retry = action; render();
    }
    async function signOut() {
      if (dirty() && !confirm('有尚未儲存的修改，確定登出？')) return;
      reset(); render();
      win.google?.accounts.id.disableAutoSelect();
      authSerial = authSerial.catch(() => {}).then(async () => { if (sdk) await sdk.signOut(sdk.auth); });
      try { await authSerial; } catch (_) { fail(signOut, '登出尚未完成，請再試一次。'); }
    }
    async function load(idToken) {
      reset(); token = idToken; message = '正在確認老師身分…'; render();
      const gen = generation;
      try {
        const res = await (options.api || api)(idToken);
        if (gen !== generation) return;
        if (!res.ok) throw new Error('api');
        if (res.role !== 'teacher') {
          // An already-loaded teacher session must also be signed out on account change.
          authSerial = authSerial.catch(() => {}).then(async () => { if (sdk) await sdk.signOut(sdk.auth); });
          await authSerial;
          if (gen === generation) { message = '這個頁面只給老師使用'; render(); }
          return;
        }
        roster = res.students.filter(s => typeof s.videoId === 'string' && s.videoId && !s.videoId.includes('/'))
          .map(s => ({ name: s.name, className: s.className, videoId: s.videoId }));
        authSerial = authSerial.catch(() => {}).then(async () => {
          live(gen);
          if (!sdkPromise) sdkPromise = (options.firebase || firebase)().catch(e => { sdkPromise = null; throw e; });
          sdk = await sdkPromise; live(gen);
          await sdk.auth.authStateReady(); live(gen);
          const sub = (options.subFromToken || subFromToken)(idToken);
          if (sdk.auth.currentUser) {
            const r = await sdk.auth.currentUser.getIdTokenResult(); live(gen);
            if (r.claims.firebase?.identities?.['google.com']?.[0] !== sub) await sdk.signOut(sdk.auth);
          }
          live(gen);
          await sdk.signInWithCredential(sdk.auth, sdk.GoogleAuthProvider.credential(idToken)); live(gen);
          const access = await sdk.getDocFromServer(sdk.doc(sdk.db, 'access', sub)); live(gen);
          if (!access.exists() || access.data().teacher !== true) throw new Error('access');
        });
        await authSerial; live(gen);
        const index = await sdk.getDocFromServer(sdk.doc(sdk.db, 'catalog', '_index')); live(gen);
        if (!index.exists() || !Array.isArray(index.data().chapters)) throw new Error('catalog');
        chapters = index.data().chapters;
        ready = true; message = ''; watchStudents(); render();
        touchPresence(true);
        loadQuiz(gen);
        (options.api || api)(idToken, 'video.today').then(result => {
          if (gen !== generation) return;
          scheduleLoaded = true;
          today = Array.isArray(result.videoIds) ? result.videoIds : [];
          scheduleReason = result.reason || (!result.ok ? 'schedule_unavailable' : '');
          if (!scheduleReason && !rosterTouched) filter = 'today';
          render();
        }).catch(() => { if (gen === generation) { scheduleReason = 'schedule_unavailable'; render(); } });
        if (chapters.length) await chooseChapter(chapters[0].id);
      } catch (_) { if (gen === generation) fail(() => load(idToken), '目前無法使用影片指派，請再試一次。'); }
    }
    async function ensureCatalogs(items, gen = generation) {
      const keys = [...new Set(items.map(i => `${i.book}_${i.chapter}`))];
      await Promise.all(keys.map(async key => {
        if (catalogs.has(key)) return;
        if (!catalogLoads.has(key)) catalogLoads.set(key, (async () => {
          const d = await sdk.getDocFromServer(sdk.doc(sdk.db, 'catalog', key)); live(gen);
          if (!d.exists()) throw new Error('catalog');
          catalogs.set(key, d.data());
        })().catch(e => { if (gen === generation) catalogLoads.delete(key); throw e; }));
        await catalogLoads.get(key);
      }));
    }
    function watchStudents() {
      stopListeners();
      const gen = generation, watch = watchSerial;
      const valid = () => gen === generation && watch === watchSerial;
      unsubs.push(sdk.onSnapshot(sdk.collection(sdk.db, 'templates'), snap => { if (valid()) { templates = rows(snap); render(); } },
        () => { if (valid()) fail(() => watchStudents()); }));
      roster.forEach(st => {
        const old = records.get(st.videoId);
        const r = { ...st, summary: {}, summaryExists: false, groups: old?.groups || [], events: old?.events || [], loaded: new Set() }; records.set(st.videoId, r);
        const listen = (name, ref, update) => {
          unsubs.push(sdk.onSnapshot(ref, snap => {
            if (!valid()) return;
            update(snap); r.loaded.add(name); render();
          }, () => { if (valid()) fail(() => { watchStudents(); render(); }); }));
        };
        listen('summary', studentRef(st.videoId), s => { r.summaryExists = s.exists(); r.summary = r.summaryExists ? s.data() : {}; syncHeld(st.videoId); if (selected === st.videoId) detailRefresh?.(); });
      });
      watchAuto(valid);
      watchNextFlow(valid);
      if (selected && !multiple()) watchDetails(selected);
    }
    // 自動出卷：設定（每人一份）、全部工作（collection group，不加篩選＝不需要另建索引）、心跳。
    // 讀不到（規則未部署、網路）只關掉自動出卷的畫面，不讓整頁失敗。
    function watchAuto(valid) {
      const off = () => { if (valid()) { auto.unavailable = true; render(); } };
      roster.forEach(st => unsubs.push(sdk.onSnapshot(sdk.doc(collectionRef(st.videoId, 'settings'), 'autoVariant'), snap => {
        if (!valid()) return;
        auto.modes.set(st.videoId, snap.exists() && snap.data().mode === 'auto' ? 'auto' : 'manual'); render();
      }, off)));
      if (sdk.collectionGroup) unsubs.push(sdk.onSnapshot(sdk.collectionGroup(sdk.db, 'autoJobs'), snap => {
        if (!valid()) return;
        const jobs = new Map();
        snap.docs.forEach(d => {
          const parts = String(d.ref?.path || '').split('/');
          if (parts.length !== 4 || parts[0] !== 'students' || parts[2] !== 'autoJobs') return;
          if (!jobs.has(parts[1])) jobs.set(parts[1], []);
          jobs.get(parts[1]).push({ ...d.data(), id: d.id, sid: parts[1] });
        });
        auto.jobs = jobs; auto.jobsLoaded = true; render();
      }, off));
      unsubs.push(sdk.onSnapshot(sdk.doc(sdk.db, 'meta', 'autoWorker'), snap => {
        if (!valid()) return;
        auto.beat = snap.exists() ? snap.data() : null; auto.beatLoaded = true; render();
      }, off));
    }
    // 看完自動接下一組：每人一份開關（和 autoVariant 一樣整頁都在聽）；左欄標記另見 syncHeld。
    function watchNextFlow(valid) {
      nextFlow.valid = valid;
      unsubs.push(() => { nextFlow.stops.forEach(s => s.stop()); nextFlow.stops.clear(); nextFlow.held.clear(); });
      roster.forEach(st => unsubs.push(sdk.onSnapshot(sdk.doc(collectionRef(st.videoId, 'settings'), 'videoFlow'), snap => {
        if (!valid()) return;
        nextFlow.modes.set(st.videoId, snap.exists() && snap.data().autoNext === true);
        syncHeld(st.videoId); render();
      }, () => { if (valid()) { nextFlow.unavailable = true; render(); } })));
    }
    // 左欄「等開放」：開關關、摘要有目前組時，只監聽目前組那一份文件（每人最多一份，不掃全部組）。
    // 目前組換了就換聽、沒有目前組或開關打開就停掉；開始看過的目前組也聽（老師可以把看到一半的組鎖回去）。
    function syncHeld(sid) {
      const valid = nextFlow.valid, r = records.get(sid);
      if (previewMode || !valid || !valid() || !r || !nextFlow.modes.has(sid)) return;
      const id = logic.releaseCandidate(r.summary, nextFlow.modes.get(sid)), old = nextFlow.stops.get(sid);
      if (old?.id === id) return;
      old?.stop(); nextFlow.stops.delete(sid); nextFlow.held.delete(sid);
      if (!id) return;
      const entry = { id, stop: () => {} };
      nextFlow.stops.set(sid, entry);
      entry.stop = sdk.onSnapshot(sdk.doc(collectionRef(sid, 'groups'), id), snap => {
        if (!valid() || nextFlow.stops.get(sid) !== entry) return;
        const g = snap.exists() ? snap.data() : null;
        nextFlow.held.set(sid, !!g && g.status === 'assigned' && g.held === true); render();
      }, () => {});
    }
    const autoNextOf = sid => nextFlow.modes.get(sid) === true;
    const waitingRelease = sid => !autoNextOf(sid) && nextFlow.held.get(sid) === true;
    function watchDetails(sid) {
      stopDetails();
      if (previewMode || multiple()) return;
      const gen = generation, ticket = detailTicket, r = records.get(sid);
      const valid = () => gen === generation && ticket === detailTicket && selected === sid;
      let recent = [], local = [], asks = [], resolved = [], eventStop, autoLocated = false, cursor = null, exhausted = false, loadingHistory = false;
      let autoPages = 0, fillCompleted, eventKey = '';
      const history = new Map(), expandedEvents = new Map(), expandedStops = new Map();
      r.expanded = new Set(); r.completedLimit = 3; r.historyExhausted = false;
      const extra = new Map(), stops = new Map();
      detailStops.push(() => { eventStop?.(); stops.forEach(f => f()); expandedStops.forEach(f => f()); });
      const update = async (fill = true) => {
        if (!valid()) return;
        r.groups = [...new Map([...history.values(), ...recent, ...extra.values()].map(g => [g.id, g])).values()];
        r.events = [...new Map([...local, ...asks, ...resolved, ...[...expandedEvents.values()].flat()].map(e => [e.id, e])).values()];
        const wanted = new Set([...(r.summary.activeGroups || []).map(g => g.id), r.summary.lastAssignedGroupId,
          ...Object.values(r.summary.pendingAsks || {}).map(a => a.groupId)].filter(id => id && !recent.some(g => g.id === id)));
        stops.forEach((f, id) => { if (!wanted.has(id)) { f(); stops.delete(id); extra.delete(id); } });
        wanted.forEach(id => {
          if (stops.has(id)) return;
          stops.set(id, sdk.onSnapshot(sdk.doc(collectionRef(sid, 'groups'), id), snap => {
            if (!valid()) return;
            if (snap.exists()) extra.set(id, { ...snap.data(), id });
            update();
          }, failure));
        });
        try {
          await ensureCatalogs(r.groups.flatMap(g => g.items), gen);
          if (!valid()) return;
          const last = r.groups.find(g => g.id === r.summary.lastAssignedGroupId);
          if (last && !autoLocated) {
            autoLocated = true; const i = last.items.at(-1);
            await chooseChapter(`${i.book}_${i.chapter}`);
            if (!valid()) return;
            doc.getElementById('section-' + metadata(i)?.section)?.scrollIntoView?.({ block: 'start' });
          }
          render();
          // Wait until the summary is known: completion status depends on activeGroups.
          if (fill && r.summary?.version === 5 && r.loaded.has('events') && !loadingHistory && cursor && !exhausted && autoPages < 5 && completedCount() < r.completedLimit) fillCompleted();
        } catch (_) { if (valid()) fail(() => watchDetails(sid)); }
      };
      const failure = () => { if (valid()) fail(() => watchDetails(sid)); };
      // Completed groups may all sit outside the newest ten. Page backwards (10 per read,
      // at most 5 pages per trigger) until the requested number of completed groups is shown.
      const completedCount = () => state(r).groups.filter(g => g.status === 'assigned' && g.complete).length;
      fillCompleted = async () => {
        if (!valid() || loadingHistory) return;
        loadingHistory = true;
        try {
          while (valid() && cursor && !exhausted && autoPages < 5 && completedCount() < r.completedLimit) {
            autoPages++;
            const snap = await sdk.getDocsFromServer(sdk.query(collectionRef(sid, 'groups'), sdk.orderBy('seq', 'desc'), sdk.startAfter(cursor), sdk.limit(10)));
            if (!valid()) return;
            rows(snap).forEach(g => history.set(g.id, g)); cursor = snap.docs.at(-1) || cursor;
            exhausted = snap.docs.length < 10; r.historyExhausted = exhausted;
            r.groups = [...new Map([...history.values(), ...recent, ...extra.values()].map(g => [g.id, g])).values()];
          }
        } catch (_) { if (valid()) { loadingHistory = false; fail(() => { autoPages = 0; return fillCompleted(); }); return; } }
        finally { loadingHistory = false; }
        if (valid()) await update(false);
      };
      historyMore = async () => {
        if (!valid() || loadingHistory) return;
        r.completedLimit += 10; autoPages = 0;
        if (exhausted || !cursor || completedCount() >= r.completedLimit) { render(); return; }
        await fillCompleted();
      };
      // 刪除成功後把這組從翻頁載入的歷史與單組監聽清掉（最近十組的監聽會自己更新）。
      dropGroup = id => {
        if (!valid()) return;
        history.delete(id); extra.delete(id); expandedEvents.delete(id);
        expandedStops.get(id)?.(); expandedStops.delete(id);
        update(false);
      };
      expandEvents = group => {
        if (!valid() || expandedStops.has(group.id)) return;
        if (recent.some(g => g.id === group.id)) return; // Already in the ten-group events listener.
        expandedStops.set(group.id, sdk.onSnapshot(sdk.query(collectionRef(sid, 'events'), sdk.where('groupId', '==', group.id)), es => {
          if (!valid()) return;
          expandedEvents.set(group.id, rows(es)); update();
        }, failure));
        // Older pages are fetched on demand; watch an expanded document for edits/recall.
        if (!recent.some(g => g.id === group.id) && !extra.has(group.id)) {
          detailStops.push(sdk.onSnapshot(sdk.doc(collectionRef(sid, 'groups'), group.id), s => {
            if (!valid()) return;
            if (s.exists()) history.set(group.id, { ...s.data(), id: group.id }); else history.delete(group.id);
            update();
          }, failure));
        }
      };
      // Summary changes may add an old active/pending group outside the history window.
      detailRefresh = update;
      for (const [kind, filters] of [['ask', [sdk.where('type', '==', 'report'), sdk.where('result', '==', 'ask')]], ['resolve', [sdk.where('type', '==', 'resolve')]]]) {
        detailStops.push(sdk.onSnapshot(sdk.query(collectionRef(sid, 'events'), ...filters), snap => {
          if (!valid()) return;
          if (kind === 'ask') asks = rows(snap); else resolved = rows(snap); update();
        }, failure));
      }
      detailStops.push(sdk.onSnapshot(sdk.query(collectionRef(sid, 'groups'), sdk.orderBy('seq', 'desc'), sdk.limit(10)), snap => {
        if (!valid()) return;
        recent = rows(snap); r.loaded.add('groups');
        if (!history.size) { cursor = snap.docs.at(-1); exhausted = snap.docs.length < 10; r.historyExhausted = exhausted; }
        const ids = recent.map(g => g.id);
        const key = JSON.stringify([...ids].sort());
        if (key === eventKey) { update(); return; }
        eventKey = key; eventStop?.(); eventStop = null; local = []; r.loaded.delete('events');
        if (ids.length) eventStop = sdk.onSnapshot(sdk.query(collectionRef(sid, 'events'), sdk.where('groupId', 'in', ids)), es => {
          if (!valid() || key !== eventKey) return;
          local = rows(es); r.loaded.add('events'); update();
        }, failure);
        else r.loaded.add('events');
        update();
      }, failure));
    }
    let chapterTicket = 0;
    async function chooseChapter(key) {
      const gen = generation, ticket = ++chapterTicket;
      chapterKey = key; render();
      const chapter = chapters.find(c => c.id === key);
      if (!chapter) return;
      try { await ensureCatalogs([chapter], gen); if (gen === generation && ticket === chapterTicket) render(); }
      catch (_) { if (gen === generation && ticket === chapterTicket) fail(() => chooseChapter(key)); }
    }
    function select(sid) {
      if (busy || pendingAssign || pendingEdit || batch || [...resolves.values()].some(o => !o.finished)) return;
      if (sid === selected) return;
      if (!discard()) return;
      stopAutoPreview(); if (thumbPopup?.kind === 'auto') closeThumb();
      selected = sid; clearEditor(); message = ''; checked.clear(); unlocked.clear(); auto.skip = false; watchDetails(sid); render();
    }
    function toggle(item, checked) {
      if (!selected || busy || pendingAssign || pendingEdit || batch) return;
      if (!editing && checked && !multiple() && marksFor(rec(), item.gid).understood && !unlocked.has(item.gid)) return;
      const locked = editing && editProgress().find(i => i.gid === item.gid)?.done;
      if (!checked && locked) { message = '已有回報紀錄，不能移除。'; render(); return; }
      if (checked && !draft.some(i => i.gid === item.gid)) {
        if (draft.length >= 50) { message = '一組最多 50 個積木。'; render(); return; }
        draft = logic.insertGroupItem(draft, item, insertBefore);
      } else if (!checked) draft = draft.filter(i => i.gid !== item.gid);
      render();
    }
    function move(index, delta) {
      if (busy || pendingAssign || pendingEdit || batch || !draft[index + delta]) return;
      const next = [...draft]; [next[index], next[index + delta]] = [next[index + delta], next[index]];
      if (!canEdit(next)) return;
      draft = next; render();
    }
    // 拖移排序：把第 from 張卡片放到第 target 張的上方或下方（after）。
    function moved(from, target, after = false) {
      if (!Number.isInteger(from) || !draft[from] || !draft[target]) return null;
      let to = target + (after ? 1 : 0); if (from < to) to--;
      if (from === to) return null;
      const next = [...draft], [item] = next.splice(from, 1); next.splice(to, 0, item);
      return next;
    }
    function moveTo(from, target, after = false) {
      if (busy || pendingAssign || pendingEdit || batch) return;
      const next = moved(from, target, after);
      if (!next || !canEdit(next)) return;
      draft = next; render();
    }
    // 卡片右側三點選單：一次只開一個，點選項目或點外面就收起。
    function toggleMenu(gid) { menuGid = menuGid === gid ? null : gid; render(); }
    function closeMenu() { if (menuGid === null) return; menuGid = null; render(); }
    const lowerHalf = (e, li) => { const r = li.getBoundingClientRect?.(); return !!r && e.clientY > r.top + r.height / 2; };
    function dropMark(li, after) {
      doc.querySelectorAll?.('.drop-before, .drop-after').forEach(n => n.classList.remove('drop-before', 'drop-after'));
      if (li) li.classList?.add(after ? 'drop-after' : 'drop-before');
    }
    // 拖到欄位上下邊緣時自動捲動；上下各留出固定的橫幅與按鈕列。
    function dragScroll(e) {
      const column = doc.getElementById('selected-column'), r = column?.getBoundingClientRect?.();
      if ((dragFrom === null && !groupDrag) || !r) return;
      const zone = Math.min(120, r.height / 3), top = e.clientY - r.top, bottom = r.bottom - e.clientY;
      if (top < zone) column.scrollTop -= Math.ceil((zone - Math.max(top, 0)) / zone * 36);
      else if (bottom < zone) column.scrollTop += Math.ceil((zone - Math.max(bottom, 0)) / zone * 36);
    }
    // 依講義順序排序。已回報的積木位置固定，只排它前後各段，不會越過它。
    function sortDraft() {
      if (busy || pendingAssign || pendingEdit || batch || draft.length < 2) return;
      const fixed = new Set(editProgress().filter(i => i.done).map(i => i.gid));
      const key = i => {
        const id = `${i.book}_${i.chapter}`, c = chapters.findIndex(x => x.id === id), n = catalogs.get(id)?.items.findIndex(x => x.gid === i.gid) ?? -1;
        return [c < 0 ? 1e9 : c, n < 0 ? 1e9 : n, i.gid];
      };
      const order = (a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
      const next = []; let part = [];
      for (const i of draft) { if (fixed.has(i.gid)) { next.push(...part.sort(order), i); part = []; } else part.push(i); }
      next.push(...part.sort(order));
      if (next.every((i, n) => i.gid === draft[n].gid)) { message = '已經是講義順序。'; render(); return; }
      if (!canEdit(next)) return;
      draft = next; message = fixed.size ? '已依講義順序排序；已有回報紀錄的積木位置不變。' : '已依講義順序排序。'; render();
    }
    function endDrag() {
      doc.removeEventListener?.('dragover', dragScroll);
      dropMark(null); dragFrom = null;
      if (renderQueued) { renderQueued = false; render(); }
    }
    function endGroupDrag() {
      doc.removeEventListener?.('dragover', dragScroll);
      dropMark(null); groupDrag = null;
      if (renderQueued) { renderQueued = false; render(); }
    }
    async function transactionGroups(tx, sid) {
      // Web SDK transactions accept document refs, not queries. Read the summary first,
      // query on every attempt, then register each document as a transaction read.
      // Every assignment also writes that summary: a concurrent insert forces a retry.
      const snap = await sdk.getDocsFromServer(collectionRef(sid, 'groups'));
      return Promise.all(snap.docs.map(async d => {
        const s = await tx.get(sdk.doc(collectionRef(sid, 'groups'), d.id));
        if (!s.exists()) throw new Error('group disappeared');
        return { ...s.data(), id: d.id };
      }));
    }
    // 任務組拖曳排序：下界＝seq 嚴格小於目標的最近一組，不分狀態（已完成、已收回也算，避免和夾在中間的組同號），
    // 跳過被拖的組本身（所以 limit 2）。查不到回傳 null（呼叫端用 目標 seq−1）。
    // 交易不收查詢：每次嘗試都重查一次，再用 tx.get 登記那份文件；併發的寫入都會改摘要，衝突時整個重試、重查下界。
    async function lowerGroupSeq(tx, sid, seq, skipId) {
      const snap = await sdk.getDocsFromServer(sdk.query(collectionRef(sid, 'groups'), sdk.where('seq', '<', seq), sdk.orderBy('seq', 'desc'), sdk.limit(2)));
      const d = snap.docs.find(d => d.id !== skipId);
      if (!d) return null;
      const s = await tx.get(sdk.doc(collectionRef(sid, 'groups'), d.id));
      if (!s.exists() || typeof s.data().seq !== 'number' || !(s.data().seq < seq)) throw new Error('lower group changed');
      return s.data().seq;
    }
    // 排隊與進行中的組（依摘要順序）：有任何一組文件還沒載入時回傳 null（不給拖）。
    function queueGroups(r = rec()) {
      if (!r || r.summary?.version !== 5) return null;
      const groups = logic.orderGroups(r.summary.activeGroups || []).map(a => r.groups?.find(g => g.id === a.id && g.items?.length));
      return groups.every(Boolean) ? groups : null;
    }
    async function readSummary(tx, sid) {
      const snap = await tx.get(studentRef(sid));
      if (snap.exists() && snap.data().version === 5) return snap.data();
      // Only new students can be initialized here. Existing histories must be migrated offline.
      const groups = await transactionGroups(tx, sid);
      if (groups.length) throw new Error('migration required');
      return logic.summaryFrom([], [], snap.exists() ? snap.data() : { createdAt: sdk.serverTimestamp() });
    }
    function cancelDialog() {
      if (modal?.type === 'batch' && batch?.every(o => ['pending', 'skipped'].includes(o.result))) batch = null;
      modal = null; render();
      doc.getElementById('assign-button')?.focus?.();
    }
    function checkStudent(sid, value) {
      rosterTouched = true;
      if (busy || pendingAssign || pendingEdit || batch) return;
      if (editing) { if (!discard()) return; clearEditor(); }
      if (value) checked.add(sid); else checked.delete(sid);
      if (!selected) selected = sid;
      if (checked.size === 1) { selected = [...checked][0]; unlocked.clear(); }
      if (multiple()) stopDetails(); else if (selected) watchDetails(selected);
      render();
    }
    async function assign(mode) {
      if (editing || busy || batch || !selected || !draft.length || draft.length > 50) return;
      if (!pendingAssign && multiple()) { await prepareBatch(); return; }
      if (!pendingAssign && !mode && logic.summaryStatus(rec().summary).current) {
        const current = logic.summaryStatus(rec().summary).current;
        modal = { type: 'assignment', currentId: current.id, remaining: current.gids.length - current.doneGids.length };
        render(); return;
      }
      if (!pendingAssign) pendingAssign = { sid: selected, items: draft.map(i => ({ ...i })),
        unlockedGids: [...unlocked],
        mode: mode || 'append', currentId: modal?.currentId || logic.summaryStatus(rec().summary).current?.id || null,
        ref: sdk.doc(collectionRef(selected, 'groups')), auto: wantsAuto(selected) };
      const op = pendingAssign, gen = generation;
      modal = null;
      busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const result = await writeAssignment(op, gen);
        if (gen !== generation) return;
        pendingAssign = null; draft = []; unlocked.clear(); auto.skip = false;
        message = `已指派新的一組，共 ${result.items.length} 個積木。${op.autoQueued ? '幾分鐘內會自動出類題並存成 Classroom 草稿。' : ''}`
          + (result.held === true && !autoNextOf(op.sid) ? '這組排在後面，學生看完目前這組後要按「開放這組」才能看。' : '');
      } catch (e) {
        if (gen !== generation) return;
        if (e.missingItem) {
          pendingAssign = null;
          message = `${place(e.missingItem)}・${label(e.missingItem)}（積木 ${e.missingItem.gid}）缺少影片，整組尚未指派。請移除這個積木，或補齊影片後再按指派。`;
        } else if (e.changed) {
          pendingAssign = null;
          message = '目前組或已懂狀態已變動，請重新確認指派方式與積木鎖定。';
        } else fail(() => assign());
      } finally { if (gen === generation) { busy = false; render(); } }
    }
    async function writeAssignment(op, gen) {
      return sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const existing = await tx.get(op.ref);
          if (existing.exists()) return existing.data();
          let summary = await readSummary(tx, op.sid);
          const current = logic.summaryStatus(summary).current;
          if (op.mode !== 'append' && current?.id !== op.currentId) { const e = new Error('changed'); e.changed = true; throw e; }
          let oldRef, old;
          if (op.mode === 'replace' && current) {
            oldRef = sdk.doc(collectionRef(op.sid, 'groups'), current.id); old = await tx.get(oldRef);
            if (!old.exists() || old.data().status !== 'assigned') throw new Error('group missing');
          }
          // Recheck multi-person skip decisions under the summary lock. If a report changed
          // the confirmation list, show a fresh list before writing that student's group.
          if (op.batch && JSON.stringify(summary.understoodGids) !== op.understoodKey) {
            const e = new Error('understanding changed'); e.changed = true; throw e;
          }
          if (!op.batch && op.items.some(i => summary.understoodGids.includes(i.gid) && !op.unlockedGids.includes(i.gid))) {
            const e = new Error('understanding changed'); e.changed = true; throw e;
          }
          const maps = new Map();
          for (const item of op.items) {
            const key = `${item.book}_${item.chapter}`;
            if (!maps.has(key)) {
              const d = await tx.get(sdk.doc(sdk.db, 'videos', key));
              maps.set(key, d.exists() ? d.data().map || {} : {});
            }
          }
          const items = op.items.map(i => {
            const youtubeId = maps.get(`${i.book}_${i.chapter}`)[String(i.gid)];
            if (typeof youtubeId !== 'string' || !youtubeId.trim()) {
              const e = new Error('missing video'); e.missingItem = i; throw e;
            }
            return storedItem(i, youtubeId);
          });
          // 自動出卷：畫面上是「自動」且這次沒取消勾選，還要在交易裡再確認設定仍是自動，才同時排一筆工作。
          op.autoQueued = false;
          if (op.auto) {
            const setting = await tx.get(sdk.doc(collectionRef(op.sid, 'settings'), 'autoVariant'));
            op.autoQueued = setting.exists() && setting.data().mode === 'auto';
          }
          live(gen);
          // 看完自動接下一組：學生還有沒看完的組、這組排在後面（預排）才寫 held；學生開關開時規則與學生頁都忽略它。
          op.held = logic.assignHeld(summary, op.mode);
          const group = { seq: logic.assignmentSeq(summary, op.mode), status: 'assigned', items,
            gids: items.map(i => i.gid), createdAt: sdk.serverTimestamp(), ...(op.held ? { held: true } : {}) };
          if (oldRef) {
            tx.update(oldRef, { status: 'recalled' });
            summary = { ...summary, activeGroups: summary.activeGroups.filter(g => g.id !== current.id),
              doneCount: Math.max(0, summary.doneCount - current.doneGids.length) };
          }
          tx.set(studentRef(op.sid), logic.assignedSummary(summary, { ...group, id: op.ref.id }));
          tx.set(op.ref, group);
          // 工作 ID＝任務組 ID（一組只有一筆）；狀態、認領等之後由 MSI 常駐程式寫。
          if (op.autoQueued) tx.set(sdk.doc(collectionRef(op.sid, 'autoJobs'), op.ref.id),
            { version: 1, state: 'queued', gids: group.gids, createdAt: sdk.serverTimestamp() });
          return group;
        });
    }
    async function prepareBatch() {
      if (busy || batch) return;
      const gen = generation; busy = true; render();
      try {
        const targets = await Promise.all([...checked].map(async sid => {
          const snap = previewMode ? { exists: () => true, data: () => records.get(sid).summary } : await sdk.getDocFromServer(studentRef(sid));
          live(gen); if (snap.exists() && snap.data().version !== 5) throw new Error('summary not ready');
          return { sid, name: records.get(sid).name, understoodGids: snap.exists() ? snap.data().understoodGids : [] };
        }));
        batch = logic.batchPlan(targets, draft).map(s => ({ ...s, mode: 'append', batch: true, auto: wantsAuto(s.sid),
          understoodKey: JSON.stringify(s.understoodGids), ref: sdk.doc(collectionRef(s.sid, 'groups')), result: s.items.length ? 'pending' : 'skipped' }));
        modal = { type: 'batch' };
      } catch (_) { if (gen === generation) fail(prepareBatch); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    async function sendBatch() {
      if (busy || !batch) return;
      const gen = generation; modal = null; busy = true; render();
      for (const op of batch.filter(o => ['pending', 'failed'].includes(o.result))) {
        try {
          if (win.navigator.onLine === false) throw new Error('offline');
          await writeAssignment(op, gen); live(gen); op.result = 'success';
        } catch (e) { if (gen !== generation) return; op.result = 'failed'; op.changed = !!e.changed; }
      }
      if (gen !== generation) return;
      busy = false;
      message = batch.map(o => `${o.name}：${o.result === 'success' ? '成功' : o.result === 'skipped' ? '沒有剩餘積木，未建組' : '失敗'}`).join('；');
      const queued = batch.filter(o => o.result === 'success' && o.autoQueued).length;
      if (queued) message += `。${queued} 位會自動出類題並存成 Classroom 草稿`;
      if (batch.every(o => o.result !== 'failed')) { draft = []; batch = null; auto.skip = false; }
      render();
    }
    async function resolve(ask) {
      if (busy || !selected || rec()?.loaded.size !== 3) return;
      const key = selected + ':' + ask.id;
      let op = resolves.get(key);
      if (op?.finished) return;
      if (!op) { op = { sid: selected, ask, ref: sdk.doc(collectionRef(selected, 'events')) }; resolves.set(key, op); }
      const gen = generation;
      busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const summary = await tx.get(studentRef(op.sid)), existing = await tx.get(op.ref);
          if (existing.exists()) return;
          if (!summary.exists()) throw new Error('summary missing');
          const snap = await sdk.getDocsFromServer(sdk.query(collectionRef(op.sid, 'events'), sdk.where('gid', '==', ask.gid)));
          const events = await Promise.all(snap.docs.map(async d => {
            const s = await tx.get(sdk.doc(collectionRef(op.sid, 'events'), d.id));
            return { ...s.data(), id: d.id };
          }));
          // Do not accidentally close a newer question after a delayed retry.
          const s = summary.data();
          if (s.version !== 5 || s.pendingAsks[ask.gid]?.id !== ask.id) return;
          const latest = events.filter(e => e.type === 'resolve' || (e.type === 'report' && e.result !== 'again'))
            .sort((a, b) => logic.millis(b.at) - logic.millis(a.at) || b.id.localeCompare(a.id))[0];
          if (latest?.id !== ask.id) return;
          const event = { gid: ask.gid, groupId: ask.groupId, type: 'resolve', by: 'teacher' };
          live(gen);
          tx.set(op.ref, { ...event, at: sdk.serverTimestamp() });
          const pendingAsks = { ...s.pendingAsks }; delete pendingAsks[ask.gid];
          tx.update(studentRef(op.sid), { pendingAsks, askCount: Math.min(1000, Object.keys(pendingAsks).length) });
        });
        if (gen === generation) { op.finished = true; message = '已解決，學生待問清單會自動更新。'; }
      } catch (_) { if (gen === generation) fail(() => resolve(ask)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function editProgress() {
      if (!editing || !rec()) return [];
      const group = rec().groups.find(g => g.id === editing.id) || editing.group;
      return logic.groupEditProgress(group, rec().events, rec().summary);
    }
    function canEdit(items, announce = true) {
      if (!editing) return true;
      const result = logic.validateGroupEdit(editing.group, items, editProgress().filter(i => i.done).map(i => i.gid));
      if (!result.valid && announce) { message = result.gid ? `${label({ gid: result.gid })}已有回報紀錄，位置固定且不能移除。` : '一組須有 1～50 個不重複積木。'; render(); }
      return result.valid;
    }
    function beginEdit(group) {
      if (busy || pendingAssign || pendingEdit || batch || multiple() || group.status !== 'assigned') return;
      if (editing?.id === group.id || !discard()) return;
      group = rec().groups.find(g => g.id === group.id) || group;
      editing = { id: group.id, group, key: JSON.stringify(group.items.map(i => i.gid)) };
      draft = group.items.map(i => ({ ...metadata(i), ...i })); insertBefore = null;
      message = ''; expandEvents?.(group); render();
    }
    function endEdit() {
      if (busy || pendingEdit || !discard()) return;
      clearEditor(); render();
    }
    async function saveGroup() {
      if (busy || !editing || multiple()) return;
      // A retry reuses the fixed receipt first; the transaction revalidates the draft itself.
      if (!pendingEdit && !canEdit(draft)) return;
      if (!pendingEdit) {
        const progress = { ...editing.group, items: editProgress() };
        if (logic.reopensGroup(progress, draft) && !confirm('這組會變回未完成，學生需要回來補看。確定儲存？')) return;
        pendingEdit = { sid: selected, groupId: editing.id, items: draft.map(i => ({ ...i })),
          base: editing.group, receipt: sdk.doc(collectionRef(selected, 'groupEdits')) };
      }
      const op = pendingEdit, gen = generation; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const receipt = await tx.get(op.receipt);
          if (receipt.exists()) return;
          const summary = await readSummary(tx, op.sid), ref = sdk.doc(collectionRef(op.sid, 'groups'), op.groupId), snap = await tx.get(ref);
          if (!snap.exists() || snap.data().status !== 'assigned') throw Object.assign(new Error('changed'), { changed: true });
          const group = { ...snap.data(), id: op.groupId };
          // Compare only group content. A concurrent report is checked below under
          // the summary lock, while another teacher's edit requires a fresh draft.
          if (JSON.stringify(group.items) !== JSON.stringify(op.base.items)) throw Object.assign(new Error('changed'), { changed: true });
          const seen = await sdk.getDocsFromServer(sdk.query(collectionRef(op.sid, 'events'), sdk.where('groupId', '==', op.groupId)));
          const events = await Promise.all(seen.docs.map(async d => {
            const e = await tx.get(sdk.doc(collectionRef(op.sid, 'events'), d.id));
            return { ...e.data(), id: d.id };
          }));
          const progress = logic.groupEditProgress(group, events, summary), done = progress.filter(i => i.done).map(i => i.gid);
          const check = logic.validateGroupEdit(group, op.items, done);
          if (!check.valid) throw Object.assign(new Error('reported'), { reportedGid: check.gid, changed: true });
          // 讀這組所有積木（含既有的）所在冊章的 videos，每個冊章只讀一次；
          // 既有積木改用最新影片 ID（老師重傳影片換了 ID 時跟著更新），map 沒有才沿用舊 ID。
          const maps = new Map();
          for (const i of op.items) {
            const key = `${i.book}_${i.chapter}`;
            if (!maps.has(key)) { const s = await tx.get(sdk.doc(sdk.db, 'videos', key)); maps.set(key, s.exists() ? s.data().map || {} : {}); }
          }
          const items = op.items.map(i => {
            const old = group.items.find(old => old.gid === i.gid);
            const latest = maps.get(`${i.book}_${i.chapter}`)?.[i.gid];
            const youtubeId = typeof latest === 'string' && latest.trim() ? latest : old?.youtubeId;
            if (typeof youtubeId !== 'string' || !youtubeId.trim()) throw Object.assign(new Error('missing video'), { missingItem: i });
            return storedItem(i, youtubeId, old);
          });
          const active = summary.activeGroups.find(g => g.id === group.id);
          const next = logic.editedGroupSummary(summary, group, items, done, !!active?.started || events.length > 0);
          live(gen);
          tx.update(ref, { items, gids: items.map(i => i.gid) });
          tx.set(studentRef(op.sid), next);
          tx.set(op.receipt, { groupId: op.groupId, at: sdk.serverTimestamp() });
        });
        live(gen); clearEditor(); message = '這組已儲存，學生頁會即時更新。';
      } catch (e) {
        if (gen !== generation) return;
        if (e.changed) {
          pendingEdit = null;
          const latest = rec().groups.find(g => g.id === op.groupId);
          if (latest) editing.group = latest;
          message = e.reportedGid !== undefined ? `${label(op.items.find(i => i.gid === e.reportedGid) || op.base.items.find(i => i.gid === e.reportedGid))}剛被回報，請重新確認位置與移除操作。` : '這組已被修改或收回，請重新確認。';
        } else if (e.missingItem) { pendingEdit = null; message = `${place(e.missingItem)}・${label(e.missingItem)}缺少影片，整組未儲存。`; }
        else fail(saveGroup);
      } finally { if (gen === generation) { busy = false; render(); } }
    }
    async function changeGroup(group, action, index, delta) {
      if (action !== 'recall') {
        if (!editing) beginEdit(group);
        if (editing?.id !== group.id) return;
        if (action === 'move') move(index, delta);
        if (action === 'remove') toggle(draft[index], false);
        return;
      }
      if (busy || multiple() || pendingEdit || !confirm(`確定收回${groupName(group)}？`)) return;
      const gen = generation, sid = selected; busy = true; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const summary = await readSummary(tx, sid), ref = sdk.doc(collectionRef(sid, 'groups'), group.id), snap = await tx.get(ref);
          if (!snap.exists()) throw new Error('changed');
          if (snap.data().status === 'recalled') return;
          const active = summary.activeGroups.find(g => g.id === group.id);
          live(gen); tx.update(ref, { status: 'recalled' });
          tx.set(studentRef(sid), { ...summary, activeGroups: summary.activeGroups.filter(g => g.id !== group.id),
            doneCount: Math.max(0, summary.doneCount - (active ? active.doneGids.length : snap.data().items.length)) });
        });
        if (gen === generation) { if (editing?.id === group.id) clearEditor(); message = '任務組已收回。'; }
      } catch (_) { if (gen === generation) fail(() => changeGroup(group, 'recall')); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    // 刪除已收回的組（派錯重派用）。只限學生完全沒點過（沒有任何事件）且沒出過類題卷的組；
    // 規則只准刪已收回的組。學生事件只能寫進 status 為 assigned 的組（規則 assignedEvent），
    // 收回後不會再多，所以在交易裡先查事件再刪不會漏。摘要只有 lastAssignedGroupId 可能指向它
    // （收回時已移出 activeGroups）；指到它就改指最近建立的另一組，沒有就 null。seq 範圍不動。
    const DELETE_BLOCKED = { seen: '學生點過這組，要保留觀看紀錄，不能刪除。', practice: '這組已經出過類題卷，不能刪除。' };
    async function deleteGroup(group, confirmed = false) {
      if (busy || multiple() || pendingEdit || group.status !== 'recalled') return;
      if (!confirmed && !confirm(`確定刪除${groupName(group)}？刪除後無法復原，只能從每天 21:00 的本機備份救回。`)) return;
      const gen = generation, sid = selected, r = rec(); busy = true; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const result = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const summary = await readSummary(tx, sid), ref = sdk.doc(collectionRef(sid, 'groups'), group.id), snap = await tx.get(ref);
          if (!snap.exists()) return 'gone';
          const data = snap.data();
          if (data.status !== 'recalled') return 'changed';
          if (data.practice?.papers?.length) return 'practice';
          const seen = await sdk.getDocsFromServer(sdk.query(collectionRef(sid, 'events'), sdk.where('groupId', '==', group.id), sdk.limit(1)));
          if (seen.docs.length) return 'seen';
          let last;
          if (summary.lastAssignedGroupId === group.id) {
            const recent = await sdk.getDocsFromServer(sdk.query(collectionRef(sid, 'groups'), sdk.orderBy('createdAt', 'desc'), sdk.limit(2)));
            last = recent.docs.find(d => d.id !== group.id)?.id || null;
          }
          live(gen);
          tx.delete(ref);
          if (last !== undefined) tx.set(studentRef(sid), { ...summary, lastAssignedGroupId: last });
          return 'deleted';
        });
        if (gen !== generation) return;
        if (result === 'seen' || result === 'practice') { (r.undeletable = r.undeletable || new Map()).set(group.id, result); message = DELETE_BLOCKED[result]; }
        else if (result === 'changed') message = '這組狀態已改變，請重新確認。';
        else { r.expanded?.delete(group.id); dropGroup?.(group.id); message = result === 'gone' ? '這組已經刪除。' : '已刪除這組。'; }
      } catch (_) { if (gen === generation) fail(() => deleteGroup(group, true)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function nameDialog(type, template) {
      modal = { type, template, name: template?.name || `第 ${metadata(draft[0])?.section || draft[0]?.section || 1} 節任務` }; render();
    }
    async function saveTemplate() {
      if (busy || !modal || !draft.length && modal.type === 'saveTemplate') return;
      const op = modal, gen = generation, name = op.name.trim();
      if (!name || name.length > 40) { message = '模板名稱需為 1～40 字。'; render(); return; }
      const first = draft[0], collection = sdk.collection(sdk.db, 'templates');
      const ref = op.ref || (op.ref = op.template ? sdk.doc(collection, op.template.id) : sdk.doc(collection));
      busy = true;
      try {
        await sdk.runTransaction(sdk.db, async tx => {
          const old = await tx.get(ref); live(gen);
          if (op.type === 'renameTemplate') {
            if (!old.exists()) throw new Error('missing');
            tx.update(ref, { name, updatedAt: sdk.serverTimestamp() });
          } else tx.set(ref, { name, book: first.book, chapter: first.chapter, section: metadata(first)?.section || first.section,
            gids: draft.map(i => i.gid), createdAt: sdk.serverTimestamp(), updatedAt: sdk.serverTimestamp() });
        });
        if (gen === generation) { modal = null; message = '模板已儲存。'; }
      } catch (_) { if (gen === generation) fail(saveTemplate); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    async function deleteTemplate(t) {
      if (busy) return;
      if (!(options.confirm || win.confirm.bind(win))(`確定刪除模板「${t.name}」？`)) return;
      const gen = generation;
      try { await sdk.deleteDoc(sdk.doc(sdk.db, 'templates', t.id)); live(gen); message = '模板已刪除。'; render(); }
      catch (_) { if (gen === generation) fail(() => deleteTemplate(t)); }
    }
    function addItems(items) {
      let skipped = 0;
      for (const i of items) {
        if (!editing && !multiple() && marksFor(rec(), i.gid).understood && !unlocked.has(i.gid)) { skipped++; continue; }
        draft = logic.insertGroupItem(draft, i, insertBefore);
      }
      message = `已加入編輯區${skipped ? `，略過 ${skipped} 個已懂積木` : ''}。`; render();
    }
    async function applyTemplate(t) {
      if (!selected || busy || pendingAssign || batch) return;
      const gen = generation;
      try {
        // Templates may span sections/chapters; locate gids using the chapter index.
        await ensureCatalogs(chapters, gen);
        const all = [...catalogs.values()].flatMap(c => c.items.map(i => ({ ...i, book: c.book, chapter: c.chapter })));
        addItems(t.gids.map(gid => all.find(i => i.gid === gid)).filter(Boolean));
        const missing = t.gids.filter(gid => !all.some(i => i.gid === gid));
        if (missing.length) { message += ` ${missing.length} 個積木已不在目錄。`; render(); }
      } catch (_) { if (gen === generation) fail(() => applyTemplate(t)); }
    }
    async function continueLast() {
      if (!selected || multiple() || busy || pendingAssign || batch) return;
      const r = rec(), last = r.groups.find(g => g.id === r.summary.lastAssignedGroupId);
      if (r.summary.lastAssignedGroupId && !last) { message = '正在讀取上一組，請稍候再接續。'; render(); return; }
      const tail = last?.items.at(-1), chapter = tail || chapters.find(c => c.id === chapterKey);
      if (!chapter) return;
      const gen = generation;
      try {
        await ensureCatalogs([chapter], gen);
        const c = catalogs.get(`${chapter.book}_${chapter.chapter}`);
        addItems(logic.continuation(c.items.map(i => ({ ...i, book: c.book, chapter: c.chapter })), last,
          (r.summary.understoodGids || []).filter(gid => !unlocked.has(gid))));
      } catch (_) { if (gen === generation) fail(continueLast); }
    }
    function viewing(i, d) {
      const aggregate = rec()?.summary.viewing?.[i.gid];
      const e = aggregate?.reportId ? aggregate : i.terminal;
      if (!e) return '－';
      const seconds = metadata(i)?.duration_s;
      return `花費 ${duration(e.spentSec || 0)}・影片 ${Number.isFinite(seconds) ? duration(seconds) : '－'}・播放 ${duration(e.playedSec || 0)}`
        + (e.rate !== 1 ? `・${e.rate} 倍速` : '') + `・再看 ${aggregate?.againCount ?? d.againCount[i.gid] ?? 0} 次`
        + (logic.shortPlayback(e, seconds) ? '・播放較短' : '');
    }
    function groupPanel(title, group, d) {
      return el('section', { class: 'group-card' }, el('h3', { text: title }),
        !group ? el('p', { class: 'muted', text: '目前沒有' }) : el('ol', { class: 'report-list' }, group.items.map(i => {
          const pending = d.pending.find(e => e.gid === i.gid);
          const text = i.report?.result === 'ok' ? '看懂' : i.report?.result === 'ask' ? (pending ? '待問' : '已解決')
            : i.report?.result === 'again' ? '再看一次' : i.done ? (pending ? '待問' : '已回報') : '未回報';
          return el('li', null, el('div', null, el('strong', { text: label(i) }), el('small', { text: place(i) }), el('small', { class: 'viewing', text: viewing(i, d) })),
            el('span', { class: pending ? 'badge ask' : 'badge', text }), pending ? button('已解決', () => resolve(pending), { 'aria-label': `已解決 ${label(i)} ${title}` }) : null);
        })), group ? button('收回整組', () => changeGroup(group, 'recall')) : null);
    }
    function matchingStudents() {
      const query = searchText.trim(), now = (options.now || Date.now)();
      const priority = r => r.summaryExists === false || logic.summaryStatus(r.summary, now).waiting || waitingRelease(r.videoId);
      return roster.map(s => records.get(s.videoId)).filter(Boolean)
        .filter(r => (filter !== 'today' || today.includes(r.videoId))
          && (!classFilter || r.className === classFilter) && (!query || r.name.includes(query)))
        .sort((a, b) => Number(priority(b)) - Number(priority(a))
          || (a.className < b.className ? 1 : a.className > b.className ? -1 : 0)
          || a.name.localeCompare(b.name, 'zh-Hant'));
    }
    function renderStudents() {
      if (!studentResults) return;
      const students = matchingStudents(), visible = new Set(students.map(r => r.videoId));
      const hidden = [...checked].filter(sid => !visible.has(sid)).length;
      const locked = busy || !!pendingAssign || !!pendingEdit || !!batch;
      const todayEmpty = filter === 'today' && !roster.some(r => today.includes(r.videoId));
      studentResults.replaceChildren(...[
        el('p', { class: 'student-count', text: `顯示 ${students.length} / ${roster.length} 位` }),
        checked.size ? el('div', { class: 'checked-summary' },
          button(`已勾 ${checked.size} 人` + (hidden ? `，其中 ${hidden} 人不在目前清單` : ''), () => {
            checkedExpanded = !checkedExpanded; renderStudents();
          }, { 'aria-expanded': checkedExpanded, disabled: false }),
          checkedExpanded ? el('ul', null, [...checked].map(sid => {
            const r = records.get(sid);
            return el('li', null, el('span', { text: `${r.name}（${r.className}）` }),
              button('取消', () => checkStudent(sid, false), { disabled: locked, 'aria-label': `取消勾選 ${r.name}` }));
          })) : null,
          button('全部取消', () => { [...checked].forEach(sid => checkStudent(sid, false)); }, { disabled: locked })) : null,
        el('div', { class: 'student-list' }, students.map(r => {
          const d = logic.summaryStatus(r.summary, (options.now || Date.now)());
          return el('div', { class: 'student-row' }, el('input', { type: 'checkbox', 'aria-label': `勾選 ${r.name}`, checked: checked.has(r.videoId),
            disabled: busy || !!pendingAssign || !!batch, on: { change: e => checkStudent(r.videoId, e.target.checked) } }), studentButton(r, d));
        }), !students.length ? el('div', { class: 'student-empty' },
          el('p', { class: 'muted', text: todayEmpty ? '今天沒有到班的試用學生' : '找不到符合條件的學生' }),
          button('改搜全部', () => { rosterTouched = true; filter = 'all'; classFilter = ''; render(); })) : null)].filter(Boolean));
    }
    function left() {
      // 搜尋框常駐；組字結束也處理沒有後續 input 的情況。
      if (!searchInput) searchInput = el('input', { id: 'student-search', type: 'search', placeholder: '搜尋姓名', 'aria-label': '搜尋姓名', on: {
        compositionstart: () => { composing = true; rosterTouched = true; },
        input: () => { rosterTouched = true; if (!composing) { searchText = searchInput.value; renderStudents(); } },
        compositionend: () => {
          composing = false; rosterTouched = true; searchText = searchInput.value;
          if (renderQueued) { renderQueued = false; render(); } else renderStudents();
        } } });
      const classes = [...new Set(roster.map(r => r.className))].sort().reverse();
      studentResults = el('div', { class: 'student-results' }); renderStudents();
      return el('aside', { class: 'column students', id: 'students-column' }, el('div', { class: 'column-title' },
        el('h2', { text: '學生' }), el('small', { text: `${roster.length} 位試用學生` })), searchInput,
        el('div', { class: 'student-filters' },
          button('全部名單', () => { rosterTouched = true; filter = 'all'; render(); }, { 'aria-pressed': String(filter === 'all') }),
          button('今天到班', () => { rosterTouched = true; filter = 'today'; render(); }, { 'aria-pressed': String(filter === 'today'), disabled: busy || !!scheduleReason || !scheduleReady() }),
          !scheduleReady() && !scheduleReason ? el('small', { text: '讀取中' }) : null,
          scheduleReason === 'schedule_not_configured' ? el('small', { text: '尚未設定排課' }) : null),
        el('div', { class: 'student-filters class-filters' }, ['', ...classes].map(value => button(value || '所有班級', () => {
          rosterTouched = true; classFilter = value; render();
        }, { 'aria-pressed': String(classFilter === value) }))),
        scheduleReason && scheduleReason !== 'schedule_not_configured' ? el('p', { class: 'muted', text: '排課資料暫時讀不到，改列全部學生' }) : null,
        studentResults);
    }
    function scheduleReady() { return scheduleLoaded || previewMode; }
    function studentButton(r, d, watching) {
      const n = el('button', { type: 'button', class: 'student-card', disabled: busy || !!pendingAssign,
        'aria-pressed': String(selected === r.videoId), on: { click: () => { rosterTouched = true; select(r.videoId); } } },
      el('div', { class: 'student-heading' }, el('strong', { text: r.name }), el('small', { text: r.className })),
      autoMode(r.videoId) === 'auto' ? el('span', { class: 'auto-badge', text: '自動出類題' }) : null,
      needsTeacher(r.videoId) ? el('span', { class: 'badge ask', text: `自動出卷要處理 ${needsTeacher(r.videoId)}` }) : null,
      el('span', { class: d.waiting || r.summaryExists === false || waitingRelease(r.videoId) ? 'waiting' : 'muted', text: !r.loaded.has('summary') ? '讀取中…' : r.summaryExists === false ? '尚未指派' : !d.known ? '進度待同步' : d.waiting ? '等待指派'
        : waitingRelease(r.videoId) ? (logic.touchedQueue(r.summary) ? '等老師開放' : '看完了、等開放') : `進行到第 ${d.position} 個（共 ${d.current.gids.length} 個）` }),
      d.askCount ? el('span', { class: 'badge ask', text: `待問 ${d.askCount}` }) : null,
      d.watchingGid ? el('small', { class: 'watching', text: `正在看・${r.summary.watchingLabel || '積木 ' + d.watchingGid}` }) : null,
      (q => q ? el('small', { class: q.remind ? 'quiz-line is-due' : 'quiz-line', text: q.remind ? `${q.text}・該小考了` : q.text }) : null)(quizInfo(r)));
      return n;
    }
    // 選題工具出類題後回寫的卷號（group.practice.papers，最近的在後）；只顯示，不改。
    function practiceNote(g) {
      const papers = Array.isArray(g.practice?.papers) ? g.practice.papers.filter(p => p && typeof p.paperId === 'string') : [];
      if (!papers.length) return null;
      const ids = papers.slice(-3).reverse().map(p => p.paperId);
      return el('small', { class: 'badge practice', title: papers.map(p => `${p.paperId}：${(p.gids || []).length} 題講解`).join('；'),
        text: `已出類題・卷號 ${ids.join('、')}${papers.length > 3 ? ` 等 ${papers.length} 份` : ''}` });
    }
    // 展開積木時，has_variant 只在目錄裡（組內是快照）：缺哪章就背景補載，載好重畫；失敗就不顯示標記，不擋其他功能。
    function expandCatalogs(g) {
      const gen = generation;
      if (g.items.every(i => catalogs.has(`${i.book}_${i.chapter}`))) return;
      ensureCatalogs(g.items, gen).then(() => { if (gen === generation) render(); }, () => {});
    }
    // 排隊與進行中的一張卡片：左邊把手拖曳（重用草稿積木的 dropMark／lowerHalf／dragScroll，狀態另用 groupDrag）。
    // 放在卡片下半部＝放到下一張之前，最後一張下半部＝移到最後。組文件沒載齊（list 為 null）或忙碌中不給拖。
    function queueItem(g, index, list, d, currentId) {
      const canDrag = !!list && list.length >= 2 && !busy && !pendingEdit && !pendingAssign && !batch;
      const handle = canDrag ? el('span', { class: 'drag-handle', draggable: 'true', role: 'img', 'aria-label': `拖移${groupName(g)}`, title: '按住這裡拖移，調整觀看順序', on: {
        dragstart: e => { groupDrag = { id: g.id }; closeThumb(); doc.addEventListener?.('dragover', dragScroll); e.dataTransfer.setData('text/plain', g.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setDragImage?.(li, 12, 24); li.classList?.add('dragging'); } } }) : null;
      const li = el('li', { class: canDrag ? 'queue-item can-drag' : 'queue-item', 'data-group': g.id, on: {
        dragover: e => { if (!groupDrag) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; dropMark(groupDrag.id === g.id ? null : li, lowerHalf(e, li)); },
        drop: e => {
          if (!groupDrag) return; e.preventDefault();
          const id = groupDrag.id, beforeId = lowerHalf(e, li) ? list[index + 1]?.id ?? null : g.id;
          endGroupDrag(); moveGroup(id, beforeId);
        },
        dragend: () => { if (groupDrag) endGroupDrag(); } } }, handle, groupRow(g, d, currentId));
      return li;
    }
    function groupRow(g, d, currentId) {
      const r = rec(), position = g.items.findIndex(i => !i.done) + 1;
      // 看完自動接下一組：預排的組（held）在這位學生開關關時要老師開放；開關開時忽略 held、照舊顯示。
      const open = g.status === 'assigned' && !g.complete, on = autoNextOf(r.videoId);
      const gated = open && logic.groupGate(g, on) === 'held';
      // 目前這組鎖著：沒有任何未完成組開始看過＝看完前一組輪到它；有（被鎖回去、鎖著的組被拖到最前面）就不說看完。
      const status = g.status === 'recalled' ? '已收回' : g.complete ? '已完成'
        : gated ? (g.id === currentId ? (logic.touchedQueue(r.summary) ? '目前這組・等老師開放' : '看完前一組、等老師開放') : '排隊中・等老師開放')
        : g.id === currentId ? `進行中 ${position}/${g.items.length}` : '排隊中';
      const lockDisabled = busy || previewMode || !!pendingEdit || !!pendingAssign || !!batch;
      const seconds = g.items.reduce((sum, i) => sum + (metadata(i)?.duration_s || 0), 0);
      const expanded = r.expanded?.has(g.id);
      // 已收回的組：畫面上已知有卷號或學生事件就直接顯示原因、不給刪除鈕；不知道的（事件還沒載入）交給交易裡的檢查。
      const blocked = g.status !== 'recalled' ? null : r.undeletable?.get(g.id)
        || (g.practice?.papers?.length ? 'practice' : (r.events || []).some(e => e.groupId === g.id && e.by === 'student') ? 'seen' : null);
      return el('section', { class: 'group-card', 'data-group': g.id },
        el('div', { class: 'group-heading' }, el('h3', { text: status }),
          el('small', { text: `${g.items.length} 個積木・影片總長 ${duration(seconds)}` }),
          practiceNote(g),
          gated ? el('span', { class: 'badge held', text: '🔒 等老師開放' }) : null),
        // 鎖可以雙向切換；學生開關開時鎖沒有作用，兩個按鈕都不顯示（清單上方有說明）。
        gated ? button('開放這組', () => releaseGroup(g), { class: 'primary', disabled: lockDisabled, 'aria-label': `開放${groupName(g)}` })
          : open && !on ? button('鎖上這組', () => lockGroup(g), { disabled: lockDisabled, 'aria-label': `鎖上${groupName(g)}` }) : null,
        button(expanded ? '收合積木' : '展開積木', () => {
          if (!r.expanded) r.expanded = new Set();
          if (expanded) r.expanded.delete(g.id); else { r.expanded.add(g.id); expandEvents?.(g); expandCatalogs(g); }
          render();
        }, { 'aria-expanded': !!expanded }),
        blocked ? el('small', { class: 'muted', text: DELETE_BLOCKED[blocked] }) : null,
        g.status === 'recalled' && !blocked ? button('刪除這組', () => deleteGroup(g), { class: 'danger', disabled: busy || !!pendingEdit || !!pendingAssign || !!batch }) : null,
        g.status === 'assigned' ? button('編輯這組', () => beginEdit(g), { disabled: busy || !!pendingEdit || !!pendingAssign || !!batch }) : null,
        expanded ? el('ol', { class: 'report-list' }, g.items.map(i => {
          const pending = d.pending.find(e => e.gid === i.gid);
          return el('li', null, thumbnail(i), el('div', null, el('strong', { text: label(i) }),
            el('small', { text: place(i) }), el('small', { class: 'viewing', text: viewing(i, d) })),
            hasVariant(i) ? el('small', { class: 'badge variant', text: '有類題', title: '選題工具可以出這題講解的類題' }) : null,
            el('span', { class: pending ? 'badge ask' : 'badge', text: i.report?.result === 'again' ? '再看一次' : i.done ? pending ? '待問老師' : i.terminal?.result === 'ok' ? '看懂了' : '已回報' : '未回報' }));
        })) : null);
    }
    async function loadQuiz(gen = generation) {
      try {
        const meta = await sdk.getDocFromServer(sdk.doc(sdk.db, 'meta', 'quiz')); live(gen);
        if (!meta.exists() || !meta.data().enabledAt) return;         // 還沒啟用：不顯示、不多讀
        quiz.enabled = true; render();
      } catch (_) { return; }                                          // 讀不到就當沒啟用，不擋指派
      // 講解與重點的 gid 不重疊，用目錄 kind 判斷；目錄 _index 沒有版本欄位，所以只在這次開頁快取。
      ensureCatalogs(chapters, gen).then(() => {
        if (gen !== generation) return;
        quiz.exa = new Set([...catalogs.values()].flatMap(c => (c.items || []).filter(i => i.kind === 'exa').map(i => i.gid)));
        render();
      }).catch(() => { if (gen === generation) { quiz.catalogFailed = true; render(); } });
      await Promise.all(roster.map(st => readQuizState(st.videoId, gen)));
      if (gen === generation) render();
    }
    async function readQuizState(sid, gen = generation) {
      try {
        const snap = await sdk.getDocFromServer(sdk.doc(collectionRef(sid, 'quiz'), 'state')); live(gen);
        quiz.states.set(sid, { data: snap.exists() ? snap.data() : null });
      } catch (_) { if (gen === generation) quiz.states.set(sid, { error: true }); }
    }
    // 左欄與中欄共用：回傳 null（不顯示）或 { text, remind, ready }。
    function quizInfo(r) {
      if (!quiz.enabled || !r) return null;
      const st = quiz.states.get(r.videoId);
      if (!st || !r.loaded.has('summary')) return { text: '小考提醒讀取中…' };
      if (st.error) return { text: '小考提醒暫時讀不到' };
      if (r.summaryExists && r.summary.version !== 5) return { text: '小考題數：進度待同步' };
      if (quiz.catalogFailed) return { text: '小考題數暫時算不出來' };
      if (!quiz.exa) return { text: '小考提醒讀取中…' };
      const c = quizCount(r.summaryExists === false ? {} : r.summary, quiz.exa, st.data);
      return { ...c, ready: true, state: st.data, text: `上次小考後已看 ${c.count} 題` };
    }
    async function quizAction(kind, confirmed = false) {
      const info = quizInfo(rec());
      if (busy || !selected || multiple() || !info?.ready) return;
      // 「安排小考」會歸零且不能復原：先用原生 dialog 確認（數字是畫面上的估計，寫入時 transaction 會重算）。
      if (kind === 'quiz' && !confirmed) { modal = { type: 'quiz', sid: selected, count: info.count }; render(); return; }
      if (kind === 'quiz' && modal?.type === 'quiz') modal = null;
      const sid = selected, gen = generation, ref = sdk.doc(collectionRef(sid, 'quiz'), 'state');
      busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        let n = 0;
        // transaction 重讀摘要與 state：兩個分頁同時按也不會互相覆蓋。
        await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const s = await tx.get(studentRef(sid)), st = await tx.get(ref);
          const summary = s.exists() ? s.data() : {};
          if (s.exists() && summary.version !== 5) throw new Error('summary not ready');
          const old = st.exists() ? st.data() : null;
          n = quizCount(summary, quiz.exa, old).count;
          const next = old ? { ...old } : { version: 1, baseline: [], baselineAt: sdk.serverTimestamp(), reason: 'enable',
            snoozeAt: null, snoozedAt: null, quizzes: [] };
          if (kind === 'quiz') Object.assign(next, { baseline: quizQualified(summary, quiz.exa), baselineAt: sdk.serverTimestamp(), reason: 'quiz',
            snoozeAt: null, snoozedAt: null, quizzes: [...(Array.isArray(old?.quizzes) ? old.quizzes : []), { atMs: (options.now || Date.now)(), count: n }].slice(-QUIZ_KEEP) });
          else Object.assign(next, { snoozeAt: n, snoozedAt: sdk.serverTimestamp() });
          live(gen); tx.set(ref, next);
        });
        if (gen !== generation) return;
        message = kind === 'quiz' ? `已安排小考並歸零（這次累積 ${n} 題），之後從 0 重新算。` : `先不考；再多看 ${QUIZ_SNOOZE_MORE} 題會再提醒。`;
        await readQuizState(sid, gen);
      } catch (_) { if (gen === generation) fail(() => quizAction(kind)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function quizPanel(r) {
      const q = quizInfo(r);
      if (!q) return null;
      const note = q.ready && !q.state ? '（啟用後才加入，從 0 開始算）' : '';
      return el('div', { class: 'quiz-panel' + (q.remind ? ' is-due' : '') },
        el('span', { text: q.text + note }), q.remind ? el('strong', { class: 'badge ask', text: '該小考了' }) : null,
        q.ready ? button('安排小考', () => quizAction('quiz'), { title: '歸零重新累積；不會自動出卷，出卷仍在選題工具' }) : null,
        q.ready && q.remind ? button('暫不考', () => quizAction('snooze'), { title: `再多看 ${QUIZ_SNOOZE_MORE} 題才再提醒` }) : null);
    }
    // ── 影片類題自動出卷（階段 2；規格：討論/影片指派全自動類題列印_規劃書.md §3.1、§3.7）────────────
    // 自動出卷的「排隊中」改叫「等待出卷」（階段 3；任務組清單的「排隊中」不動）
    const AUTO_STATE = { queued: '等待出卷', claimed: '出卷中', pdf_done: '出卷中（卷子已出，正在存草稿）', draft_done: '已存草稿',
      failed: '失敗', need_chapter: '等章名確認', cancelled: '已取消（任務組已收回）' };
    const AUTO_STEP = { map: '學生對照', pick: '抽類題', backup: '備份檢查', pdf: '出卷', record: '寫出卷紀錄', pending: '放進待發',
      draft: '存 Classroom 草稿', chapter: '章名確認', internal: '出卷電腦' };
    const AUTO_WAITING = ['queued', 'claimed', 'pdf_done'];
    const AUTO_STALE_MS = 15 * 60 * 1000;
    // 檔名禁用字元＋LaTeX 特殊字元（章名進卷子頁首，會編譯失敗；複審 A4）＋控制字元；規則與 auto_variant 同一套
    const CHAPTER_BAD = /[\\/:*?"<>|&%#_$^{}~\x00-\x1f]/;
    const CHAPTER_BAD_TEXT = '章名要 1～30 字，不能有 \\ / : * ? " < > | & % # _ $ { } ~ ^ 這些字元。';
    const hhmm = value => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    // 等待出卷中的兩種情況（常駐程式寫的 hold／retry；複審 A1、A2）：不是失敗，不用按重試。
    function autoLabel(job) {
      if (job.state === 'queued' && job.hold?.code === 'backup') return '等備份完成';
      if (job.state === 'queued' && job.retry?.count) return '稍後自動重試';
      return AUTO_STATE[job.state] || job.state;
    }
    function autoNote(job) {
      if (job.state !== 'queued') return null;
      if (job.hold?.code === 'backup') return el('p', { class: 'auto-note', text: '出卷電腦的備份還沒跑完（早上剛開機常見），備份好了會自己接著出卷，不用按重試。' });
      if (job.retry?.count) {
        const at = hhmm(job.retry.after);
        return el('p', { class: 'auto-note', text: `暫時出錯，第 ${job.retry.count} 次自動重試${at ? `（約 ${at}）` : ''}：${job.retry.message || job.retry.code || ''}` });
      }
      return null;
    }
    const autoMode = sid => auto.unavailable ? null : auto.modes.get(sid) || null;
    const wantsAuto = sid => !auto.unavailable && autoMode(sid) === 'auto' && !auto.skip;
    const jobsOf = sid => [...(auto.jobs.get(sid) || [])].sort((a, b) => logic.millis(b.createdAt) - logic.millis(a.createdAt));
    const PRINT_TROUBLE = ['unknown', 'print_failed'];
    const needsTeacher = sid => jobsOf(sid).filter(j => j.state === 'failed' || j.state === 'need_chapter' || PRINT_TROUBLE.includes(j.printState)).length;
    // 出卷電腦閒置時（每 idleMinutes 分鐘才讀一次打卡）心跳也比較疏：門檻＝max(15 分鐘, idleMinutes＋5 分鐘)。
    const staleMs = m => Math.max(AUTO_STALE_MS, ((Number(m?.idleMinutes) || 0) + 5) * 60000);
    // 有工作在等、但每台出卷電腦都超過門檻沒有心跳（或從來沒有）→ 紅字。資料還沒讀到就不判斷。
    function workerAlert() {
      if (auto.unavailable || !auto.jobsLoaded || !auto.beatLoaded) return null;
      const waiting = [...auto.jobs.values()].flat().filter(j => AUTO_WAITING.includes(j.state)
        || (['copy_req', 'copying'].includes(j.printState) && j.printError?.code !== 'no_copy_folder')).length;
      if (!waiting) return null;
      const now = (options.now || Date.now)();
      const machines = Object.values(auto.beat?.machines || {});
      if (machines.some(m => now - logic.millis(m?.at) < staleMs(m))) return null;
      const minutes = Math.round(Math.max(AUTO_STALE_MS, ...machines.map(staleMs)) / 60000);
      return el('p', { class: 'auto-alert', role: 'alert', text: `出卷電腦沒有在跑：有 ${waiting} 份自動出卷在等，但出卷電腦超過 ${minutes} 分鐘沒有回報。請打開 MSI（登入後背景程式會自己啟動）。` });
    }
    // ── 列印線（階段 3）：常駐程式寫 printState；老師只能改成送印、取消送印、重印、標記已印（規則也只放行這四種）──
    const PRINT_STATE = { wait: '等待到補習班列印', printing: '送印中', sent: '已送印', unknown: '待查（不知道有沒有印出來）',
      print_failed: '沒有送印', copy_req: '要送印（處理中）', copying: '要送印（處理中）', copied: '已改送印' };
    const PRINT_OPEN = ['wait', 'printing', 'unknown', 'print_failed', 'copy_req', 'copying'];
    const NO_WIFI_NAME = ['no_ssid', 'netsh_failed'];
    // 開著自動列印、最近回報的那台出卷電腦（心跳的 atSchool／wifi／printer）
    function printMachine() {
      const machines = Object.values(auto.beat?.machines || {}).filter(m => m?.print);
      return machines.sort((a, b) => logic.millis(b.at) - logic.millis(a.at))[0] || null;
    }
    function placeText(m) {
      if (!m) return '';
      if (m.atSchool) return m.printer === 'ok' ? '出卷電腦在補習班，會依序印出來。'
        : m.printer === 'no_probe_host' ? '出卷電腦還沒設定印表機位址（不會印）。' : '在補習班，但印表機連不到。';
      return NO_WIFI_NAME.includes(m.wifi) ? '出卷電腦讀不到 Wi-Fi 名稱（當作不在補習班，不會印）。' : '出卷電腦不在補習班，到了會自動印。';
    }
    function printLabel(job) {
      const ps = job.printState;
      if (ps === 'copy_req' && job.printError?.code === 'no_copy_folder') return '要送印，但送印資料夾還沒設定';
      if (ps === 'wait') {
        const m = printMachine();
        if (m?.atSchool && m.printer === 'no_probe_host') return '等待到補習班列印（出卷電腦還沒設定印表機位址）';
        if (m?.atSchool && m.printer !== 'ok') return '等待到補習班列印（在補習班，但印表機連不到）';
        if (m && !m.atSchool && NO_WIFI_NAME.includes(m.wifi)) return '等待到補習班列印（讀不到 Wi-Fi 名稱）';
      }
      return PRINT_STATE[ps] || ps;
    }
    const PRINT_ACTION = {
      copy: { from: ['wait'], to: 'copy_req', at: 'copyReqAt', done: n => `已改成送印 ${n} 份：出卷電腦會把 PDF 複製到送印資料夾，這幾份不會自動印。` },
      cancel: { from: ['copy_req'], to: 'wait', at: 'copyCancelAt', done: () => '已取消送印，改回等待到補習班列印。' },
      reprint: { from: PRINT_TROUBLE, to: 'wait', at: 'reprintAt', done: () => '已改回等待列印：出卷電腦在補習班時會再印一份。' },
      mark: { from: PRINT_TROUBLE, to: 'sent', at: 'printMarkedAt', done: () => '已標記為已印。' },
    };
    // 一份或勾選的多份一起改；交易裡重讀，狀態已變的那幾份不改（例如常駐程式剛開始送印）。
    async function printAction(jobs, kind) {
      if (busy || previewMode || !jobs.length) return;
      const a = PRINT_ACTION[kind];
      if (kind === 'reprint' && !confirm('確定沒有印出來才重印（會再印一份）。確定重印？')) return;
      const gen = generation;
      busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const refs = jobs.map(j => sdk.doc(collectionRef(j.sid, 'autoJobs'), j.id));
        const n = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const snaps = [];
          for (const ref of refs) snaps.push(await tx.get(ref));
          let count = 0;
          snaps.forEach((snap, i) => {
            if (!snap.exists() || !a.from.includes(snap.data().printState)) return;
            tx.update(refs[i], { printState: a.to, [a.at]: sdk.serverTimestamp() }); count++;
          });
          return count;
        });
        if (gen !== generation) return;
        jobs.forEach(j => auto.picked.delete(j.sid + '/' + j.id));
        message = !n ? '這份工作的狀態已經變了，請看最新狀態。'
          : n < jobs.length ? `${a.done(n)}（另有 ${jobs.length - n} 份狀態已經變了，沒有改）` : a.done(n);
        touchPresence(true);
      } catch (_) { if (gen === generation) fail(() => printAction(jobs, kind)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function printLine(job) {
      const ps = job.printState;
      if (!ps) return null;
      const blocked = busy || previewMode, err = job.printError || {};
      return el('div', { class: 'print-line is-' + ps },
        el('span', { text: '列印：' + printLabel(job) }),
        PRINT_TROUBLE.includes(ps) && err.message ? el('small', { class: 'auto-error', text: err.message }) : null,
        ps === 'wait' ? button('改成送印', () => printAction([job], 'copy'), { disabled: blocked, title: '這份不自動印，改由送印處理（出卷電腦把 PDF 複製到送印資料夾）' }) : null,
        ps === 'copy_req' ? button('取消送印', () => printAction([job], 'cancel'), { disabled: blocked, title: '改回等待到補習班列印' }) : null,
        PRINT_TROUBLE.includes(ps) ? button('重印', () => printAction([job], 'reprint'), { disabled: blocked, title: '確定沒有印出來才按：出卷電腦在補習班時會再印一份' }) : null,
        PRINT_TROUBLE.includes(ps) ? button('標記已印', () => printAction([job], 'mark'), { disabled: blocked, title: '已經印好（或自己印了）時按' }) : null);
    }
    // 版面最上方：全部「等待到補習班列印」的卷子，可勾多份一起改成送印；附出卷電腦現在在哪裡。
    function printPanel() {
      if (auto.unavailable || !auto.jobsLoaded) return null;
      const waits = [...auto.jobs.values()].flat().filter(j => j.printState === 'wait')
        .sort((a, b) => logic.millis(a.createdAt) - logic.millis(b.createdAt));
      if (!waits.length) return null;
      const key = j => j.sid + '/' + j.id, blocked = busy || previewMode;
      const picked = waits.filter(j => auto.picked.has(key(j)));
      const nameOf = sid => roster.find(s => s.videoId === sid)?.name || '學生';
      const where = placeText(printMachine());
      return el('div', { class: 'print-panel', role: 'region', 'aria-label': '等待到補習班列印' },
        el('div', null, el('b', { text: `等待到補習班列印 ${waits.length} 份` }), where ? el('small', { text: where }) : null),
        el('ul', { class: 'print-list' }, waits.map(j => el('li', null, el('label', null,
          el('input', { type: 'checkbox', id: 'print-pick-' + j.sid + '-' + j.id, checked: auto.picked.has(key(j)), disabled: blocked,
            on: { change: e => { if (e.target.checked) auto.picked.add(key(j)); else auto.picked.delete(key(j)); render(); } } }),
          el('span', { text: `${nameOf(j.sid)}・${j.paperStem || '卷子'}` }))))),
        button(`勾選的 ${picked.length} 份改成送印`, () => printAction(picked, 'copy'), { disabled: blocked || !picked.length,
          title: '改由送印處理：出卷電腦會把 PDF 複製到送印資料夾，這幾份不會自動印' }));
    }
    // 老師頁打卡（階段 3）：頁面開著且在前景時寫 meta/teacherPresence { at }（開頁、每 3 分鐘、回到前景、按列印鈕時），
    // 出卷電腦閒置時只讀這一份；切到背景或關掉就停。寫不進去（規則還沒部署、離線）不影響畫面。
    const PRESENCE_EVERY_MS = 3 * 60 * 1000;
    function touchPresence(force = false) {
      if (!ready || previewMode || !sdk?.setDoc || doc.hidden || doc.visibilityState === 'hidden') return;
      const now = (options.now || Date.now)();
      if (!force && now - presenceAt < PRESENCE_EVERY_MS) return;
      presenceAt = now;
      Promise.resolve().then(() => sdk.setDoc(sdk.doc(sdk.db, 'meta', 'teacherPresence'), { at: sdk.serverTimestamp() })).catch(() => {});
    }
    async function setAutoMode(sid, mode) {
      if (busy || previewMode || autoMode(sid) === mode) return;
      const gen = generation; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        await sdk.runTransaction(sdk.db, async tx => {
          live(gen); tx.set(sdk.doc(collectionRef(sid, 'settings'), 'autoVariant'), { mode, updatedAt: sdk.serverTimestamp() });
        });
        if (gen !== generation) return;
        auto.modes.set(sid, mode); auto.skip = false;
        message = mode === 'auto' ? '已改成自動：之後指派會自動出類題、存 Classroom 草稿。' : '已改成手動：之後指派不會自動出卷。';
      } catch (_) { if (gen === generation) fail(() => setAutoMode(sid, mode)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    // 看完自動接下一組：即時存（和自動出卷的開關同一種寫法）。改開關不用動既有的組。
    async function setAutoNext(sid, on) {
      if (busy || previewMode || nextFlow.unavailable || !nextFlow.modes.has(sid) || autoNextOf(sid) === on) return;
      const gen = generation; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        // 切到「關」時，開著期間學生已經看過（看到一半或看完）的 held 組一起開放，免得看一半的組被鎖、
        // 看完的組不能重看。判斷用交易裡讀的最新摘要（學生 start／report 都會改摘要，同時發生會重試）；
        // 還沒開始看的預排組維持 held。切到「開」不動任何組。
        const released = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          let refs = [];
          if (!on) {
            const summary = (await tx.get(studentRef(sid))).data?.();
            const snap = await sdk.getDocsFromServer(sdk.query(collectionRef(sid, 'groups'), sdk.where('held', '==', true)));
            const groups = await Promise.all(snap.docs.map(async d => {
              const ref = sdk.doc(collectionRef(sid, 'groups'), d.id), s = await tx.get(ref);
              return { ref, group: s.exists() ? { ...s.data(), id: d.id } : null };
            }));
            refs = groups.filter(g => g.group && logic.touchedHeld(g.group, summary)).map(g => g.ref);
          }
          live(gen);
          refs.forEach(ref => tx.update(ref, { held: false, releasedAt: sdk.serverTimestamp() }));
          tx.set(sdk.doc(collectionRef(sid, 'settings'), 'videoFlow'), { autoNext: on, updatedAt: sdk.serverTimestamp() });
          return refs.length;
        });
        if (gen !== generation) return;
        nextFlow.modes.set(sid, on); syncHeld(sid);
        message = on ? '已打開：看完一組後，預排的下一組學生自己按「繼續下一組」就能看。'
          : '已關閉：鎖著的組要按「開放這組」學生才能看。' + (released ? `學生已經看過的 ${released} 組一併開放，不會被鎖住（包括你手動鎖回去的）；要鎖請再按「鎖上這組」。` : '');
      } catch (_) { if (gen === generation) fail(() => setAutoNext(sid, on)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    // 「開放這組」：held → false，記下開放時間。只動這一組，不動摘要（held 不進摘要）；學生頁監聽到就解鎖。
    async function releaseGroup(group) {
      if (busy || previewMode || multiple() || pendingEdit || !selected) return;
      const gen = generation, sid = selected; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const result = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const ref = sdk.doc(collectionRef(sid, 'groups'), group.id), snap = await tx.get(ref);
          if (!snap.exists() || snap.data().status !== 'assigned') return 'changed';
          if (snap.data().held !== true) return 'already';
          live(gen); tx.update(ref, { held: false, releasedAt: sdk.serverTimestamp() });
          return 'released';
        });
        if (gen !== generation) return;
        message = result === 'changed' ? '這組已被收回或刪除，請重新確認。' : `已開放${groupName(group)}，學生頁會即時解鎖。`;
      } catch (_) { if (gen === generation) fail(() => releaseGroup(group)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    // 「鎖上這組」（2026-12-20）：未完成的組（排隊中、目前這組、已開始看的都可以）改 held: true，學生開關關時
    // 規則就拒絕這組的 start（看到一半的那部可以看完回報，之後的都要等開放）。交易先讀摘要確認這組還沒看完
    // （看完的組鎖上會擋重看），已鎖不重寫；不動摘要、不動 releasedAt。不跳確認框，訊息說明後果。
    async function lockGroup(group) {
      if (busy || previewMode || multiple() || pendingEdit || !selected) return;
      const gen = generation, sid = selected; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const result = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const summary = (await tx.get(studentRef(sid))).data?.();
          const ref = sdk.doc(collectionRef(sid, 'groups'), group.id), snap = await tx.get(ref);
          if (!snap.exists() || snap.data().status !== 'assigned' || !logic.movableGroup(summary, group.id)) return { state: 'changed' };
          const current = logic.queueIds(summary)[0] === group.id;
          if (snap.data().held === true) return { state: 'already', current };
          live(gen); tx.update(ref, { held: true });
          return { state: 'locked', current };
        });
        if (gen !== generation) return;
        message = result.state === 'changed' ? '這組已經看完、被收回或刪除，沒有鎖上，請看最新清單。'
          : `已鎖上${groupName(group)}。` + (result.current
            ? '這是目前這組：學生正在看的那一部可以看完回報，之後會停在「等老師開放」，要按「開放這組」才能繼續。'
            : '輪到這組時學生會停在「等老師開放」，要按「開放這組」才能看。');
      } catch (_) { if (gen === generation) fail(() => lockGroup(group)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    // 任務組拖曳排序（2026-12-20）：把 moveId 放到 beforeId 之前（null＝移到最後）。只改被拖那組的 seq，
    // 同一交易更新摘要 activeGroups 那筆 seq 與 minSeq／maxSeq；held、lastAssignedGroupId、createdAt、autoJob 都不動。
    // 不跳確認框；拖完目前組換了、或新的目前組還鎖著，都寫在成功訊息裡。
    const MOVE_CHANGED = '任務組清單剛剛有變動（學生看完一組、別的分頁改了順序或收回），順序沒有改，請看最新清單再移一次。';
    function moveGroup(moveId, beforeId = null) {
      if (busy || multiple() || pendingEdit || pendingAssign || batch || !selected) return;
      const r = rec(), queue = queueGroups(r);
      if (!queue) return;
      let order;
      try { order = logic.moveOrder(r.summary, moveId, beforeId); } catch (_) { message = MOVE_CHANGED; render(); return; }
      if (order.noop) return;
      const op = { sid: selected, moveId, beforeId, orderKey: order.before, after: order.after,
        currentId: order.currentId, oldCurrentId: order.oldCurrentId };
      if (previewMode) { previewMove(r, op); return; }
      return runMove(op);
    }
    async function runMove(op) {
      const gen = generation; busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        await writeMove(op, gen);
        if (gen !== generation) return;
        message = moveMessage(op);
      } catch (e) {
        if (gen !== generation) return;
        if (e.changed) message = MOVE_CHANGED;
        else if (e.message === 'sequence exhausted') message = '這個位置排不進去了，請換個位置。';
        else fail(() => runMove(op));
      } finally { if (gen === generation) { busy = false; render(); } }
    }
    async function writeMove(op, gen) {
      const changed = () => Object.assign(new Error('changed'), { changed: true });
      const same = (a, b) => a.length === b.length && a.every((id, n) => id === b[n]);
      return sdk.runTransaction(sdk.db, async tx => {
        live(gen);
        // 摘要一定要是 v5（不初始化、不遷移）；被拖的組要還是指派中、在未完成組裡。
        const snap = await tx.get(studentRef(op.sid)), summary = snap.exists() ? snap.data() : null;
        if (summary?.version !== 5) throw changed();
        const ref = sdk.doc(collectionRef(op.sid, 'groups'), op.moveId), group = await tx.get(ref);
        if (!group.exists() || group.data().status !== 'assigned' || !logic.movableGroup(summary, op.moveId)) throw changed();
        const latest = logic.queueIds(summary);
        // 確認遺失後重試：上一次其實已經寫進去了，不再動。
        if (same(latest, op.after)) return 'already';
        // 只比 id 順序：學生看完單一積木不擋，看完整組、收回、別人改順序才擋。
        if (!same(latest, op.orderKey)) throw changed();
        const target = op.beforeId == null ? null : summary.activeGroups.find(g => g.id === op.beforeId);
        const lowerSeq = target ? await lowerGroupSeq(tx, op.sid, target.seq, op.moveId) : null;
        const seq = logic.moveSeq(summary, op.moveId, op.beforeId, lowerSeq), next = logic.movedSummary(summary, op.moveId, seq);
        live(gen);
        tx.update(ref, { seq });
        tx.update(studentRef(op.sid), { activeGroups: next.activeGroups, minSeq: next.minSeq, maxSeq: next.maxSeq });
        return 'moved';
      });
    }
    function moveMessage(op) {
      const r = records.get(op.sid), find = id => r?.groups?.find(g => g.id === id), moved = find(op.moveId), current = find(op.currentId);
      let text = moved ? `已移動${groupName(moved)}。` : '已調整順序。';
      if (op.currentId !== op.oldCurrentId && current) {
        text += op.currentId === op.moveId ? '這組現在是目前這組。' : `${groupName(current)}變成目前這組。`;
        const old = (r.summary?.activeGroups || []).find(g => g.id === op.oldCurrentId);
        if (old && (old.started || old.doneGids.length)) text += '原本那組看到一半的進度會保留，輪到它時接著看。';
        if (logic.groupGate(current, autoNextOf(op.sid)) === 'held') text += '這組還鎖著，學生會停在「等老師開放」，要按「開放這組」才能看。';
      }
      return text;
    }
    // 預覽模式不寫入：只在畫面上的虛構資料照同樣的算法換 seq，方便看拖曳結果。
    function previewMove(r, op) {
      const target = op.beforeId == null ? null : r.summary.activeGroups.find(g => g.id === op.beforeId);
      const lower = target ? Math.max(-Infinity, ...r.groups.filter(g => g.id !== op.moveId && g.seq < target.seq).map(g => g.seq)) : null;
      const seq = logic.moveSeq(r.summary, op.moveId, op.beforeId, lower === -Infinity ? null : lower);
      r.summary = logic.movedSummary(r.summary, op.moveId, seq);
      r.groups = r.groups.map(g => g.id === op.moveId ? { ...g, seq } : g);
      message = '預覽模式（不會寫入）：' + moveMessage(op); render();
    }
    function flowPanel(r) {
      const title = el('b', { text: '看完自動接下一組' });
      if (nextFlow.unavailable) return el('p', { class: 'auto-panel muted', text: '「看完自動接下一組」設定暫時讀不到（影片指派照常可用）。' });
      if (!nextFlow.modes.has(r.videoId)) return el('p', { class: 'auto-panel muted', text: '「看完自動接下一組」設定讀取中…' });
      const on = autoNextOf(r.videoId);
      return el('div', { class: 'auto-panel flow-panel' }, title,
        el('span', { class: 'seg', role: 'group', 'aria-label': '看完自動接下一組' },
          button('開', () => setAutoNext(r.videoId, true), { 'aria-pressed': String(on), disabled: busy || previewMode }),
          button('關', () => setAutoNext(r.videoId, false), { 'aria-pressed': String(!on), disabled: busy || previewMode })),
        el('small', { text: on ? '開：看完一組後，預排好的下一組學生自己按「繼續下一組」就能看。'
          : '關：預排好的下一組要你按「開放這組」學生才能看（沒預排時照舊等你指派）。' }));
    }
    // 老師只能做三件事（規則也只放行這三種）：重試、標記完成、回答章名。都在交易裡先確認目前狀態。
    async function jobAction(job, kind, name) {
      if (busy || previewMode) return;
      if (kind === 'done' && !confirm('只有在 Classroom 已經看得到這份草稿時才標記完成（例如存草稿時中斷、重跑卡在「已經有同名作業」）。確定標記？')) return;
      let answer;
      if (kind === 'chapter') {
        answer = String(name ?? '').trim();
        if (!answer || answer.length > 30 || CHAPTER_BAD.test(answer)) { message = CHAPTER_BAD_TEXT; render(); return; }
      }
      const gen = generation, ref = sdk.doc(collectionRef(job.sid, 'autoJobs'), job.id);
      busy = true; error = ''; render();
      try {
        if (win.navigator.onLine === false) throw new Error('offline');
        const result = await sdk.runTransaction(sdk.db, async tx => {
          live(gen);
          const snap = await tx.get(ref);
          if (!snap.exists()) return 'gone';
          const d = snap.data();
          if (kind === 'chapter') {
            if (d.state !== 'need_chapter' || !d.chapter) return 'changed';
            tx.update(ref, { state: 'queued', retryAt: sdk.serverTimestamp(), chapterAnswer: { book: d.chapter.book, chapter: d.chapter.chapter, name: answer } });
          } else {
            if (d.state !== 'failed') return 'changed';
            tx.update(ref, kind === 'retry' ? { state: 'queued', retryAt: sdk.serverTimestamp() } : { state: 'draft_done', markedDoneAt: sdk.serverTimestamp() });
          }
          return 'ok';
        });
        if (gen !== generation) return;
        if (result === 'ok') auto.answers.delete(job.sid + '/' + job.id);
        message = result !== 'ok' ? '這份工作的狀態已經變了，請看最新狀態。'
          : kind === 'retry' ? '已改回排隊，出卷電腦下一輪會從失敗那步接著做。'
            : kind === 'done' ? '已標記為完成（已存草稿）。' : `已送出章名「${answer}」，出卷電腦下一輪會記進章名表並繼續出卷。`;
      } catch (_) { if (gen === generation) fail(() => jobAction(job, kind, name)); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function jobRow(job, r) {
      const g = r?.groups?.find(x => x.id === job.id);
      const title = g?.items?.length ? groupName(g) : '任務組';
      const err = job.error || {};
      const key = job.sid + '/' + job.id, ch = job.chapter || {};
      const blocked = busy || previewMode;
      const input = job.state === 'need_chapter' ? el('input', { id: 'chapter-' + job.id, type: 'text', maxlength: 30, 'aria-label': `第 ${ch.chapter} 章的章名`,
        value: auto.answers.has(key) ? auto.answers.get(key) : ch.suggested || '', on: { input: e => auto.answers.set(key, e.target.value) } }) : null;
      return el('li', { class: 'auto-job is-' + job.state, 'data-job': job.id },
        el('div', null, el('strong', { text: autoLabel(job) }), el('small', { text: `${title}${job.paperStem ? '・' + job.paperStem : ''}` }),
          job.markedDoneAt ? el('small', { class: 'muted', text: '（老師手動標記完成）' }) : null),
        autoNote(job),
        printLine(job),
        job.state === 'failed' ? el('p', { class: 'auto-error', text: `卡在「${AUTO_STEP[err.step] || err.step || '不明的步驟'}」：${err.message || err.code || '原因不明'}` }) : null,
        job.state === 'failed' ? el('div', { class: 'auto-actions' },
          button('重試', () => jobAction(job, 'retry'), { disabled: blocked, title: '改回排隊，出卷電腦從失敗那步接著做（不會重出已出好的卷）' }),
          button('標記完成', () => jobAction(job, 'done'), { disabled: blocked, title: 'Classroom 上已經有這份草稿時用' })) : null,
        job.state === 'need_chapter' ? el('div', { class: 'auto-chapter' },
          el('label', { for: 'chapter-' + job.id, text: `${logic.bookLabel(ch.book)} 第 ${ch.chapter} 章要用「${ch.suggested || '（沒有建議名稱）'}」嗎？` }), input,
          button('確認章名', () => jobAction(job, 'chapter', auto.answers.has(key) ? auto.answers.get(key) : ch.suggested || ''), { disabled: blocked }),
          (ch.candidates || []).length > 1 ? el('small', { class: 'muted', text: `候選：${ch.candidates.join('、')}` }) : null) : null);
    }
    // 中欄學生名字下：自動／手動切換＋這位學生最近的自動出卷工作。
    function autoPanel(r) {
      if (auto.unavailable) return el('p', { class: 'auto-panel muted', text: '自動出類題的設定暫時讀不到（影片指派照常可用）。' });
      const mode = autoMode(r.videoId);
      if (!mode) return el('p', { class: 'auto-panel muted', text: '自動出類題設定讀取中…' });
      const on = mode === 'auto';
      const jobs = jobsOf(r.videoId), open = jobs.filter(j => (j.state !== 'draft_done' && j.state !== 'cancelled') || PRINT_OPEN.includes(j.printState));
      const shown = [...open, ...jobs.filter(j => !open.includes(j)).slice(0, Math.max(0, 3 - open.length))];
      const printing = !!printMachine();
      return el('div', { class: 'auto-panel' },
        el('b', { text: '類題出卷' }),
        el('span', { class: 'seg', role: 'group', 'aria-label': '類題出卷方式' },
          button('自動', () => setAutoMode(r.videoId, 'auto'), { 'aria-pressed': String(on), disabled: busy || previewMode }),
          button('手動', () => setAutoMode(r.videoId, 'manual'), { 'aria-pressed': String(!on), disabled: busy || previewMode })),
        el('small', { text: on ? `自動：每次指派後自動出類題（每個講解 3 題）→ 存 Classroom 草稿${printing ? ' → 出卷電腦在補習班時自動列印（不在就等）' : ''}。` : '手動：照舊，自己用選題工具出類題。' }),
        shown.length ? el('ul', { class: 'auto-jobs', 'aria-label': '自動出卷狀態' }, shown.map(j => jobRow(j, r))) : null);
    }
    // 指派鈕上方：這次會不會自動出卷，可以單次取消（只影響這一次）。
    function autoHint(r) {
      if (auto.unavailable || editing || !r) return null;
      const sids = multiple() ? [...checked] : [r.videoId];
      if (sids.some(s => !autoMode(s))) return null;
      const autos = sids.filter(s => autoMode(s) === 'auto');
      if (!autos.length) return el('p', { class: 'auto-hint off', text: multiple() ? '勾選的學生都是手動出類題：指派後不會自動出卷。' : '這位學生是手動出類題：指派後不會自動出卷。' });
      return el('p', { class: 'auto-hint' + (auto.skip ? ' off' : '') }, el('label', null,
        el('input', { id: 'auto-once', type: 'checkbox', checked: !auto.skip, disabled: busy || !!pendingAssign || !!batch,
          on: { change: e => { auto.skip = !e.target.checked; render(); } } }),
        el('span', { text: multiple() ? `指派後自動出類題（勾選的 ${sids.length} 位中有 ${autos.length} 位是自動；取消勾選就只指派、不出卷）`
          : '指派後自動出類題（這組取消勾選就只指派、不出卷）' })));
    }
    function middle() {
      const r = rec();
      if (!r) return el('section', { class: 'column selected', id: 'selected-column' }, el('h2', { text: '選一位學生開始' }), el('p', { class: 'muted', text: '查看回報，再從右側挑選下一組積木。' }));
      const d = state(r), total = draft.reduce((sum, i) => sum + (metadata(i)?.duration_s ?? i.duration_s ?? 0), 0);
      const missing = draft.filter(i => typeof (metadata(i)?.duration_s ?? i.duration_s) !== 'number').length;
      const currentId = logic.summaryStatus(r.summary).current?.id;
      const active = d.groups.filter(g => g.status === 'assigned' && !g.complete);
      const completed = d.groups.filter(g => g.status === 'assigned' && g.complete).sort((a, b) => b.seq - a.seq).slice(0, r.completedLimit || 3);
      // 清單分兩段：上「歷史」（最近完成的組＋已收回），下「排隊與進行中」（依摘要順序，可拖曳）。
      const history = logic.orderGroups([...completed, ...(showRecalled ? d.groups.filter(g => g.status === 'recalled') : [])]);
      // queueGroups 回傳的是原始組文件（沒有完成紀錄），顯示要換成 state() 推算過的同一組，否則進度永遠是第 1 個。
      const queue = multiple() ? null : queueGroups(r)?.map(g => d.groups.find(x => x.id === g.id)) ?? null, queued = queue || logic.orderGroups(active);
      const lockedGids = new Set(editProgress().filter(i => i.done).map(i => i.gid));
      return el('section', { class: 'column selected', id: 'selected-column' },
        editing ? el('div', { class: 'editing-banner', role: 'status' }, el('strong', { text: `正在編輯：${groupName(editing.group)}` }), button('結束編輯', endEdit, { disabled: busy || !!pendingEdit })) : null,
        el('div', { class: 'column-title' }, el('h2', { text: multiple() ? '多人指派' : r.name }), el('small', { text: multiple() ? `${checked.size} 位學生` : r.className })),
        !multiple() ? flowPanel(r) : null,
        !multiple() ? quizPanel(r) : null,
        !multiple() ? autoPanel(r) : null,
        !multiple() ? [el('h2', { text: '任務組清單' }),
          button(showRecalled ? '隱藏已收回' : '顯示已收回', () => { showRecalled = !showRecalled; render(); }, { 'aria-pressed': showRecalled }),
          history.length ? el('h3', { class: 'group-section', text: '歷史' }) : null,
          history.map(g => groupRow(g, d, currentId)),
          !r.historyExhausted || d.groups.filter(g => g.status === 'assigned' && g.complete).length > (r.completedLimit || 3) ? button('顯示更早（每次 10 組）', () => historyMore?.()) : null,
          el('h3', { class: 'group-section', text: '排隊與進行中' }),
          autoNextOf(r.videoId) ? el('p', { class: 'muted', id: 'lock-note', text: '這位學生開著「看完自動接下一組」，鎖不會生效，所以不顯示「鎖上／開放這組」；要用鎖請先把開關切到關。' }) : null,
          queued.length >= 2 && queue ? el('p', { class: 'muted', id: 'drag-hint', text: '按住卡片左邊的把手拖曳調整觀看順序，放開就存；拖到最上面就是學生現在要看的組。' }) : null,
          queued.length ? el('ol', { class: 'group-queue', id: 'group-queue' }, queued.map((g, index) => queueItem(g, index, queue, d, currentId)))
            : el('p', { class: 'muted', text: '目前沒有未完成的組。' }),
          d.pending.map(e => {
            const i = d.groups.find(g => g.id === e.groupId)?.items.find(i => i.gid === e.gid) || { gid: e.gid };
            return el('div', { class: 'older-ask' }, el('div', null, el('span', { text: `${place(i)}・${label(i)}・待問` }), el('small', { class: 'viewing', text: viewing(i, d) })), button('已解決', () => resolve(e)));
          })] : null,
        el('section', { class: 'draft' }, el('div', { class: 'column-title' }, el('h3', { text: editing ? '編輯這組' : '新的一組' }), el('small', { text: `${draft.length} / 50 個` })),
          draft.length ? el('p', { class: 'variant-count', text: `本組 ${draft.filter(hasVariant).length} 題講解有類題` }) : null,
          editing ? el('label', { class: 'insert-position' }, '新增積木的位置',
            el('select', { 'aria-label': '插入位置', value: insertBefore ?? '', on: { change: e => { insertBefore = e.target.value === '' ? null : Number(e.target.value); } } },
              el('option', { value: '', text: '加在最後', selected: insertBefore === null }),
              draft.map((i, n) => el('option', { value: i.gid, selected: insertBefore === i.gid, text: `插在第 ${n + 1} 個之前・${label(i)}` })))) : null,
          draft.length > 1 ? button('依講義順序排序', sortDraft, { id: 'sort-draft', class: 'sort-draft', disabled: busy || !!pendingAssign || !!pendingEdit || !!batch, title: '把這組積木排回講義裡原本的先後順序' }) : null,
          !draft.length ? el('p', { class: 'draft-empty', text: '從右欄勾選積木，依勾選順序加入。' }) : el('ol', { class: 'draft-list' }, draft.map((i, index) => {
            const locked = lockedGids.has(i.gid), blocked = busy || !!pendingAssign || !!pendingEdit || !!batch;
            const open = menuGid === i.gid && !blocked && !locked;
            const reachable = (target, after) => { const next = moved(index, target, after); return !!next && canEdit(next, false); };
            const pick = fn => () => { menuGid = null; fn(); render(); };
            // 只有左側兩條橫線的把手可以拖；卡片其他地方（預覽圖、文字）不會誤觸拖移。
            const handle = !blocked && !locked ? el('span', { class: 'drag-handle', draggable: 'true', role: 'img', 'aria-label': `拖移第 ${index + 1} 個積木`, title: '按住這裡拖移，調整順序', on: {
              dragstart: e => { dragFrom = index; closeThumb(); doc.addEventListener?.('dragover', dragScroll); e.dataTransfer.setData('text/plain', String(index)); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setDragImage?.(li, 12, 24); li.classList?.add('dragging'); } } }) : null;
            const li = el('li', { draggable: 'false', class: locked ? 'is-locked' : null, on: {
              dragover: e => { if (dragFrom === null) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; dropMark(dragFrom === index ? null : li, lowerHalf(e, li)); },
              drop: e => { if (dragFrom === null) return; e.preventDefault(); const from = dragFrom, after = lowerHalf(e, li); endDrag(); moveTo(from, index, after); },
              dragend: endDrag } }, handle,
              thumbnail(i), el('div', null, el('strong', { text: label(i) }), el('small', { text: place(i) }),
                locked ? el('small', { class: 'reported-lock', text: '🔒 已有回報紀錄' }) : null,
                !multiple() ? el('small', { class: 'viewing', text: viewing(i, d) }) : null),
              el('div', { class: 'reorder' },
                button('⋮', () => toggleMenu(i.gid), { id: 'menu-' + i.gid, class: 'card-menu-button', disabled: blocked || locked, title: locked ? '已有回報紀錄，位置固定且不能移除' : '更多操作',
                  'aria-haspopup': 'menu', 'aria-expanded': String(open), 'aria-label': `第 ${index + 1} 個積木的選單` }),
                open ? el('div', { class: 'card-menu', role: 'menu' },
                  button('移至頂端', pick(() => moveTo(index, 0, false)), { role: 'menuitem', disabled: !reachable(0, false) }),
                  button('移至底部', pick(() => moveTo(index, draft.length - 1, true)), { role: 'menuitem', disabled: !reachable(draft.length - 1, true) }),
                  button('移除', pick(() => toggle(i, false)), { role: 'menuitem', class: 'danger', 'aria-label': `移除第 ${index + 1} 個積木` })) : null));
            return li;
          })),
          draft.length ? autoHint(r) : null,
          el('div', { class: 'assign-bar' }, el('p', { text: `影片總長 ${duration(total)}${missing ? `（${missing} 個缺長度，未計入）` : ''}` }),
            editing ? [button('儲存這組', saveGroup, { class: 'primary', disabled: busy || !draft.length }),
              button('整組收回', () => changeGroup(editing.group, 'recall'), { disabled: busy || !!pendingEdit })] : [
              button('指派', () => assign(), { id: 'assign-button', class: 'primary', disabled: busy || !draft.length || !!batch || !multiple() && !r.loaded.has('summary') }),
              button('排在後面（預排）', () => assign('append'), { disabled: busy || !draft.length || !!batch })],
            button('存成模板', () => nameDialog('saveTemplate'), { disabled: busy || !draft.length || !!pendingAssign || !!pendingEdit || !!batch }),
            batch ? el('div', null, batch.map(o => el('p', { text: `${o.name}：${o.result === 'success' ? '成功' : o.result === 'failed' ? '失敗' : o.result === 'skipped' ? '無剩餘，未建組' : '待確認'}` })),
              button('只重試失敗的學生', retryBatch, { disabled: busy }), button('結束這次多人指派', () => { batch = null; draft = []; render(); })) : null)));
    }
    async function retryBatch() {
      if (!batch || busy) return;
      // Fixed IDs remain attached even when rebuilding the failed student's confirmation.
      const gen = generation; busy = true;
      try {
        for (const op of batch.filter(o => o.result === 'failed')) {
          const existing = await sdk.getDocFromServer(op.ref); live(gen);
          if (existing.exists()) { op.result = 'success'; continue; }
          const s = await sdk.getDocFromServer(studentRef(op.sid)); live(gen);
          if (s.exists() && s.data().version !== 5) throw new Error('summary');
          const understoodGids = s.exists() ? s.data().understoodGids : [];
          const plan = logic.batchPlan([{ understoodGids }], draft)[0];
          Object.assign(op, { items: plan.items, skipped: plan.skipped, understoodKey: JSON.stringify(understoodGids), result: plan.items.length ? 'pending' : 'skipped' });
        }
        modal = { type: 'batch' };
      } catch (_) { if (gen === generation) fail(retryBatch); }
      finally { if (gen === generation) { busy = false; render(); } }
    }
    function duration(seconds) { return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`; }
    function right() {
      const chapter = chapters.find(c => c.id === chapterKey), catalog = catalogs.get(chapterKey), r = rec();
      const book = chapter?.book || chapters[0]?.book;
      const bookSelect = el('select', { id: 'book-select', 'aria-label': '選擇冊', on: { change: e => chooseChapter(chapters.find(c => c.book === e.target.value).id) } },
        [...new Set(chapters.map(c => c.book))].map(b => el('option', { value: b, text: logic.bookLabel(b) })));
      bookSelect.value = book;
      const chapterSelect = el('select', { id: 'chapter-select', 'aria-label': '選擇章', on: { change: e => chooseChapter(e.target.value) } },
        chapters.filter(c => c.book === book).map(c => el('option', { value: c.id, text: `第 ${c.chapter} 章` })));
      chapterSelect.value = chapterKey;
      const sections = new Map();
      (catalog?.items || []).filter(i => ['focus', 'exa'].includes(i.kind)).forEach(i => {
        if (!sections.has(i.section)) sections.set(i.section, []);
        sections.get(i.section).push({ ...i, book: catalog.book, chapter: catalog.chapter });
      });
      // 游標：沿用上次的 gid；換章後不在清單裡就停在第一列（不改 catalogCursor，換回來還在原位）。
      const listed = [...sections.values()].flat(), cursorGid = listed.some(i => i.gid === catalogCursor) ? catalogCursor : listed[0]?.gid;
      catalogRows = [];
      return el('aside', { class: 'column catalog', id: 'catalog-column' }, el('div', { class: 'column-title' }, el('h2', { text: '選積木' }),
        el('label', { class: 'auto-preview', title: '用 ↑↓ 移動時，停一下就自動顯示那格的大圖；關掉後要看請按 🔍' },
          el('input', { id: 'auto-preview', type: 'checkbox', 'aria-label': '上下鍵自動跳大圖', checked: autoPreview, on: { change: e => setAutoPreview(e.target.checked) } }), '上下鍵自動跳大圖')),
        el('div', { class: 'catalog-selects' }, bookSelect, chapterSelect),
        button('接續上一組', continueLast, { disabled: busy || !selected || multiple() || !!pendingAssign || !!batch }),
        !catalog ? el('p', { class: 'muted', text: chapters.length ? '正在讀取目錄…' : '目前沒有目錄。' }) : null,
        [...sections].map(([section, items]) => el('section', { class: 'catalog-section', id: 'section-' + section }, el('h3', { text: `第 ${section} 節` }),
        templates.filter(t => t.book === book && t.chapter === chapter?.chapter && t.section === section).map(t => el('div', { class: 'template-row' },
          el('strong', { text: t.name }), button('套用', () => applyTemplate(t), { disabled: busy || !selected || !!batch || !!pendingAssign }),
          button('改名', () => nameDialog('renameTemplate', t)), button('刪除', () => deleteTemplate(t)))), items.map(i => {
          const marks = r && !multiple() ? marksFor(r, i.gid) : {};
          const reported = editing && editProgress().some(p => p.gid === i.gid && p.done);
          const locked = reported || !editing && marks.understood && !unlocked.has(i.gid);
          const picked = draft.some(x => x.gid === i.gid), disabled = !selected || busy || !!pendingAssign || !!pendingEdit || !!batch || locked;
          const box = el('input', { id: 'pick-' + i.gid, 'aria-label': i.label, type: 'checkbox', checked: picked, tabindex: '-1',
            disabled, on: { change: e => toggle(i, e.target.checked) } });
          const thumb = thumbnail(i, true);
          // 放大鈕：按了才釘住大圖，再按或 Esc 關。沒圖時跟縮圖一起隱藏（thumbnail 的 hide）。
          const zoom = el('button', { type: 'button', class: 'thumb-zoom', 'aria-label': `放大題圖：${i.label}`, title: '放大題圖（再按一次或 Esc 關閉）', text: '🔍', on: {
            click: () => { setCursor(i.gid); stopAutoPreview(); if (thumbPopup?.pinned && thumbPopup.gid === i.gid) closeThumb(); else thumb.preview('pin'); } } });
          thumb.zoom = zoom;
          const active = i.gid === cursorGid;
          const row = el('div', { class: ['catalog-item', picked && 'is-checked', locked && 'is-locked', disabled && 'is-disabled', active && 'is-active'].filter(Boolean).join(' '),
            id: 'catalog-item-' + i.gid, tabindex: active ? '0' : '-1', 'data-gid': i.gid, on: {
              click: e => catalogClick(e, row, box), keydown: e => catalogKey(e, row, box),
              // 焦點離開選積木欄（Tab 走、點別欄）就收起鍵盤自動跳出的大圖；重畫造成的失焦不算。
              blur: e => { if (rendering || e.relatedTarget?.closest?.('#catalog-column')) return; stopAutoPreview(); if (thumbPopup?.kind === 'auto') closeThumb(); } } },
          box,
          el('span', { class: 'catalog-content' }, thumb, el('span', { class: 'catalog-title' }, el('strong', { text: i.label }), zoom),
            el('small', { text: typeof i.duration_s === 'number' ? duration(i.duration_s) : '長度未提供' })),
          el('span', { class: 'marks' }, marks.understood ? el('small', { class: 'badge ok', text: '已懂' }) : null,
            locked && !reported ? button('解除', () => { setCursor(i.gid); unlocked.add(i.gid); render(); }, { disabled: busy || !!pendingAssign || !!batch, 'aria-label': `解除 ${i.label} 鎖定` }) : null,
            marks.pending ? el('small', { class: 'badge ask', text: '待問' }) : null, marks.assigned ? el('small', { class: 'badge', text: '已指派' }) : null,
            i.has_variant === true ? el('small', { class: 'badge variant', text: '有類題', title: '選題工具可以出這題講解的類題' }) : null));
          row.gid = i.gid; row.thumb = thumb; catalogRows.push(row);
          return row;
        }))));
    }
    function dialog() {
      if (!modal) return null;
      const m = modal;
      return el('dialog', { id: 'assignment-dialog', 'aria-labelledby': 'dialog-title', on: { cancel: e => { e.preventDefault(); if (!busy) cancelDialog(); } } },
        el('h2', { id: 'dialog-title', text: m.type === 'assignment' ? '學生還有未完成的組' : m.type === 'batch' ? '確認多人指派' : m.type === 'quiz' ? '安排小考' : '模板名稱' }),
        m.type === 'quiz' ? [el('p', { text: `這次累積 ${m.count} 題，按確定後從 0 重新算（不能復原）。不會自動出卷，出卷仍在選題工具。` }),
          button('確定', () => { if (selected === m.sid) quizAction('quiz', true); else cancelDialog(); }, { id: 'dialog-quiz', class: 'primary' })] :
        m.type === 'assignment' ? [el('p', { text: `立刻取代目前這組：剩下 ${m.remaining} 個未看的積木會收回。已回報的紀錄會保留。` }),
          button('排在後面', () => assign('append'), { id: 'dialog-append' }), button('立刻取代目前這組', () => assign('replace'), { id: 'dialog-replace' }),
          el('p', { class: 'muted', id: 'dialog-hint', text: '排在後面之後，可以在任務組清單用拖曳把它移到前面。' })]
          : m.type === 'batch' ? [el('p', { text: '每位學生各自排到最後；沒有剩餘積木的學生不建立組。' }),
            el('ul', { class: 'batch-list' }, batch.map(o => el('li', null, el('strong', { text: o.name }),
              el('p', { text: o.result === 'success' ? '已成功，這次不會重複指派' : o.items.length ? `收到：${o.items.map(i => `${place(i)}・${label(i)}`).join('、')}` : '沒有剩餘積木，不建立組' }),
              el('small', { text: `因已看懂略過：${o.skipped.map(i => `${place(i)}・${label(i)}`).join('、') || '無'}` })))), button('確認指派', sendBatch, { id: 'dialog-send', class: 'primary' })]
          : [el('input', { id: 'template-name', 'aria-label': '模板名稱', value: m.name, maxlength: 40, on: { input: e => { m.name = e.target.value; } } }), button('儲存', saveTemplate, { id: 'dialog-save', class: 'primary' })],
        button('取消', () => { if (modal?.type === 'batch' && !batch.some(o => o.result === 'success' || o.result === 'failed')) batch = null; cancelDialog(); }, { id: 'dialog-cancel', disabled: busy }));
    }
    function render() {
      // 拖移或組字中重畫會中斷操作，結束後再補畫。
      if (dragFrom !== null || groupDrag || composing) { renderQueued = true; return; }
      // 選積木欄的大圖（滑鼠停留、鍵盤自動跳）勾選後重畫不關，畫完再看那格還在不在；其他未釘住的照舊關掉。
      if (!thumbPopup?.pinned && !thumbPopup?.catalog) closeThumb();
      // 滑鼠停留的圖：重畫前舊縮圖還被滑鼠指著才保留（新節點的 :hover 要等下一次滑鼠移動才更新）。
      const hovered = thumbPopup?.kind === 'hover' && !!thumbPopup.anchor?.matches?.(':hover');
      thumbObserver?.disconnect(); thumbNodes = [];
      rendering = true;
      try { paint(); } finally { rendering = false; }
      if (thumbPopup?.catalog && !thumbPopup.pinned) {
        const popup = thumbPopup, row = catalogRows.find(r => r.gid === popup.gid);
        if (!row || popup.kind === 'hover' && !hovered) closeThumb();
        else if (popup.kind === 'hover') {
          // 新縮圖沒收過 mouseenter，也就收不到 mouseleave：下一次滑鼠移動時確認還指著，不然就關。
          popup.anchor = row.thumb;
          const check = () => { doc.removeEventListener?.('mousemove', check); if (thumbPopup === popup && !row.thumb.matches?.(':hover')) closeThumb(); };
          doc.addEventListener?.('mousemove', check);
        }
      }
      observeThumbs();
      if (!token) renderSignIn();
    }
    function paint() {
      const focus = doc.activeElement?.id;
      const selection = (focus === 'template-name' || focus === 'student-search' || focus?.startsWith?.('chapter-')) ? [doc.activeElement.selectionStart, doc.activeElement.selectionEnd] : null;
      const scrolls = ['students-column', 'selected-column', 'catalog-column'].map(id => [id, doc.getElementById(id)?.scrollTop || 0]);
      host.replaceChildren(...[el('header', { class: 'topbar' }, el('div', null, el('a', { href: '../', text: '學生儀表板' }), el('h1', { text: '影片指派' })), token ? button('登出', signOut, { disabled: false }) : null),
        error ? el('div', { class: 'error', role: 'alert' }, el('p', { text: error }), button('再試一次', () => { const action = retry; error = ''; retry = null; render(); return action?.(); })) : null,
        message ? el('p', { class: 'notice', role: 'status', text: message }) : null,
        ready && !error ? workerAlert() : null,
        ready && !error ? printPanel() : null,
        ready && !error ? el('div', { class: 'workspace' }, left(), middle(), right()) : null,
        dialog(),
        !token ? el('div', { class: 'login' }, el('h2', { text: '用老師帳號登入' }), el('p', { text: '選學生、挑積木，直接指派下一組。' }), el('div', { id: 'google-signin' })) : null].filter(Boolean));
      scrolls.forEach(([id, top]) => { const node = doc.getElementById(id); if (node) node.scrollTop = top; });
      if (modal) {
        const dialogNode = doc.getElementById('assignment-dialog');
        if (dialogNode && !dialogNode.open) dialogNode.showModal?.();
      }
      if (focus) {
        const target = doc.getElementById(focus); target?.focus({ preventScroll: true });
        if (selection) target?.setSelectionRange?.(...selection);
      }
    }
    function renderSignIn() {
      const box = doc.getElementById('google-signin');
      if (!box) return;
      if (!win.google?.accounts) {
        if (doc.readyState === 'complete') box.replaceChildren(button('重新載入登入', () => win.location.reload()));
        return;
      }
      win.google.accounts.id.initialize({ client_id: CLIENT_ID, callback: r => load(r.credential), auto_select: false });
      win.google.accounts.id.renderButton(box, { theme: 'outline', size: 'large', locale: 'zh-TW' });
    }
    function preview(data) {
      reset(); ready = true; roster = data.students;
      previewMode = true; filter = 'all'; templates = data.templates || [];
      Object.entries(data.catalogs).forEach(([key, value]) => catalogs.set(key, value));
      chapters = Object.entries(data.catalogs).map(([id, c]) => ({ id, book: c.book, chapter: c.chapter }));
      chapterKey = chapters[0]?.id || ''; selected = roster[0]?.videoId || null;
      roster.forEach(s => records.set(s.videoId, { ...s, summary: logic.summaryFrom(s.groups || [], s.events || [], s.summary || {}), groups: s.groups || [], events: s.events || [], loaded: new Set(['summary', 'groups', 'events']), historyExhausted: true }));
      // Read-only fixture. No login, SDK loading, or writes in preview.
      token = 'preview'; sdk = { doc: () => ({}), collection: () => ({}), runTransaction: async () => { throw new Error('preview'); } };
      if (data.quiz) {   // 虛構：已啟用，部分學生有 state
        quiz.enabled = true;
        quiz.exa = new Set([...catalogs.values()].flatMap(c => c.items.filter(i => i.kind === 'exa').map(i => i.gid)));
        roster.forEach(s => quiz.states.set(s.videoId, { data: data.quiz[s.videoId] || null }));
      }
      // 虛構的自動出卷設定與工作（只顯示；預覽不能寫）
      roster.forEach(s => auto.modes.set(s.videoId, data.autoModes?.[s.videoId] === 'auto' ? 'auto' : 'manual'));
      Object.entries(data.autoJobs || {}).forEach(([sid, jobs]) => auto.jobs.set(sid, jobs.map(j => ({ ...j, sid }))));
      auto.jobsLoaded = true; auto.beatLoaded = true; auto.beat = data.autoWorker || null;
      // 虛構的「看完自動接下一組」開關（沒寫＝關）與左欄等開放標記（預覽不監聽，直接看虛構組的 held）
      roster.forEach(s => {
        const on = data.autoNext?.[s.videoId] === true, id = logic.releaseCandidate(records.get(s.videoId).summary, on);
        nextFlow.modes.set(s.videoId, on);
        if (id && (s.groups || []).some(g => g.id === id && g.held === true)) nextFlow.held.set(s.videoId, true);
      });
      draft = data.draft || []; render();
    }
    function init() {
      // Preview mode needs the same Esc / outside-click handling for pinned thumbnails.
      doc.addEventListener?.('keydown', e => { swallowClick = false; if (e.key === 'Escape') { stopAutoPreview(); closeThumb(); closeMenu(); } });
      doc.addEventListener?.('pointerdown', e => {
        const t = e.target;
        swallowClick = false;
        if (!t?.closest?.('.reorder')) closeMenu();
        // 草稿、回報區的縮圖按鈕與目錄放大鈕自己切換釘住；點在大圖本身不關。
        if (!thumbPopup || thumbPopup.contains?.(t) || t?.closest?.('button.thumb-slot, .thumb-zoom')) return;
        if (thumbPopup.pinned) {
          // 釘住時點選積木欄的格子：這一下只關大圖，接著的 click 在捕獲階段吞掉，不會誤勾。
          swallowClick = !!t?.closest?.('.catalog-item');
          closeThumb();
        } else if (!t?.closest?.('.thumb-slot')) closeThumb();
      });
      doc.addEventListener?.('click', e => {
        if (!swallowClick) return;
        swallowClick = false; e.stopPropagation?.(); e.preventDefault?.();
      }, true);
      if (options.preview) { preview(options.preview); return; }
      render(); win.addEventListener('load', renderSignIn, { once: true });
      win.addEventListener('pagehide', () => { reset(); if (sdk) sdk.signOut(sdk.auth).catch(() => {}); });
      win.addEventListener('beforeunload', e => { if (dirty() || busy || pendingEdit) { e.preventDefault(); e.returnValue = ''; } });
      win.setInterval(() => { touchPresence(); if (ready && !busy) render(); }, 30000);
      doc.addEventListener?.('visibilitychange', () => touchPresence(true));
    }
    return { init, load, signOut, select, toggle, move, moveTo, sortDraft, assign, resolve, chooseChapter, preview, checkStudent, cancelDialog, beginEdit, endEdit, saveGroup,
      prepareBatch, sendBatch, retryBatch, changeGroup, deleteGroup, applyTemplate, continueLast, setAutoNext, releaseGroup, lockGroup, moveGroup };
  }
  return { create, quizQualified, quizCount };
});
