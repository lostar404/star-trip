import { sb } from './config.js?v=12';

// ===== 設定 =====

// 星際編號：8 碼，不含容易看錯的 0 O 1 I L
const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
// 假 Email 網域：.invalid 被拒絕時改用 example.com（兩者都是 RFC 2606 保留網域）
const DOMAINS = ['star-trip.invalid', 'star-trip.example.com'];
const TRIP_COLORS = ['#FFC861', '#7FE0C4', '#FF9E7A', '#B9AEFF', '#8EC5FF'];
const AVATAR_COLORS = ['#FF9E7A', '#7FE0C4', '#B9AEFF', '#8EC5FF', '#FFC861', '#F5A3C7'];
const NO_NAV = new Set(['start', 'issued', 'recover', 'setupName', 'loading', 'profile', 'notices', 'scan']);

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const state = { user: null, profile: null, trips: [], screen: null, cleanup: null, dropId: null };

// ===== 小工具 =====
// 給使用者看的提示（直接顯示訊息內容）
class UErr extends Error { }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = sel => $app.querySelector(sel);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};
const session = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch { } },
  del(k) { try { sessionStorage.removeItem(k); } catch { } },
};

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

function genStarId() {
  const buf = new Uint32Array(8); crypto.getRandomValues(buf);
  return Array.from(buf, n => ALPHA[n % ALPHA.length]).join('');
}
const fmtId = c => c.slice(0, 4) + '-' + c.slice(4);
const normId = s => String(s).toUpperCase().replace(/[^0-9A-Z]/g, '');

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}
// 帳號存的是編號的雜湊，不是編號本身
const emailFor = async (code, domain) => (await sha256hex('star-trip|' + code)).slice(0, 40) + '@' + domain;
const pwFor = code => 'st-' + code;

function fmtDate(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return `${y}.${m}.${day}`;
}
function fmtRange(a, b) {
  if (!a && !b) return '日期未定';
  if (a && b) {
    const ys = a.slice(0, 4) === b.slice(0, 4);
    return `${fmtDate(a)} – ${ys ? fmtDate(b).slice(5) : fmtDate(b)}`;
  }
  return fmtDate(a || b);
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function tripStatus(t) {
  if (t.star) return { text: '任務完成', gold: false };
  if (!t.start_date) return { text: '規劃中', gold: false };
  const today = todayStr();
  if (today < t.start_date) {
    const days = Math.round((new Date(t.start_date) - new Date(today)) / 86400000);
    return { text: `T-${days} 天`, gold: true };
  }
  if (!t.end_date || today <= t.end_date) return { text: '航行中', gold: true };
  return { text: '已返航', gold: false };
}
function errText(e) {
  if (e instanceof UErr) return e.message;
  const m = String(e?.message || e || '');
  if (m.includes('INVALID_CODE')) return '找不到這組邀請碼';
  if (m.includes('EXPIRED')) return '邀請碼已過期，請團主重新產生';
  if (m.includes('FULL')) return '這艘太空船已經滿員了，請聯絡團主';
  if (m.includes('NOT_OWNER')) return '只有團主可以這麼做';
  if (m.includes('NO_SESSION')) return '登入失敗：請確認 Supabase 已關閉「Confirm email」';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return '訊號中斷，請檢查網路後再試';
  return '發生錯誤，請稍後再試（' + m.slice(0, 80) + '）';
}
// 按鈕執行中鎖住，錯誤顯示在 .err
async function busy(btn, fn) {
  const err = $('.err');
  if (err) err.textContent = '';
  btn.disabled = true;
  try { await fn(); }
  catch (e) { console.error(e); if (err && document.contains(err)) err.textContent = errText(e); else toast(errText(e)); }
  finally { if (document.contains(btn)) btn.disabled = false; }
}
// 危險操作要按兩次
function twoStep(btn, confirmLabel, fn) {
  const label = btn.textContent;
  btn.addEventListener('click', () => {
    if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = label; busy(btn, fn); return; }
    btn.dataset.armed = '1'; btn.textContent = confirmLabel;
    setTimeout(() => { if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = label; } }, 3500);
  });
}
async function copyText(text, okMsg = '已複製') {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch { prompt('請手動複製：', text); }
}
function avatarHtml(p, cls = '') {
  const name = p?.nickname || '?';
  return `<span class="avatar ${cls}" style="background:${esc(p?.color || '#B9AEFF')}">${esc([...name][0])}</span>`;
}
const backBtn = to => `<button class="icon-btn" data-back="${to}" aria-label="返回"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg></button>`;

// ===== 帳號 =====
function saveStarId(uid, code) { store.set('st.starId', { uid, code }); }
function myStarId() { const s = store.get('st.starId'); return s && s.uid === state.user?.id ? s.code : null; }

async function signUp(nickname) {
  const code = genStarId();
  let lastErr;
  for (const d of DOMAINS) {
    const { data, error } = await sb.auth.signUp({ email: await emailFor(code, d), password: pwFor(code) });
    if (!error) {
      if (!data.session) throw new Error('NO_SESSION');
      state.user = data.user;
      saveStarId(data.user.id, code);
      await createProfile(nickname);
      return code;
    }
    lastErr = error;
    if (!/email/i.test(error.message)) break; // 不是 Email 格式問題就不用換網域
  }
  throw lastErr;
}
async function createProfile(nickname) {
  const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const { data, error } = await sb.from('profiles').insert({ id: state.user.id, nickname, color }).select().single();
  if (error) throw error;
  state.profile = data;
}
async function recover(code) {
  for (const d of DOMAINS) {
    const { data, error } = await sb.auth.signInWithPassword({ email: await emailFor(code, d), password: pwFor(code) });
    if (!error) { state.user = data.user; saveStarId(data.user.id, code); return; }
    if (!/invalid login credentials/i.test(error.message)) throw error;
  }
  throw new UErr('找不到這組星際編號，請確認有沒有打錯');
}
async function loadProfile() {
  const { data, error } = await sb.from('profiles').select('*').eq('id', state.user.id).maybeSingle();
  if (error) throw error;
  state.profile = data;
}
async function loadTrips() {
  const { data, error } = await sb.from('trips')
    .select('id,name,from_code,to_code,start_date,end_date,color,owner_id,created_at,trip_members(role,user_id,joined_at,profiles(nickname,color))')
    .order('created_at', { ascending: false });
  if (error) throw error;
  state.trips = data || [];
  // 自己畫的星星（每個人各自一顆）；還沒建立星星資料表時不影響其他功能
  const { data: stars, error: e2 } = await sb.from('stars').select('trip_id,thumb,created_at,updated_at');
  if (e2) console.warn('stars', e2.message);
  const byTrip = new Map((stars || []).map(x => [x.trip_id, x]));
  state.trips.forEach(t => { t.star = byTrip.get(t.id) || null; });
  const done = state.trips.filter(t => t.star).length;
  const badge = document.getElementById('bankBadge');
  badge.hidden = !done; badge.textContent = done;
}
const tripById = id => state.trips.find(t => t.id === id);
const myRole = t => t?.trip_members?.find(m => m.user_id === state.user.id)?.role;

// ===== 轉場 =====
const $fly = document.getElementById('flyRocket');
const $slice = document.getElementById('slice');
const $navRocket = document.getElementById('navRocket');
let launching = false;
function launch() {
  $fly.classList.remove('go'); void $fly.offsetWidth; $fly.classList.add('go');
  $navRocket.style.opacity = '0';
  setTimeout(() => { $fly.classList.remove('go'); $navRocket.style.opacity = '1'; }, 850);
}
async function rocketHome() {
  if (launching) return;
  launching = true;
  if (state.screen === 'home') { launch(); setTimeout(() => { launching = false; }, 850); return; }
  // 把目前畫面切成左右兩半，火箭劃過後往兩邊退開
  const y = window.scrollY;
  const halves = ['l', 'r'].map(side => {
    const h = document.createElement('div'); h.className = 'half ' + side;
    const inner = document.createElement('div'); inner.style.top = -y + 'px';
    const snap = $app.cloneNode(true); snap.removeAttribute('id');
    inner.appendChild(snap); h.appendChild(inner); document.body.appendChild(h);
    return h;
  });
  window.scrollTo(0, 0);
  await go('home', {}, { quiet: true });
  launch();
  $slice.className = 'slice go';
  setTimeout(() => { halves.forEach(h => h.classList.add('open')); $slice.classList.add('fade'); }, 380);
  setTimeout(() => { halves.forEach(h => h.remove()); $slice.className = 'slice'; launching = false; }, 1150);
}

// ===== 畫面 =====
const screens = {};

screens.loading = () => `<section class="screen" style="justify-content:center;align-items:center"><p class="sub">連線中…</p></section>`;

screens.start = () => `
<section class="screen" style="justify-content:center">
  <div class="planet" aria-hidden="true"></div>
  <img src="rocket.png" alt="" width="96" height="114">
  <p class="eyebrow">STAR TRIP</p>
  <h1>跟朋友一起<br>規劃每一趟航程</h1>
  <p class="sub">不用註冊，取個名字就能出發</p>
  <div><label for="nick">你的暱稱</label><input id="nick" class="input" maxlength="20" placeholder="朋友會看到這個名字" autocomplete="nickname"></div>
  <p class="err"></p>
  <button class="btn" id="goBtn">開始旅程</button>
  <button class="btn sec" id="recBtn">我有星際編號，找回帳號</button>
</section>`;
screens.start.mount = () => {
  $('#recBtn').onclick = () => go('recover');
  $('#goBtn').onclick = e => busy(e.currentTarget, async () => {
    const nick = $('#nick').value.trim();
    if (!nick) throw new UErr('請先輸入暱稱');
    const code = await signUp(nick);
    go('issued', { code });
  });
};

screens.issued = ({ code }) => `
<section class="screen">
  <p class="eyebrow" style="margin-top:40px">YOUR STAR ID</p>
  <h1>這是你的星際編號</h1>
  <p class="sub">換手機或重新登入時，輸入這組編號就能找回你的機票和行程。</p>
  <div class="card gold" style="text-align:center">
    <div class="sub">船員 ${esc(state.profile?.nickname)} 的編號</div>
    <div class="star-id">${fmtId(code)}</div>
    <div class="row"><button class="btn sec" id="cp">複製</button><button class="btn sec" id="img">存成圖片</button></div>
  </div>
  <div class="warn"><b style="color:var(--coral)">請務必存好</b>：編號遺失就無法找回帳號。之後也可以在個人檔案裡再次查看。</div>
  <div class="spacer"></div>
  <button class="btn" id="ok">我存好了，出發</button>
</section>`;
screens.issued.mount = ({ code }) => {
  $('#cp').onclick = () => copyText(fmtId(code), '星際編號已複製');
  $('#img').onclick = () => saveIdImage(code);
  $('#ok').onclick = () => afterLogin();
};

screens.recover = () => `
<section class="screen">
  <div>${backBtn('start')}</div>
  <p class="eyebrow">RECOVER ACCOUNT</p>
  <h1>輸入星際編號</h1>
  <p class="sub">輸入第一次登入時拿到的 8 碼編號，不分大小寫，可以直接貼上。</p>
  <input id="sid" class="input code" maxlength="9" placeholder="XXXX-XXXX" autocapitalize="characters" autocomplete="off" spellcheck="false" aria-label="星際編號">
  <p class="err"></p>
  <div class="note">找不到編號？到舊手機的「個人檔案」裡可以再查看一次。</div>
  <div class="spacer"></div>
  <button class="btn" id="goBtn">找回帳號</button>
</section>`;
screens.recover.mount = () => {
  const inp = $('#sid');
  inp.oninput = () => { const v = normId(inp.value).slice(0, 8); inp.value = v.length > 4 ? fmtId(v) : v; };
  $('#goBtn').onclick = e => busy(e.currentTarget, async () => {
    const code = normId(inp.value);
    if (code.length !== 8 || [...code].some(c => !ALPHA.includes(c))) throw new UErr('星際編號是 8 碼英文加數字，請再確認一次');
    await recover(code);
    await loadProfile();
    if (!state.profile) return go('setupName');
    afterLogin();
  });
};

screens.setupName = () => `
<section class="screen" style="justify-content:center">
  <h1>幫自己取個名字</h1>
  <p class="sub">朋友會看到這個名字</p>
  <input id="nick" class="input" maxlength="20" placeholder="你的暱稱" aria-label="你的暱稱">
  <p class="err"></p>
  <button class="btn" id="goBtn">完成</button>
</section>`;
screens.setupName.mount = () => {
  $('#goBtn').onclick = e => busy(e.currentTarget, async () => {
    const nick = $('#nick').value.trim();
    if (!nick) throw new UErr('請先輸入暱稱');
    await createProfile(nick);
    afterLogin();
  });
};

function ticketHtml(t) {
  const st = tripStatus(t);
  const ms = t.trip_members || [];
  const shown = ms.slice(0, 3).map(m => avatarHtml(m.profiles)).join('');
  const more = ms.length > 3 ? `<span class="avatar" style="background:var(--line);color:var(--text)">+${ms.length - 3}</span>` : '';
  return `<button class="ticket" data-trip="${t.id}">
    <span class="stripe" style="background:${esc(t.color)}"></span>
    <span class="main">
      <span class="route">${esc(t.from_code)}
        <svg width="22" height="14" viewBox="0 0 44 14" aria-hidden="true"><path d="M2 7h30" stroke="#9D8CFF" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/><circle cx="38" cy="7" r="4.5" fill="${esc(t.color)}"/></svg>${esc(t.to_code)}</span>
      <span class="name" style="display:block">${esc(t.name)}</span>
      <span class="date" style="display:block">${fmtRange(t.start_date, t.end_date)}</span>
    </span>
    <span class="perf"></span>
    <span class="stub"><span class="avatars">${shown}${more}</span><span>${ms.length} 位船員</span>${st.gold ? `<b>${st.text}</b>` : `<span>${st.text}</span>`}</span>
  </button>`;
}
// 我已經畫好星星的旅程（新的在前面）
const starredTrips = () => state.trips.filter(t => t.star).sort((a, b) => b.star.created_at.localeCompare(a.star.created_at));
// 塗色頁網址：帶入航程 id 和機票顏色
const paintUrl = t => `paint.html?trip=${t.id}&color=${String(t.color).replace('#', '')}`;

// 星星玻璃瓶：完成的旅程變成星星，顏色就是當初選的機票顏色
const JAR_PATH = 'M66 30 H134 V44 Q134 50 142 54 Q178 66 178 104 V198 Q178 222 154 222 H46 Q22 222 22 198 V104 Q22 66 58 54 Q66 50 66 44 Z';
const STAR_PATH = 'M0,-10 L2.9,-3.6 9.5,-3.1 4.5,1.3 5.9,8.1 0,4.6 -5.9,8.1 -4.5,1.3 -9.5,-3.1 -2.9,-3.6 Z';
function jarHtml(trips, size = 1) {
  const n = trips.length, shown = trips.slice(0, 30);
  // 顏色變深，用來畫星星的厚度
  const darken = (hex, f) => { const v = parseInt(String(hex).slice(1, 7), 16) || 0xFFC861; return '#' + [v >> 16 & 255, v >> 8 & 255, v & 255].map(c => Math.round(c * f).toString(16).padStart(2, '0')).join(''); };
  // 星星從瓶底往上堆，每排錯開一點，看起來比較自然；每顆用「深色厚度＋本體＋光影＋高光」做出立體糖果感
  const stars = shown.map((t, k) => {
    const row = Math.floor(k / 5), col = k % 5;
    const x = 52 + col * 24 + (row % 2 ? 12 : 0) + ((k * 7) % 5) - 2;
    const y = 192 - row * 20 - ((k * 3) % 4);
    const rot = (k * 37) % 72 - 36, c = /^#[0-9A-Fa-f]{6}$/.test(t.color) ? t.color : '#FFC861';
    const drop = t.id === state.dropId ? ' class="drop"' : '';
    // 外層 .js 由物理模擬控制位置和角度；初始位置是整齊堆在瓶底
    const body = `class="js" data-id="${t.id}" data-x="${x}" data-y="${y}" data-a="${rot}" transform="translate(${x} ${y}) rotate(${rot})"`;
    if (t.star?.thumb) return `<g ${body}><g${drop}>
      <image href="${esc(t.star.thumb)}" x="-15" y="-15" width="30" height="30"/></g></g>`;
    return `<g ${body}><g${drop}><g transform="scale(1.25)" filter="url(#glow)">
      <path d="${STAR_PATH}" transform="translate(1.1 1.6)" fill="${darken(c, 0.62)}" stroke="${darken(c, 0.62)}" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="${STAR_PATH}" fill="${c}" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="${STAR_PATH}" fill="url(#shine)"/>
      <ellipse cx="-2.6" cy="-3.6" rx="2.2" ry="1.2" transform="rotate(-30 -2.6 -3.6)" fill="#fff" opacity=".85"/>
    </g></g></g>`;
  }).join('');
  return `<div class="jar" style="height:${250 * size}px">
    <svg viewBox="0 0 200 240" width="${200 * size}" height="${240 * size}" role="img" aria-label="星星玻璃瓶，${n} 顆星星">
      <defs>
        <filter id="glow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        <radialGradient id="shine" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></radialGradient>
        <linearGradient id="glass" x1="0" x2="1"><stop offset="0" stop-color="#B9AEFF" stop-opacity=".18"/><stop offset=".5" stop-color="#B9AEFF" stop-opacity=".05"/><stop offset="1" stop-color="#B9AEFF" stop-opacity=".15"/></linearGradient>
      </defs>
      <rect x="72" y="6" width="56" height="24" rx="6" fill="#C9A27A"/><rect x="72" y="6" width="56" height="7" rx="3" fill="#E0BE96"/>
      <path d="${JAR_PATH}" fill="url(#glass)" stroke="rgba(205,198,255,.65)" stroke-width="2.5"/>
      <clipPath id="jarClip"><path d="${JAR_PATH}"/></clipPath>
      <g clip-path="url(#jarClip)">${stars}</g>
      <path d="M40 100 Q38 150 42 196" stroke="rgba(255,255,255,.35)" stroke-width="6" stroke-linecap="round" fill="none"/>
      <path d="M56 92 Q53 110 55 128" stroke="rgba(255,255,255,.25)" stroke-width="3" stroke-linecap="round" fill="none"/>
      <path d="M66 30 H134" stroke="rgba(205,198,255,.65)" stroke-width="2.5"/>
    </svg>
    <div class="count"><b>${n}</b>顆星星・完成的旅程${n > shown.length ? `（瓶裡顯示最近 ${shown.length} 顆）` : ''}</div>
  </div>`;
}

screens.home = () => {
  const active = state.trips.filter(t => !t.star);
  const done = state.trips.length - active.length;
  const unread = notices().filter(n => n.unread).length;
  return `
<section class="screen">
  <div class="planet" aria-hidden="true"></div>
  <div class="row" style="justify-content:flex-end;margin-bottom:-6px">
    <button class="icon-btn" id="joinBtn" aria-label="登艦（輸入邀請碼）"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3"/><rect x="8" y="8" width="3" height="3" rx=".5"/><rect x="13" y="8" width="3" height="3" rx=".5"/><rect x="8" y="13" width="3" height="3" rx=".5"/><path d="M13 13h3v3"/></svg></button>
    <button class="icon-btn" id="bellBtn" aria-label="通知${unread ? `，${unread} 則未讀` : ''}" style="position:relative">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0112 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 004 0"/></svg>
      ${unread ? `<span class="nav-badge" style="background:var(--coral);top:-4px;right:-4px">${unread}</span>` : ''}
    </button>
  </div>
  <div class="row">
    <button id="meBtn" aria-label="個人檔案" style="background:none;border:none;padding:0;cursor:pointer">${avatarHtml(state.profile, 'lg')}</button>
    <div class="grow"><p class="eyebrow">MISSION CONTROL</p><h1>我的旅行</h1></div>
    <button class="btn" id="newBtn" style="width:auto;height:46px;padding:0 16px;font-size:16px;border-radius:16px">＋ 新航程</button>
  </div>
  <span class="sub">待發射・${active.length} 張登機證</span>
  ${active.length ? active.map(ticketHtml).join('') : `<div class="empty">還沒有任何航程<br>按「＋ 新航程」建立第一張機票，<br>或點右上角的掃碼圖示，輸入朋友給的邀請碼</div>`}
  <button class="card" id="bankBtn" style="text-align:left;color:var(--text);cursor:pointer;margin-top:6px">${jarHtml(starredTrips(), .7)}</button>
</section>`;
};
screens.home.mount = () => {
  $('#meBtn').onclick = () => go('profile');
  $('#newBtn').onclick = () => go('newTrip');
  $('#bellBtn').onclick = () => go('notices');
  $('#joinBtn').onclick = () => go('scan');
  $('#bankBtn').onclick = () => go('bank');
};

// 通知：別人加入了我參加的航程（依加入時間判斷是否未讀）
function notices() {
  if (!state.user) return [];
  const seen = new Date(store.get('st.noticeSeen.' + state.user.id) || 0);
  const list = [];
  for (const t of state.trips) {
    const mine = t.trip_members.find(m => m.user_id === state.user.id);
    if (!mine) continue;
    for (const m of t.trip_members) {
      if (m.user_id === state.user.id || new Date(m.joined_at) <= new Date(mine.joined_at)) continue;
      list.push({ who: m.profiles, trip: t, at: m.joined_at, unread: new Date(m.joined_at) > seen });
    }
  }
  return list.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 50);
}
screens.notices = () => {
  const list = notices();
  return `
<section class="screen">
  <div>${backBtn('home')}</div>
  <p class="eyebrow">NOTIFICATIONS</p>
  <h1>通知</h1>
  ${list.length ? list.map(n => `<button class="card" data-trip="${n.trip.id}" style="display:flex;gap:12px;align-items:center;text-align:left;color:var(--text);cursor:pointer;${n.unread ? 'border-color:var(--coral)' : ''}">
      ${avatarHtml(n.who)}<span class="grow"><b>${esc(n.who?.nickname)}</b> 登上了「${esc(n.trip.name)}」<br><span class="sub">${new Date(n.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></span>
      ${n.unread ? '<span class="chip" style="border-color:var(--coral);color:var(--coral)">新</span>' : ''}</button>`).join('')
      : '<div class="empty">目前沒有通知<br>朋友用邀請碼登上你的航程時，會出現在這裡</div>'}
</section>`;
};
screens.notices.mount = () => { store.set('st.noticeSeen.' + state.user.id, new Date().toISOString()); };

screens.newTrip = () => `
<section class="screen">
  <div>${backBtn('home')}</div>
  <p class="eyebrow">NEW MISSION</p>
  <h1>建立新航程</h1>
  <div><label for="tName">航程名稱</label><input id="tName" class="input" maxlength="40" placeholder="例如：首爾吃吃喝喝"></div>
  <div class="row">
    <div class="grow"><label for="tFrom">出發地代碼</label><input id="tFrom" class="input mono" maxlength="3" value="TPE" autocapitalize="characters" style="letter-spacing:2px;font-weight:700"></div>
    <div class="grow"><label for="tTo">目的地代碼</label><input id="tTo" class="input mono" maxlength="3" placeholder="ICN" autocapitalize="characters" style="letter-spacing:2px;font-weight:700"></div>
  </div>
  <div class="row">
    <div class="grow"><label for="tStart">出發日（選填）</label><input id="tStart" class="input" type="date"></div>
    <div class="grow"><label for="tEnd">回程日（選填）</label><input id="tEnd" class="input" type="date"></div>
  </div>
  <div><label>機票星球顏色</label><div class="swatches">${TRIP_COLORS.map((c, k) => `<button class="swatch" data-color="${c}" aria-label="顏色 ${k + 1}" aria-pressed="${k === 0}" style="background:${c}"></button>`).join('')}</div></div>
  <p class="err"></p>
  <div class="spacer"></div>
  <button class="btn" id="goBtn">建立並產生邀請碼</button>
</section>`;
screens.newTrip.mount = () => {
  let color = TRIP_COLORS[0];
  $app.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
    color = b.dataset.color;
    $app.querySelectorAll('.swatch').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  ['#tFrom', '#tTo'].forEach(s => { const i = $(s); i.oninput = () => { i.value = i.value.toUpperCase().replace(/[^A-Z]/g, ''); }; });
  $('#goBtn').onclick = e => busy(e.currentTarget, async () => {
    const name = $('#tName').value.trim(), from = $('#tFrom').value, to = $('#tTo').value;
    const start = $('#tStart').value || null, end = $('#tEnd').value || null;
    if (!name) throw new UErr('請輸入航程名稱');
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) throw new UErr('出發地和目的地請填 3 個英文字母的代碼，例如 TPE、ICN');
    if (start && end && end < start) throw new UErr('回程日不能早於出發日');
    const { data, error } = await sb.rpc('create_trip', { p_name: name, p_from: from, p_to: to, p_start: start, p_end: end, p_color: color });
    if (error) throw error;
    await loadTrips();
    go('invite', { id: data[0].trip_id });
  });
};

screens.invite = ({ id }, inv) => {
  const t = tripById(id);
  const n = t.trip_members.length;
  const expired = new Date(inv.expires_at) < new Date();
  return `
<section class="screen">
  <div>${backBtn('trip:' + id)}</div>
  <p class="eyebrow">BOARDING PASS</p>
  <h1>登艦邀請函</h1>
  <p class="sub">把邀請碼或連結傳給要一起去的朋友</p>
  <div class="card gold">
    <div class="row" style="justify-content:space-between"><span class="mono" style="font-size:18px;font-weight:700">${esc(t.from_code)} → ${esc(t.to_code)}</span><span class="sub">${esc(t.name)}</span></div>
    <div class="digits" style="margin-top:14px" aria-label="邀請碼 ${inv.code}">${[...inv.code].map(c => `<span>${c}</span>`).join('')}</div>
    <div class="row" style="margin-top:14px;align-items:center">
      <div id="qr" role="img" aria-label="邀請連結 QR code" style="width:96px;height:96px;border-radius:12px;background:#fff;padding:6px;flex-shrink:0"></div>
      <span class="sub">朋友用手機相機掃這個 QR code，就能直接打開邀請連結登艦</span>
    </div>
    <div style="margin-top:14px;padding-top:12px;border-top:1.5px dashed var(--line);font-size:13px;color:${expired ? 'var(--coral)' : 'var(--sub2)'}">
      ${expired ? '已過期，請重新產生' : `有效期限：${new Date(inv.expires_at).toLocaleDateString('zh-TW')}`}・目前 ${n} 人・上限 ${inv.max_members ? inv.max_members + ' 人' : '不限'}
    </div>
  </div>
  <div class="row"><button class="btn sec" id="cpLink">複製連結</button><button class="btn sec" id="share">分享</button></div>
  <div><label for="cap">人數上限（選填）</label><input id="cap" class="input" inputmode="numeric" maxlength="2" placeholder="不限，需要時再輸入人數" value="${inv.max_members ?? ''}"></div>
  <p class="err"></p>
  <button class="btn sec danger" id="regen">重新產生邀請碼</button>
  <div class="spacer"></div>
  <button class="btn" id="done">完成</button>
</section>`;
};
screens.invite.load = async ({ id }) => {
  if (!tripById(id)) await loadTrips();
  const { data, error } = await sb.from('trip_invites').select('*').eq('trip_id', id).single();
  if (error) throw error;
  return data;
};
screens.invite.mount = ({ id }, inv) => {
  const link = `${location.origin}${location.pathname}?join=${inv.code}`;
  const text = `一起登艦吧！「${tripById(id).name}」的邀請碼：${inv.code}`;
  import('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm').then(m => {
    const qr = m.default(0, 'M'); qr.addData(link); qr.make();
    const box = $('#qr'); if (box) { box.innerHTML = qr.createSvgTag(3, 0); const svg = box.querySelector('svg'); svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%'); }
  }).catch(() => { const box = $('#qr'); if (box) box.outerHTML = ''; });
  $('#cpLink').onclick = () => copyText(`${text}\n${link}`, '邀請連結已複製');
  $('#share').onclick = async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Star Trip 登艦邀請', text, url: link }); } catch { } }
    else copyText(`${text}\n${link}`, '邀請連結已複製');
  };
  const cap = $('#cap');
  cap.onchange = () => busy(cap, async () => {
    const v = cap.value.trim();
    const n = tripById(id).trip_members.length;
    let max = null;
    if (v) {
      max = Number(v);
      if (!Number.isInteger(max) || max < 2 || max > 50) throw new UErr('人數上限請填 2 到 50');
      if (max < n) throw new UErr(`目前已經有 ${n} 人，上限不能比這個少`);
    }
    const { error } = await sb.rpc('set_invite_limit', { p_trip: id, p_max: max });
    if (error) throw error;
    toast(max ? `人數上限設為 ${max} 人` : '人數上限改為不限');
    go('invite', { id });
  });
  twoStep($('#regen'), '再按一次：舊碼會立刻失效', async () => {
    const { error } = await sb.rpc('regenerate_invite', { p_trip: id });
    if (error) throw error;
    toast('已產生新的邀請碼');
    go('invite', { id });
  });
  $('#done').onclick = () => go('trip', { id });
};

const ROLE = { owner: '團主', crew: '船員', passenger: '乘客' };
screens.trip = ({ id }) => {
  const t = tripById(id);
  if (!t) return `<section class="screen">${backBtn('home')}<div class="empty">找不到這趟航程，可能已被刪除或你已退出</div></section>`;
  const role = myRole(t);
  const ms = [...t.trip_members].sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : 0));
  return `
<section class="screen">
  <div>${backBtn(t.star ? 'bank' : 'home')}</div>
  ${ticketHtml(t)}
  ${t.star ? `<div class="card row"><img src="${esc(t.star.thumb)}" alt="你為這趟旅程畫的星星" width="72" height="72" style="width:72px;height:72px"><div class="grow"><b>你的星星</b><div class="sub">已收進玻璃瓶・${fmtDate(t.star.created_at.slice(0, 10))}</div></div><a class="chip" href="${paintUrl(t)}" style="text-decoration:none;color:var(--gold);border-color:var(--gold);min-height:32px">重新塗色</a></div>` : ''}
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:4px"><b>船員名單</b>${role === 'owner' ? '<button class="chip" id="inviteBtn" style="background:transparent;color:var(--gold);border-color:var(--gold);cursor:pointer;min-height:32px">＋ 邀請朋友</button>' : ''}</div>
    ${ms.map(m => `<div class="member">${avatarHtml(m.profiles)}<span class="grow">${esc(m.profiles?.nickname)}${m.user_id === state.user.id ? '（你）' : ''}</span>
      ${role === 'owner' && m.role !== 'owner'
        ? `<button class="chip" data-role="${m.user_id}" data-to="${m.role === 'crew' ? 'passenger' : 'crew'}" style="background:transparent;cursor:pointer;min-height:32px">${ROLE[m.role]} ⇄</button>`
        : `<span class="chip">${ROLE[m.role]}</span>`}</div>`).join('')}
  </div>
  <div class="note">行程卡片拖拉、分帳、清單會在下一版加入。</div>
  <p class="err"></p>
  <div class="spacer"></div>
  ${!t.star ? `<a class="btn" href="${paintUrl(t)}">完成旅行，畫一顆星星</a>` : ''}
  ${role === 'owner' ? '<button class="btn sec danger" id="delBtn">刪除航程</button>' : '<button class="btn sec danger" id="leaveBtn">退出航程</button>'}
</section>`;
};
screens.trip.mount = ({ id }) => {
  const t = tripById(id);
  if (!t) return;
  $('#inviteBtn') && ($('#inviteBtn').onclick = () => go('invite', { id }));
  $app.querySelectorAll('[data-role]').forEach(b => b.onclick = () => busy(b, async () => {
    const { error } = await sb.from('trip_members').update({ role: b.dataset.to }).eq('trip_id', id).eq('user_id', b.dataset.role);
    if (error) throw error;
    await loadTrips(); go('trip', { id });
  }));
  $('#delBtn') && twoStep($('#delBtn'), '再按一次：所有人的資料都會刪除', async () => {
    const { error } = await sb.from('trips').delete().eq('id', id);
    if (error) throw error;
    await loadTrips(); toast('航程已刪除'); go('home');
  });
  $('#leaveBtn') && twoStep($('#leaveBtn'), '再按一次確認退出', async () => {
    const { error } = await sb.from('trip_members').delete().eq('trip_id', id).eq('user_id', state.user.id);
    if (error) throw error;
    await loadTrips(); toast('已退出航程'); go('home');
  });
};

screens.join = ({ code = '' }) => `
<section class="screen">
  <div>${backBtn('home')}</div>
  <p class="eyebrow">JOIN MISSION</p>
  <h1>輸入登艦密碼</h1>
  <p class="sub">跟朋友要 6 位數字邀請碼，或直接點朋友傳的連結</p>
  <input id="code" class="input code" inputmode="numeric" maxlength="6" placeholder="••••••" autocomplete="one-time-code" value="${esc(code)}" aria-label="邀請碼">
  <p class="err"></p>
  <div id="preview"></div>
  <button class="btn sec" id="scanBtn">改用相機掃描 QR code</button>
  <div class="spacer"></div>
  <button class="btn" id="goBtn">下一步</button>
</section>`;
screens.join.mount = ({ code = '' }) => {
  const inp = $('#code'), btn = $('#goBtn'), box = $('#preview');
  $('#scanBtn').onclick = () => go('scan');
  let found = null;
  const check = () => busy(btn, async () => {
    found = null; box.innerHTML = ''; btn.textContent = '下一步';
    if (!/^\d{6}$/.test(inp.value)) throw new UErr('邀請碼是 6 位數字');
    const { data, error } = await sb.rpc('preview_invite', { p_code: inp.value });
    if (error) throw error;
    const p = data[0];
    found = p;
    box.innerHTML = `<div class="card" style="border-style:dashed">
      <div class="mono" style="font-size:22px;font-weight:700">${esc(p.from_code)} → ${esc(p.to_code)}</div>
      <div style="font-weight:700;margin-top:2px">${esc(p.name)}</div>
      <div class="sub">${fmtRange(p.start_date, p.end_date)}・團主 ${esc(p.owner_nickname)}・目前 ${p.member_count} 人</div></div>`;
    btn.textContent = p.already_member ? '你已經在這趟航程裡了，前往查看' : '登艦';
  });
  inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 6); found = null; box.innerHTML = ''; btn.textContent = '下一步'; if (inp.value.length === 6) check(); };
  btn.onclick = () => {
    if (!found) return check();
    busy(btn, async () => {
      const { data, error } = await sb.rpc('join_trip', { p_code: inp.value });
      if (error) throw error;
      await loadTrips();
      if (found.already_member) return go('trip', { id: data });
      go('welcome', { id: data });
    });
  };
  if (code.length === 6) check();
};

// ===== 掃描 QR code =====
// 從掃到的內容取出 6 位數字邀請碼（邀請連結或純數字都可以）
function codeFromScan(text) {
  const t = String(text).trim();
  if (/^\d{6}$/.test(t)) return t;
  try { const c = new URL(t).searchParams.get('join'); if (c && /^\d{6}$/.test(c)) return c; } catch { }
  return null;
}
screens.scan = () => `
<section class="scan">
  <video id="cam" playsinline muted autoplay aria-label="相機畫面"></video>
  <div class="scan-frame" aria-hidden="true"></div>
  <div class="scan-top">${backBtn('home')}<span class="sub" style="color:#fff">對準邀請函上的 QR code</span></div>
  <div class="scan-bottom">
    <p class="err" id="scanMsg" style="text-align:center"></p>
    <button class="btn sec" id="manual">改用手動輸入</button>
  </div>
</section>`;
screens.scan.mount = () => {
  const video = $('#cam'), msg = $('#scanMsg');
  let stream = null, timer = null, stopped = false, decode = null;
  const stop = () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
  state.cleanup = stop;
  $('#manual').onclick = () => go('join');
  const fail = text => { msg.textContent = text; };
  if (!navigator.mediaDevices?.getUserMedia) return fail('這個瀏覽器無法開啟相機，請改用 Safari 或 Chrome 開啟，或改用手動輸入');
  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (e) {
      return fail(e.name === 'NotAllowedError' ? '沒有相機權限，請到瀏覽器設定允許使用相機，或改用手動輸入' : '無法開啟相機，請改用手動輸入');
    }
    if (stopped) return stop();
    video.srcObject = stream;
    try { await video.play(); } catch { }
    // 優先用瀏覽器內建辨識，沒有的話載入 jsQR
    if ('BarcodeDetector' in window) {
      try { const det = new BarcodeDetector({ formats: ['qr_code'] }); decode = async () => (await det.detect(video))[0]?.rawValue; } catch { }
    }
    if (!decode) {
      try {
        const jsQR = (await import('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm')).default;
        const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
        decode = async () => {
          const w = video.videoWidth, h = video.videoHeight;
          if (!w) return null;
          const k = Math.min(1, 640 / w); cv.width = w * k; cv.height = h * k;
          g.drawImage(video, 0, 0, cv.width, cv.height);
          return jsQR(g.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height)?.data;
        };
      } catch { return fail('掃描元件載入失敗，請改用手動輸入'); }
    }
    const tick = async () => {
      if (stopped) return;
      let text = null;
      try { text = await decode(); } catch { }
      if (text) {
        const code = codeFromScan(text);
        if (code) { stop(); return go('join', { code }); }
        fail('這不是登艦邀請碼，請掃描邀請函上的 QR code');
      }
      timer = setTimeout(tick, 200);
    };
    tick();
  })();
};

screens.welcome = ({ id }) => {
  const t = tripById(id);
  return `
<section class="screen" style="text-align:center;align-items:center">
  <p class="eyebrow" style="margin-top:60px">WELCOME ABOARD</p>
  <h1>歡迎登艦！</h1>
  <div style="width:100%;margin-top:10px">${ticketHtml(t)}</div>
  <span class="chip" style="border-color:var(--mint);color:var(--mint)">你的身份：${ROLE[myRole(t)]}</span>
  <p class="sub">這張機票已經出現在你的首頁了</p>
  <div class="spacer"></div>
  <button class="btn" id="goBtn">查看航程</button>
</section>`;
};
screens.welcome.mount = ({ id }) => { $('#goBtn').onclick = () => go('trip', { id }); };

screens.bank = () => {
  const done = starredTrips();
  return `
<section class="screen">
  <p class="eyebrow" style="color:var(--purple)">TICKET BANK</p>
  <h1>機票存錢筒</h1>
  ${jarHtml(done)}
  ${done.length && tiltNeedsPermission && !store.get('st.tilt') && !reduceMotion ? '<button class="btn sec small" id="tiltBtn">開啟傾斜效果：傾斜手機，星星會在瓶裡滾動</button>' : ''}
  ${done.length ? `<div class="grid2">${done.map((t, k) => `<button class="mini" data-trip="${t.id}" style="${k === 0 ? 'border-color:var(--gold)' : ''};display:flex;gap:8px;align-items:center">
      <img src="${esc(t.star.thumb)}" alt="" width="44" height="44" style="width:44px;height:44px;flex-shrink:0">
      <span style="min-width:0"><div class="r" style="font-size:15px">${esc(t.from_code)} → ${esc(t.to_code)}</div><div class="n">${esc(t.name)}</div>
      <div class="d">${fmtDate(t.star.created_at.slice(0, 10)).slice(0, 7)}・${t.trip_members.length} 位船員</div></span></button>`).join('')}</div>`
      : '<div class="empty">還沒有完成的旅程<br>旅行結束後，在航程頁按「完成旅行」<br>幫這趟旅程畫一顆星星，收進玻璃瓶裡</div>'}
</section>`;
};

screens.bank.mount = () => {
  const b = $('#tiltBtn');
  if (b) b.onclick = async () => { if (await enableTilt()) { b.remove(); toast('傾斜手機看看吧！'); } else toast('沒有取得權限，可以到設定裡允許「動作與方向」'); };
};

screens.profile = () => {
  const code = myStarId();
  return `
<section class="screen">
  <div>${backBtn('home')}</div>
  <p class="eyebrow">PROFILE</p>
  <div class="row">${avatarHtml(state.profile, 'lg')}<div class="grow"><h1 style="font-size:24px">${esc(state.profile.nickname)}</h1><span class="sub">${state.trips.length} 趟航程</span></div></div>
  <div><label for="nick">暱稱</label><div class="row"><input id="nick" class="input grow" maxlength="20" value="${esc(state.profile.nickname)}"><button class="btn sec" id="saveNick" style="width:auto;padding:0 18px">儲存</button></div></div>
  <div class="card gold" style="text-align:center">
    <div class="sub">我的星際編號</div>
    ${code ? `<div class="star-id" id="sid" data-code="${code}">••••-••••</div>
      <div class="row"><button class="btn sec small" id="showId">顯示</button><button class="btn sec small" id="cp">複製</button><button class="btn sec small" id="img">存成圖片</button></div>`
      : '<p class="sub" style="margin-top:8px">這台裝置沒有保存你的編號。<br>請用你之前存下的編號，或到其他登入中的裝置查看。</p>'}
  </div>
  <p class="err"></p>
  <div class="spacer"></div>
  <div class="warn">登出後要用星際編號才能再登入，${code ? '請先確認編號已經存好。' : '這台裝置沒有保存編號，請確認你手上有編號再登出。'}</div>
  <button class="btn sec danger" id="logout">登出</button>
</section>`;
};
screens.profile.mount = () => {
  const code = myStarId();
  if (code) {
    $('#showId').onclick = e => { const s = $('#sid'); const shown = s.textContent !== '••••-••••'; s.textContent = shown ? '••••-••••' : fmtId(code); e.currentTarget.textContent = shown ? '顯示' : '隱藏'; };
    $('#cp').onclick = () => copyText(fmtId(code), '星際編號已複製');
    $('#img').onclick = () => saveIdImage(code);
  }
  $('#saveNick').onclick = e => busy(e.currentTarget, async () => {
    const nick = $('#nick').value.trim();
    if (!nick) throw new UErr('暱稱不能是空的');
    const { data, error } = await sb.from('profiles').update({ nickname: nick }).eq('id', state.user.id).select().single();
    if (error) throw error;
    state.profile = data; await loadTrips(); toast('暱稱已更新'); go('profile');
  });
  twoStep($('#logout'), '再按一次確認登出', async () => {
    await sb.auth.signOut();
    store.del('st.starId');
    Object.assign(state, { user: null, profile: null, trips: [] });
    go('start');
  });
};

// 星際編號存成圖片
function saveIdImage(code) {
  const c = document.createElement('canvas'); c.width = 900; c.height = 520;
  const g = c.getContext('2d');
  g.fillStyle = '#0B1026'; g.fillRect(0, 0, 900, 520);
  g.strokeStyle = '#FFC861'; g.lineWidth = 4; g.beginPath(); if (g.roundRect) g.roundRect(40, 40, 820, 440, 36); else g.rect(40, 40, 820, 440); g.stroke();
  g.textAlign = 'center';
  g.fillStyle = '#FFC861'; g.font = '700 30px "Space Grotesk", sans-serif'; g.fillText('STAR TRIP · STAR ID', 450, 140);
  g.fillStyle = '#A7AED6'; g.font = '28px "Noto Sans TC", sans-serif'; g.fillText(`船員 ${state.profile?.nickname || ''} 的星際編號`, 450, 205);
  g.fillStyle = '#FFC861'; g.font = '700 96px "Space Grotesk", sans-serif'; g.fillText(fmtId(code), 450, 320);
  g.fillStyle = '#C4CAE8'; g.font = '24px "Noto Sans TC", sans-serif'; g.fillText('換手機或重新登入時輸入這組編號，遺失無法找回', 450, 410);
  c.toBlob(async blob => {
    const file = new File([blob], 'star-id.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: '我的星際編號' }); return; } catch { } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'star-id.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
}

// ===== 瓶子裡的星星：跟著手機傾斜的物理模擬 =====
// 座標都是瓶子 SVG 的座標（寬 200、高 240）；瓶身內部用圓角矩形近似
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const tiltNeedsPermission = typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';
const JAR = { cx: 100, cy: 138, hx: 74, hy: 80, r: 28 };   // 瓶身內部：x 26～174、y 58～218
const STAR_R = 13, GRAVITY = 1100;
const sim = new Map();                 // 每顆星星（依航程 id）的位置、速度、角度；切換頁面也保留
const grav = { x: 0, y: 1 };           // 重力方向（還沒有手機角度時固定朝下）
let tiltOn = false, physOn = false, lastT = 0;
function onOrient(e) {
  if (e.beta == null) return;
  const b = e.beta * Math.PI / 180, g = (e.gamma || 0) * Math.PI / 180;
  grav.x = Math.sin(g) * Math.cos(b);   // 左右傾斜：往低的一邊
  grav.y = Math.sin(b);                 // 直立時朝下，倒過來就朝上
}
// 圓角矩形的距離場：內部為負值
function jarDist(x, y) {
  const qx = Math.abs(x - JAR.cx) - (JAR.hx - JAR.r), qy = Math.abs(y - JAR.cy) - (JAR.hy - JAR.r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - JAR.r;
}
// 先移動、再把重疊和穿出瓶壁的位置修正回來，最後用實際移動距離算出速度：堆疊時會自然靜止，不會抖動
function step(bodies, dt) {
  for (const b of bodies) {
    b.px = b.x; b.py = b.y;
    b.vx += grav.x * GRAVITY * dt; b.vy += grav.y * GRAVITY * dt;
    b.x += b.vx * dt; b.y += b.vy * dt;
  }
  for (let it = 0; it < 4; it++) {
    // 星星互相不重疊
    for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i], c = bodies[j], dx = c.x - a.x, dy = c.y - a.y, d = Math.hypot(dx, dy) || 0.01, min = STAR_R * 2;
      if (d >= min) continue;
      const nx = dx / d, ny = dy / d, push = (min - d) / 2;
      a.x -= nx * push; a.y -= ny * push; c.x += nx * push; c.y += ny * push;
    }
    // 不穿出瓶壁
    for (const b of bodies) {
      const d = jarDist(b.x, b.y);
      if (d <= -STAR_R) { b.touch = null; continue; }
      const e = 0.5, nx = jarDist(b.x + e, b.y) - jarDist(b.x - e, b.y), ny = jarDist(b.x, b.y + e) - jarDist(b.x, b.y - e);
      const len = Math.hypot(nx, ny) || 1;
      b.touch = { x: nx / len, y: ny / len };
      b.x -= b.touch.x * (d + STAR_R); b.y -= b.touch.y * (d + STAR_R);
    }
  }
  for (const b of bodies) {
    b.vx = (b.x - b.px) / dt * 0.998; b.vy = (b.y - b.py) / dt * 0.998;
    // 貼著瓶壁滑動時跟著滾動旋轉；在空中慢慢停止旋轉
    if (b.touch) b.w = (b.vx * -b.touch.y + b.vy * b.touch.x) / STAR_R; else b.w *= 0.98;
    b.a += b.w * dt * 57.3;
  }
}
function physLoop(t) {
  const dt = Math.min(1 / 30, lastT ? (t - lastT) / 1000 : 0); lastT = t;
  const els = document.querySelectorAll('.jar .js');
  if (els.length && dt > 0) {
    const bodies = [...els].map(el => {
      let b = sim.get(el.dataset.id);
      if (!b) { b = { x: +el.dataset.x, y: +el.dataset.y, a: +el.dataset.a, vx: 0, vy: 0, w: 0 }; sim.set(el.dataset.id, b); }
      b.el = el; return b;
    });
    step(bodies, dt / 2); step(bodies, dt / 2);
    for (const b of bodies) b.el.setAttribute('transform', `translate(${b.x.toFixed(1)} ${b.y.toFixed(1)}) rotate(${b.a.toFixed(1)})`);
  }
  requestAnimationFrame(physLoop);
}
function startPhysics() { if (physOn || reduceMotion) return; physOn = true; requestAnimationFrame(physLoop); }
function startTilt() {
  if (tiltOn || reduceMotion) return;
  tiltOn = true; addEventListener('deviceorientation', onOrient); startPhysics();
}
// iPhone 要使用者按過才能取得手機角度
async function enableTilt() {
  if (tiltNeedsPermission) {
    try { if (await DeviceOrientationEvent.requestPermission() !== 'granted') return false; } catch { return false; }
  }
  store.set('st.tilt', true); startTilt(); return true;
}

// ===== 路由 =====
async function go(name, params = {}, opts = {}) {
  const sc = screens[name];
  let extra;
  if (sc.load) {
    try { extra = await sc.load(params); }
    catch (e) { console.error(e); toast(errText(e)); return; }
  }
  if (state.cleanup) { try { state.cleanup(); } catch { } state.cleanup = null; }
  state.screen = name;
  $app.classList.toggle('no-nav', NO_NAV.has(name));
  $nav.hidden = NO_NAV.has(name);
  $app.innerHTML = sc(params, extra);
  if (!opts.quiet) window.scrollTo(0, 0);
  // 共用：返回鍵、機票點擊
  $app.querySelectorAll('[data-back]').forEach(b => b.onclick = () => {
    const [to, id] = b.dataset.back.split(':');
    go(to, id ? { id } : {});
  });
  $app.querySelectorAll('[data-trip]').forEach(b => b.onclick = () => go('trip', { id: b.dataset.trip }));
  sc.mount?.(params, extra);
}

async function afterLogin() {
  try { await loadTrips(); } catch (e) { toast(errText(e)); }
  const pending = session.get('st.pendingJoin');
  if (pending) { session.del('st.pendingJoin'); return go('join', { code: pending }); }
  // 從塗色頁回來：剛畫好的星星掉進瓶子；或是直接打開某趟航程
  const back = session.get('st.return');
  if (back) {
    session.del('st.return');
    const [kind, id] = back.split(':');
    if (kind === 'star' && tripById(id)) { state.dropId = id; toast('任務完成！星星已收進玻璃瓶'); go('bank'); setTimeout(() => { state.dropId = null; }, 1500); return; }
    if (kind === 'open' && tripById(id)) return go('trip', { id });
  }
  go('home');
}

$nav.addEventListener('click', e => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.go === 'home') rocketHome();
  else go(b.dataset.go);
});

// ===== 啟動 =====
// 物理模擬一開始就跑（重力朝下，星星會自然堆在瓶底）；Android 直接接上手機角度，iPhone 允許過一次後，之後點一下畫面就自動接上
startPhysics();
if (!tiltNeedsPermission) startTilt();
else if (store.get('st.tilt')) document.addEventListener('click', () => enableTilt(), { once: true });

(async function boot() {
  const url = new URL(location.href);
  const j = url.searchParams.get('join');
  if (j && /^\d{6}$/.test(j)) session.set('st.pendingJoin', j);
  const st = url.searchParams.get('star'), op = url.searchParams.get('open');
  if (st) session.set('st.return', 'star:' + st); else if (op) session.set('st.return', 'open:' + op);
  if (j || st || op) { ['join', 'star', 'open'].forEach(k => url.searchParams.delete(k)); history.replaceState(null, '', url.pathname + url.search + url.hash); }
  go('loading');
  try {
    const { data } = await sb.auth.getSession();
    if (!data.session) return go('start');
    state.user = data.session.user;
    await loadProfile();
    if (!state.profile) return go('setupName');
    afterLogin();
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<section class="screen" style="justify-content:center;text-align:center"><p class="err">${esc(errText(e))}</p><button class="btn sec" onclick="location.reload()">重新整理</button></section>`;
  }
})();
