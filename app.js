import { sb } from './config.js?v=12';

// ===== 設定 =====

// 星際編號：8 碼，不含容易看錯的 0 O 1 I L
const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
// 假 Email 網域：.invalid 被拒絕時改用 example.com（兩者都是 RFC 2606 保留網域）
const DOMAINS = ['star-trip.invalid', 'star-trip.example.com'];
const TRIP_COLORS = ['#FFC861', '#7FE0C4', '#FF9E7A', '#B9AEFF', '#8EC5FF'];
const AVATAR_COLORS = ['#FF9E7A', '#7FE0C4', '#B9AEFF', '#8EC5FF', '#FFC861', '#F5A3C7'];
const NO_NAV = new Set(['privacy', 'guest', 'start', 'issued', 'recover', 'setupName', 'loading', 'profile', 'notices', 'scan']);

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const state = { user: null, profile: null, trips: [], screen: null, cleanup: null, dropId: null, items: {}, mem: {}, money: {}, check: {}, requests: [], offline: false, chan: null, tripView: null };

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
  if (isNetErr(m)) return state.offline ? '目前離線，連上網路後再試' : '訊號中斷，請檢查網路後再試';
  if (m.includes('PENDING')) return '已送出加入申請，等團主同意';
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
// 頭像：選了太空動物就顯示圖片，沒選就用暱稱第一個字＋代表色
const AVATARS = ['cat', 'bunny', 'shiba', 'penguin', 'panda', 'fox', 'otter', 'sheep', 'chick', 'whale', 'bear', 'penguin2'];
const avatarSrc = n => `avatars/${String(n).padStart(2, '0')}-${AVATARS[n - 1]}.webp`;
function avatarHtml(p, cls = '') {
  const name = p?.nickname || '?';
  if (p?.avatar >= 1 && p.avatar <= AVATARS.length) return `<span class="avatar img ${cls}" style="background-image:url(${avatarSrc(p.avatar)})" role="img" aria-label="${esc(name)}"></span>`;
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

// ===== 離線：每次成功讀到的資料存一份在手機上；沒網路時改用上次的資料，只能看不能改 =====
const isNetErr = e => /Failed to fetch|NetworkError|Load failed|network|fetch failed/i.test(String(e?.message || e || ''));
function snapSave(k, v) { try { localStorage.setItem('st.c.' + k, JSON.stringify(v)); } catch { } }
function snapLoad(k) { try { return JSON.parse(localStorage.getItem('st.c.' + k)); } catch { return null; } }
function goneOffline() { if (state.offline) return; state.offline = true; document.body.classList.add('offline'); }
addEventListener('offline', goneOffline);
addEventListener('online', () => {
  if (!state.offline) return;
  state.offline = false; document.body.classList.remove('offline');
  toast('已恢復連線');
  if (!state.user) return;
  loadTrips().then(() => { const v = state.tripView; if (state.screen === 'trip' && v) scheduleTripRefresh(v.id, true); else if (state.screen === 'home') go('home', {}, { quiet: true }); }).catch(() => { });
});
async function loadProfile() {
  const { data, error } = await sb.from('profiles').select('*').eq('id', state.user.id).maybeSingle();
  if (error) { if (isNetErr(error) && snapLoad('profile')) { state.profile = snapLoad('profile'); goneOffline(); return; } throw error; }
  state.profile = data; if (data) snapSave('profile', data);
}
async function loadTrips() {
  const { data, error } = await sb.from('trips')
    .select('*,trip_members(role,user_id,joined_at,profiles(*))')
    .order('created_at', { ascending: false });
  if (error) {
    if (isNetErr(error) && snapLoad('trips')) { state.trips = snapLoad('trips'); state.requests = snapLoad('requests') || []; goneOffline(); return; }
    throw error;
  }
  state.trips = data || [];
  // 自己畫的星星（每個人各自一顆）；還沒建立星星資料表時不影響其他功能
  const { data: stars, error: e2 } = await sb.from('stars').select('trip_id,thumb,created_at,updated_at');
  if (e2) console.warn('stars', e2.message);
  const byTrip = new Map((stars || []).map(x => [x.trip_id, x]));
  state.trips.forEach(t => { t.star = byTrip.get(t.id) || null; });
  // 加入申請：別人申請加入我的航程、我申請加入別人的；還沒建立資料表時不影響其他功能
  const { data: reqs, error: e3 } = await sb.from('join_requests').select('trip_id,user_id,trip_name,created_at,profiles(*)').order('created_at');
  state.requests = e3 ? [] : reqs || [];
  snapSave('trips', state.trips); snapSave('requests', state.requests);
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
// 整個 App 在 body 裡捲動（不是整個視窗），iOS 回彈時底部選單才不會被拖走
const $scroll = document.body;
// iOS Safari 要有觸控監聽，按鈕的按下效果（:active）才會出現
document.addEventListener('touchstart', () => { }, { passive: true });
async function rocketHome() {
  if (launching) return;
  launching = true;
  if (state.screen === 'home') { launch(); setTimeout(() => { launching = false; }, 850); return; }
  // 把目前畫面切成左右兩半，火箭劃過後往兩邊退開
  const y = $scroll.scrollTop;
  const halves = ['l', 'r'].map(side => {
    const h = document.createElement('div'); h.className = 'half ' + side;
    const inner = document.createElement('div'); inner.style.top = -y + 'px';
    const snap = $app.cloneNode(true); snap.removeAttribute('id');
    inner.appendChild(snap); h.appendChild(inner); document.body.appendChild(h);
    return h;
  });
  $scroll.scrollTop = 0;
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
  <p class="sub" style="text-align:center;font-size:12px;margin:0">開始使用即表示你同意<a href="#" data-privacy style="color:var(--gold)">隱私權政策</a></p>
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
  // 機票右側最多放 3 顆：超過 3 人時顯示 2 位＋「+N」
  const cut = ms.length > 3 ? 2 : 3;
  const shown = ms.slice(0, cut).map(m => avatarHtml(m.profiles)).join('');
  const more = ms.length > 3 ? `<span class="avatar" style="background:var(--line);color:var(--text)">+${ms.length - cut}</span>` : '';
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

// ===== 許願小瓶串：完成的旅程裝進小瓶，掛成一串 =====
const STAR_PATH = 'M0,-10 L2.9,-3.6 9.5,-3.1 4.5,1.3 5.9,8.1 0,4.6 -5.9,8.1 -4.5,1.3 -9.5,-3.1 -2.9,-3.6 Z';
const VIAL_BODY = 'M-9,62 C-9,70 -30,76 -30,98 L-30,150 Q-30,170 -12,171 L12,171 Q30,170 30,150 L30,98 C30,76 9,70 9,62 Z';
const hexMix = (hex, f, to = 0) => { const v = parseInt(String(hex).slice(1, 7), 16) || 0xFFC861; return '#' + [v >> 16 & 255, v >> 8 & 255, v & 255].map(c => Math.round(to ? c + (255 - c) * f : c * f).toString(16).padStart(2, '0')).join(''); };
const tripColor = t => /^#[0-9A-Fa-f]{6}$/.test(t.color) ? t.color : '#FFC861';
const tripYear = t => (t.start_date || t.star.created_at).slice(0, 4);
// 一個小瓶（以吊繩的掛點為原點，往下長）
function vialSvg(t, k, sel) {
  const c = tripColor(t), light = hexMix(c, .3, 1);
  const dust = Array.from({ length: 9 }, (_, i) => `<circle cx="${-18 + (i * 11 + k * 5) % 36}" cy="${162 - (i * 5) % 7}" r="${1 + (i % 3) * .5}" fill="${light}" opacity=".9"/>`).join('');
  const starInside = t.star?.thumb
    ? `<image href="${esc(t.star.thumb)}" x="-19" y="101" width="38" height="38"/>`
    : `<g transform="translate(0 120) scale(1.75)" filter="url(#vglow)"><path d="${STAR_PATH}" fill="${c}" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/></g>`;
  const label = [...(t.name || t.to_code)].slice(0, 4).join('');
  const date = (t.start_date || t.star.created_at).slice(0, 7).replace('-', '.');
  return `${sel ? `<ellipse cx="0" cy="118" rx="52" ry="70" fill="${c}" opacity=".25" filter="url(#vsoft)"/>` : ''}
    <path d="M0,0 L0,30" stroke="#B88B5E" stroke-width="1.6"/>
    <rect x="-11" y="28" width="22" height="22" rx="5" fill="url(#vcork)"/><path d="M-7 33 h3 M2 36 h4 M-5 42 h3 M3 45 h3" stroke="#8A5E3A" stroke-width="1.2" stroke-linecap="round"/>
    <rect x="-13" y="46" width="26" height="7" rx="3.5" fill="rgba(220,215,255,.22)" stroke="rgba(230,226,255,.75)" stroke-width="1.4"/>
    <rect x="-9" y="52" width="18" height="12" fill="rgba(220,215,255,.12)" stroke="rgba(230,226,255,.6)" stroke-width="1.2"/>
    <path d="M-10 54 Q0 57 10 54 M-10 57 Q0 60 10 57 M-10 60 Q0 63 10 60" stroke="#C9A27A" stroke-width="1.6" fill="none"/>
    <path d="${VIAL_BODY}" fill="url(#vglass)" stroke="rgba(230,226,255,.8)" stroke-width="1.6"/>
    <path d="${VIAL_BODY}" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="5" transform="translate(0 2) scale(.9 .97)"/>
    ${dust}<ellipse cx="0" cy="164" rx="22" ry="4" fill="${c}" opacity=".18"/>
    ${starInside}
    <path d="M-20 168 Q0 174 20 168" stroke="rgba(255,255,255,.35)" stroke-width="3" fill="none" stroke-linecap="round"/>
    <path d="M-22 96 Q-25 125 -22 152" stroke="rgba(255,255,255,.5)" stroke-width="4" fill="none" stroke-linecap="round"/>
    <circle cx="-19" cy="88" r="2" fill="#fff" opacity=".7"/><path d="M22 104 Q24 120 22 132" stroke="rgba(255,255,255,.22)" stroke-width="2" fill="none" stroke-linecap="round"/>
    <path d="M9 58 Q22 66 26 80" stroke="#B88B5E" stroke-width="1" fill="none"/>
    <g transform="translate(26 80) rotate(14)"><path d="M0,-6 L44,-6 L44,20 L0,20 L-7,7 Z" fill="#E9D3B5" stroke="#C9A27A" stroke-width="1"/>
      <circle cx="-1" cy="7" r="2.6" fill="#0B1026" stroke="#C9A27A" stroke-width="1"/>
      <text x="22" y="6" text-anchor="middle" font-size="10" font-weight="700" fill="#5A3B22">${esc(label)}</text>
      <text x="22" y="16" text-anchor="middle" font-family="Space Grotesk" font-size="7" fill="#7A5A3A">${date}</text></g>`;
}
// 一整串（可以左右捲動）；mini 是首頁用的小尺寸
function vialsHtml(trips, { mini = false, sel = null } = {}) {
  const sc = mini ? .78 : 1.12, gap = mini ? 92 : 120, x0 = mini ? 52 : 70, y0 = 26, sag = 30;
  const n = trips.length, W = Math.max(mini ? 340 : 390, x0 * 2 + (n - 1) * gap + 40), H = Math.round(y0 + sag + 196 * sc);
  const qy = x => {   // 吊繩（二次貝茲曲線）在 x 處的高度
    let lo = 0, hi = 1, t = .5;
    for (let i = 0; i < 30; i++) { t = (lo + hi) / 2; const xt = (1 - t) ** 2 * -20 + 2 * (1 - t) * t * (W / 2) + t * t * (W + 20); if (xt < x) lo = t; else hi = t; }
    return (1 - t) ** 2 * y0 + 2 * (1 - t) * t * (y0 + sag * 2) + t * t * y0;
  };
  const xs = trips.map((_, k) => x0 + k * gap);
  const bulbs = [x0 - gap / 2, ...xs.map(x => x + gap / 2)].map(bx => {
    const by = qy(bx) + 7;
    return `<circle cx="${bx}" cy="${by.toFixed(0)}" r="8" fill="#FFD27A" opacity=".45" filter="url(#vsoft)"/><circle cx="${bx}" cy="${by.toFixed(0)}" r="3.2" fill="#FFF1C9"/><rect x="${bx - 2.5}" y="${(by - 8).toFixed(0)}" width="5" height="4" rx="1" fill="#8A7A6A"/>`;
  }).join('');
  const items = trips.map((t, k) => {
    const y = qy(xs[k]) - 2, drop = t.id === state.dropId ? ' class="drop"' : '';
    return `<g class="vial" data-id="${t.id}" data-x="${xs[k]}" data-y="${y.toFixed(1)}" transform="translate(${xs[k]} ${y.toFixed(1)})" style="cursor:pointer">
      <g${drop}><g transform="scale(${sc})">${vialSvg(t, k, t.id === sel)}</g></g></g>`;
  }).join('');
  // L：擺錘長度（掛點到瓶身中心）；D：相鄰兩瓶瓶身中心的最小距離（含吊牌的寬度）
  return `<div class="vials" data-l="${(118 * sc).toFixed(1)}" data-d="${(76 * sc).toFixed(1)}" data-gap="${gap}">
    <div class="vials-scroll"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="許願小瓶串，${n} 瓶">
      <defs>
        <filter id="vglow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
        <filter id="vsoft" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="8"/></filter>
        <linearGradient id="vglass" x1="0" x2="1"><stop offset="0" stop-color="#C9C2FF" stop-opacity=".26"/><stop offset=".35" stop-color="#C9C2FF" stop-opacity=".06"/><stop offset=".75" stop-color="#C9C2FF" stop-opacity=".08"/><stop offset="1" stop-color="#C9C2FF" stop-opacity=".22"/></linearGradient>
        <linearGradient id="vcork" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#D9AE80"/><stop offset="1" stop-color="#A8774C"/></linearGradient>
      </defs>
      <path d="M-20 ${y0} Q${W / 2} ${y0 + sag * 2} ${W + 20} ${y0}" stroke="#B88B5E" stroke-width="2.2" fill="none"/>
      <path d="M-20 ${y0} Q${W / 2} ${y0 + sag * 2} ${W + 20} ${y0}" stroke="#8A5E3A" stroke-width="1" stroke-dasharray="3 4" fill="none" opacity=".6"/>
      ${bulbs}${items}
    </svg></div></div>`;
}

screens.home = () => {
  const active = state.trips.filter(t => !t.star);
  const unread = notices().filter(n => n.unread).length + incomingReqs().length;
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
  ${outgoingReqs().length ? `<div class="card"><b>等待團主同意</b>${outgoingReqs().map(r => `<div class="member"><span class="grow">「${esc(r.trip_name)}」<br><span class="sub" style="font-size:11px">${timeAgo(r.created_at)} 送出申請</span></span><button class="chip" data-cancelreq="${r.trip_id}" style="cursor:pointer;background:transparent">取消申請</button></div>`).join('')}</div>` : ''}
  ${active.length ? active.map(ticketHtml).join('') : `<div class="empty">還沒有任何航程<br>按「＋ 新航程」建立第一張機票，<br>或點右上角的掃碼圖示，輸入朋友給的邀請碼</div>`}
</section>`;
};
screens.home.mount = () => {
  $('#meBtn').onclick = () => go('profile');
  $('#newBtn').onclick = () => go('newTrip');
  $('#bellBtn').onclick = () => go('notices');
  $app.querySelectorAll('[data-cancelreq]').forEach(b => twoStep(b, '再按一次取消', async () => {
    const { error } = await sb.from('join_requests').delete().eq('trip_id', b.dataset.cancelreq).eq('user_id', state.user.id);
    if (error) throw error;
    await loadTrips(); go('home', {}, { quiet: true });
  }));
  $('#joinBtn').onclick = () => go('scan');
};

// 回憶錄、美食輪盤：選單先放上，功能之後做

// ===== 美食輪盤 =====
// 內建清單：[名稱, 圖示]；使用者可以關掉不想要的、加入自己的（存在這台手機上）
const FOOD = {
  tw: { label: '台灣', icon: '🇹🇼', list: [['滷肉飯', '🍚'], ['雞肉飯', '🍚'], ['牛肉麵', '🍜'], ['小籠包', '🥟'], ['鍋貼', '🥟'], ['水煎包', '🥟'], ['蚵仔煎', '🍳'], ['蚵仔麵線', '🍜'], ['擔仔麵', '🍜'], ['鍋燒意麵', '🍜'], ['肉羹麵', '🍜'], ['炒米粉', '🍝'], ['鹹粥', '🥣'], ['排骨便當', '🍱'], ['豬腳飯', '🍖'], ['筒仔米糕', '🍙'], ['碗粿', '🍮'], ['肉圓', '🍡'], ['鹽酥雞', '🍗'], ['大雞排', '🍗'], ['鹹水雞', '🐔'], ['滷味', '🍢'], ['臭豆腐', '🧆'], ['刈包', '🥙'], ['胡椒餅', '🥯'], ['大腸包小腸', '🌭'], ['蔥抓餅', '🫓'], ['燒餅油條', '🥖'], ['蛋餅', '🌯'], ['麻辣鍋', '🍲'], ['薑母鴨', '🦆'], ['羊肉爐', '🍲'], ['酸菜白肉鍋', '🍲'], ['熱炒', '🥘'], ['三杯雞', '🐔'], ['鐵板燒', '🔥'], ['豆花', '🍮'], ['芒果冰', '🍧']] },
  kr: { label: '韓國', icon: '🇰🇷', list: [['韓式烤肉', '🥩'], ['烤五花肉', '🥓'], ['烤腸', '🔥'], ['韓式炸雞', '🍗'], ['部隊鍋', '🍲'], ['泡菜鍋', '🍲'], ['嫩豆腐鍋', '🍲'], ['大醬湯', '🥣'], ['石鍋拌飯', '🍚'], ['辣炒年糕', '🌶️'], ['海鮮煎餅', '🥞'], ['韓式冷麵', '🍜'], ['刀削麵', '🍜'], ['人蔘雞湯', '🐔'], ['安東燉雞', '🍗'], ['春川辣炒雞', '🌶️'], ['馬鈴薯排骨湯', '🥘'], ['豬肉湯飯', '🍚'], ['雪濃湯', '🥣'], ['解酒湯', '🥣'], ['菜包肉', '🥬'], ['醬豬腳', '🍖'], ['生拌牛肉', '🥩'], ['醬蟹', '🦀'], ['水拌生魚片', '🐟'], ['紫菜飯捲', '🍙'], ['炸醬麵', '🍝'], ['炒碼麵', '🍜'], ['糖醋肉', '🍖'], ['韓式炸豬排', '🍖'], ['韓式拉麵', '🍜'], ['年糕湯', '🥣'], ['魚板', '🍢'], ['糖餅', '🥞'], ['鯛魚燒', '🐟'], ['雪花冰', '🍧']] },
  jp: { label: '日本', icon: '🇯🇵', list: [['壽司', '🍣'], ['生魚片', '🐟'], ['海鮮丼', '🍱'], ['拉麵', '🍜'], ['沾麵', '🍜'], ['烏龍麵', '🍜'], ['蕎麥麵', '🥢'], ['天婦羅', '🍤'], ['天丼', '🍤'], ['豬排丼', '🍱'], ['炸豬排', '🍖'], ['唐揚炸雞', '🍗'], ['牛丼', '🍚'], ['親子丼', '🍳'], ['鰻魚飯', '🍱'], ['咖哩飯', '🍛'], ['蛋包飯', '🍳'], ['日式漢堡排', '🍖'], ['燒肉', '🥩'], ['和牛', '🥩'], ['牛舌', '👅'], ['壽喜燒', '🍲'], ['涮涮鍋', '🍲'], ['關東煮', '🍢'], ['串燒', '🍢'], ['炸串', '🍢'], ['大阪燒', '🥞'], ['文字燒', '🥘'], ['章魚燒', '🐙'], ['烤魚定食', '🐟'], ['鐵板燒', '🔥'], ['居酒屋', '🏮'], ['飯糰', '🍙'], ['鯛魚燒', '🐟'], ['抹茶甜點', '🍵']] },
  mix: { label: '綜合', icon: '🌏', list: [['漢堡', '🍔'], ['美式炸雞', '🍗'], ['披薩', '🍕'], ['義大利麵', '🍝'], ['燉飯', '🍚'], ['牛排', '🥩'], ['早午餐', '🥞'], ['三明治', '🥪'], ['沙拉', '🥗'], ['墨西哥捲餅', '🌯'], ['沙威瑪', '🥙'], ['炸魚薯條', '🐟'], ['西班牙海鮮飯', '🥘'], ['泰式料理', '🌶️'], ['越南河粉', '🍜'], ['印度咖哩', '🍛'], ['海南雞飯', '🍗'], ['港式點心', '🥟'], ['麻辣燙', '🌶️'], ['小火鍋', '🍲'], ['素食', '🥦'], ['甜點下午茶', '🍰']] },
};
const FOOD_KEYS = ['tw', 'kr', 'jp', 'mix'];
// 自己加的菜：依名稱猜一個圖示，猜不到用 🍽️；加入時也可以自己換
const EMOJI_GUESS = [['麵包', '🍞'], ['吐司', '🍞'], ['章魚', '🐙'], ['蛋糕', '🍰'], ['壽司', '🍣'], ['生魚', '🐟'], ['拉麵', '🍜'], ['麵', '🍜'], ['咖哩', '🍛'], ['便當', '🍱'], ['丼', '🍱'], ['粥', '🥣'], ['湯', '🥣'], ['飯', '🍚'], ['鍋', '🍲'],
  ['漢堡', '🍔'], ['披薩', '🍕'], ['pizza', '🍕'], ['薯條', '🍟'], ['熱狗', '🌭'], ['三明治', '🥪'], ['餃', '🥟'], ['包', '🥟'],
  ['蝦', '🍤'], ['蟹', '🦀'], ['魚', '🐟'], ['雞', '🍗'], ['鴨', '🦆'], ['炸', '🍗'], ['烤', '🔥'], ['燒', '🔥'], ['牛', '🥩'], ['豬', '🥩'], ['肉', '🥩'],
  ['蛋', '🍳'], ['沙拉', '🥗'], ['菜', '🥬'], ['素', '🥦'], ['咖啡', '☕'], ['珍奶', '🧋'], ['茶', '🧋'], ['冰', '🍧'], ['甜', '🍰'], ['酒', '🍺'], ['串', '🍢'], ['辣', '🌶️']];
const guessEmoji = name => (EMOJI_GUESS.find(([k]) => name.toLowerCase().includes(k)) || [, '🍽️'])[1];
const EMOJI_PICK = ['🍽️', '🍚', '🍜', '🍲', '🍱', '🍛', '🥟', '🍣', '🍗', '🥩', '🐟', '🍤', '🍔', '🍕', '🥗', '🍳', '🍢', '🔥', '🌶️', '🍰', '🍧', '🧋', '☕', '🍺'];
// 自己加的項目存成 { n: 名稱, e: 圖示 }；舊版只存名稱字串，讀取時一起相容
const addItem = x => typeof x === 'string' ? { n: x, e: guessEmoji(x) } : x;
const SLICE_COLORS = ['#FFC861', '#7FE0C4', '#B9AEFF', '#FF9E7A', '#8EC5FF', '#FF8FB1', '#C6E86B', '#9D8CFF'];
const foodPrefs = () => store.get('st.food') || {};
// 某個分類目前可以抽的項目：內建（扣掉關掉的）＋ 自己加的；綜合＝三國全部＋綜合自己的
function foodPool(cat) {
  const p = foodPrefs();
  const own = k => [...FOOD[k].list.filter(([n]) => !(p[k]?.off || []).includes(n)), ...(p[k]?.add || []).map(addItem).map(x => [x.n, x.e])]
    .map(([n, e]) => ({ name: n, emoji: e, cat: k }));
  return cat === 'mix' ? FOOD_KEYS.flatMap(own) : own(cat);
}
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const food = { cat: store.get('st.foodCat') || 'tw', batch: null, rot: 0, spinning: false };
// 清單裡的菜全部放上輪盤（打亂順序）；12 道以內格子裡寫菜名，更多時格子只放圖示，菜名顯示在中間
function newBatch() { food.batch = shuffle(foodPool(food.cat)); }
const WHEEL_LABEL_MAX = 12;

function wheelSvg(items) {
  const n = items.length, R = 140, C = 150;
  if (!n) return '';
  const pt = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
  const slices = items.map((it, i) => {
    const a0 = i * 360 / n, a1 = (i + 1) * 360 / n, mid = (a0 + a1) / 2;
    const [x0, y0] = pt(a0, R), [x1, y1] = pt(a1, R);
    const path = n === 1 ? `<circle cx="${C}" cy="${C}" r="${R}" fill="${SLICE_COLORS[0]}"/>`
      : `<path d="M${C} ${C}L${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}Z" fill="${SLICE_COLORS[i % SLICE_COLORS.length]}"/>`;
    if (n > WHEEL_LABEL_MAX) {   // 格子很細：只放圖示（太多時連圖示都不放）
      const fs = Math.min(20, (2 * Math.PI * (R - 16) / n) * 0.82);
      return path + (fs >= 9 ? `<g transform="rotate(${mid} ${C} ${C})"><text x="${C}" y="${C - R + 10 + fs}" text-anchor="middle" font-size="${fs.toFixed(1)}">${it.emoji}</text></g>` : '');
    }
    const label = it.name.length > 5 ? it.name.slice(0, 4) + '…' : it.name;
    return `${path}<g transform="rotate(${mid} ${C} ${C})"><text x="${C}" y="${C - R + 30}" text-anchor="middle" font-size="22">${it.emoji}</text>
      <text x="${C}" y="${C - R + 54}" text-anchor="middle" font-size="13" font-weight="700" fill="#141936" style="letter-spacing:.5px">${esc(label)}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 300 300" class="wheel-svg" role="img" aria-label="輪盤上有：${esc(items.map(i => i.name).join('、'))}">
    <g class="wheel-rot" style="transform:rotate(${food.rot}deg)">${slices}
      ${n > 40 ? '' : items.map((_, i) => { const [x, y] = pt(i * 360 / n, R); return `<line x1="${C}" y1="${C}" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" stroke="#141936" stroke-opacity=".25" stroke-width="1.5"/>`; }).join('')}
    </g>
    <circle cx="${C}" cy="${C}" r="${R}" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="3"/>
    ${Array.from({ length: 24 }, (_, k) => { const [x, y] = pt(k * 15, R + 5); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.6" fill="#FFF6D8" opacity="${k % 2 ? .45 : .9}"/>`; }).join('')}
  </svg>`;
}

screens.food = () => {
  if (!food.batch) newBatch();
  const pool = foodPool(food.cat);
  return `
<section class="screen">
  <p class="eyebrow">FOOD ROULETTE</p>
  <h1>今天吃什麼？</h1>
  <div class="tabs" role="tablist" aria-label="美食分類">${FOOD_KEYS.map(k => `<button class="tab" data-fcat="${k}" aria-pressed="${food.cat === k}">${FOOD[k].icon} ${FOOD[k].label}</button>`).join('')}</div>
  ${pool.length < 2 ? `<div class="empty">這個分類能抽的項目不到 2 個<br>按下面的「編輯清單」加幾個吧</div>` : `
  <div class="wheel-wrap">
    <div class="wheel-pointer" aria-hidden="true"><svg width="34" height="40" viewBox="0 0 34 40"><path d="M17 38L4 10a13 13 0 1126 0z" fill="#FFC861" stroke="#141936" stroke-width="2.5" stroke-linejoin="round"/><circle cx="17" cy="13" r="5" fill="#141936"/></svg></div>
    <div id="wheel">${wheelSvg(food.batch)}</div>
    <button class="wheel-go${food.batch.length > WHEEL_LABEL_MAX ? ' big' : ''}" id="spinBtn" aria-label="轉輪盤"><span id="wheelName">GO</span></button>
  </div>`}
  <button class="btn" id="spinBtn2" ${pool.length < 2 ? 'disabled' : ''}>轉一下</button>
  <p class="sub" style="text-align:center;font-size:12px;margin:0">輪盤上共有 ${pool.length} 道${pool.length > WHEEL_LABEL_MAX ? '，轉動時中間會顯示指到的菜' : ''}</p>
  <button class="btn sec" id="editFood">編輯${FOOD[food.cat].label}清單</button>
</section>`;
};
screens.food.mount = () => {
  $app.querySelectorAll('[data-fcat]').forEach(b => b.onclick = () => {
    if (food.spinning || b.dataset.fcat === food.cat) return;
    food.cat = b.dataset.fcat; store.set('st.foodCat', food.cat); newBatch();
    go('food', {}, { quiet: true });
  });
  $('#spinBtn') && ($('#spinBtn').onclick = spinWheel);
  $('#spinBtn2') && ($('#spinBtn2').onclick = spinWheel);
  $('#editFood').onclick = () => foodEditSheet(food.cat);
};
function spinWheel() {
  if (food.spinning || !food.batch?.length) return;
  const n = food.batch.length, i = Math.floor(Math.random() * n), slice = 360 / n;
  // 讓第 i 格停在上方指針下：轉盤順時針轉到 -(第 i 格中心角)，再多轉 5～6 圈，停點在格子內稍微偏移
  const center = (i + 0.5) * slice, jitter = (Math.random() - 0.5) * slice * 0.6;
  const base = food.rot - (((food.rot % 360) + 360) % 360);
  food.rot = base + 360 * (5 + Math.floor(Math.random() * 2)) + ((360 - center + jitter) % 360 + 360) % 360;
  const g = $app.querySelector('.wheel-rot');
  food.spinning = true;
  $app.querySelector('.wheel-wrap').classList.add('spinning');
  g.style.transition = 'transform 4.2s cubic-bezier(.12,.68,.12,1)';
  requestAnimationFrame(() => { g.style.transform = `rotate(${food.rot}deg)`; });
  // 轉動中：讀出輪盤目前的角度，中間顯示指針正指著的菜
  const nameEl = $('#wheelName');
  let last = -1;
  const tick = () => {
    if (!food.spinning || !document.contains(g)) return;
    const m = new DOMMatrix(getComputedStyle(g).transform);
    const deg = Math.atan2(m.b, m.a) * 180 / Math.PI;
    const k = Math.floor((((-deg) % 360 + 360) % 360) / slice) % n;
    if (k !== last) { last = k; nameEl.textContent = food.batch[k].name; }
    requestAnimationFrame(tick);
  };
  if (nameEl) requestAnimationFrame(tick);
  setTimeout(() => {
    if (nameEl) nameEl.textContent = food.batch[i].name;
    food.spinning = false;
    $app.querySelector('.wheel-wrap')?.classList.remove('spinning');
    if (state.screen !== 'food') return;   // 轉到一半離開這頁就不跳結果
    navigator.vibrate?.([30, 40, 30]);
    foodResult(food.batch[i]);
  }, 4300);
}
function foodResult(it) {
  openSheet(`<div class="food-result"><div class="food-emoji">${it.emoji}</div>
      <p class="eyebrow" style="margin:0">${FOOD[it.cat].icon} ${FOOD[it.cat].label}</p>
      <h1 style="font-size:30px;margin:0">${esc(it.name)}</h1></div>
    <a class="btn" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.name)}" target="_blank" rel="noopener">在 Google Maps 找附近的店</a>
    <button class="btn sec" id="again">再轉一次</button>
    <button class="btn sec" data-close>就決定是你了</button>`, (el, close) => {
    el.querySelector('[data-close]').onclick = close;
    el.querySelector('#again').onclick = () => { close(); spinWheel(); };
  });
}
// 編輯清單：點一下切換要不要放進輪盤，也可以加自己的
function foodEditSheet(cat) {
  const p = foodPrefs(), mine = p[cat] ||= { off: [], add: [] };
  mine.off ||= []; mine.add = (mine.add || []).map(addItem);
  let pick = null;   // 使用者自己點選的圖示；沒點就用猜的
  const save = () => { store.set('st.food', p); };
  openSheet(`<p class="eyebrow">EDIT LIST</p><h1 style="font-size:24px">${FOOD[cat].icon} ${FOOD[cat].label}清單</h1>
    <p class="sub" style="margin:0;font-size:13px">點一下可以關掉不想抽到的；只存在這台手機上${cat === 'mix' ? '。綜合會一起抽台灣、韓國、日本的清單，這裡是綜合額外的項目' : ''}</p>
    <div class="food-chips" id="fChips"></div>
    <div class="row"><span class="food-new-emoji" id="fEmoji" aria-label="圖示">🍽️</span><input id="fNew" class="input grow" maxlength="12" placeholder="加入自己的，例如：巷口麵店" enterkeyhint="done"><button class="btn" id="fAdd" style="width:auto;padding:0 18px;white-space:nowrap;flex-shrink:0">加入</button></div>
    <div class="emoji-pick" id="fPick" role="group" aria-label="選擇圖示">${EMOJI_PICK.map(e => `<button data-e="${e}">${e}</button>`).join('')}</div>
    <button class="btn sec" id="fReset">恢復預設清單</button>
    <button class="btn sec" data-close>完成</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const draw = () => {
      q('#fChips').innerHTML = FOOD[cat].list.map(([n, e]) => `<button class="food-chip" data-n="${esc(n)}" aria-pressed="${!mine.off.includes(n)}">${e} ${esc(n)}</button>`).join('')
        + mine.add.map(x => `<span class="food-chip mine" aria-pressed="true">${x.e} ${esc(x.n)}<button data-del="${esc(x.n)}" aria-label="刪除 ${esc(x.n)}">✕</button></span>`).join('');
      q('#fChips').querySelectorAll('[data-n]').forEach(b => b.onclick = () => {
        const n = b.dataset.n; mine.off = mine.off.includes(n) ? mine.off.filter(x => x !== n) : [...mine.off, n]; save(); draw();
      });
      q('#fChips').querySelectorAll('[data-del]').forEach(b => b.onclick = () => { mine.add = mine.add.filter(x => x.n !== b.dataset.del); save(); draw(); });
    };
    draw();
    const add = () => {
      const v = q('#fNew').value.trim();
      if (!v) return;
      if (FOOD[cat].list.some(([n]) => n === v) || mine.add.some(x => x.n === v)) { toast('清單裡已經有了'); return; }
      mine.add.push({ n: v, e: pick || guessEmoji(v) }); save(); q('#fNew').value = ''; pick = null; syncEmoji(); draw();
    };
    // 輸入時自動猜圖示；點下方的圖示可以自己換
    const syncEmoji = () => {
      const e = pick || guessEmoji(q('#fNew').value.trim());
      q('#fEmoji').textContent = e;
      q('#fPick').querySelectorAll('[data-e]').forEach(b => b.setAttribute('aria-pressed', b.dataset.e === e));
    };
    q('#fNew').oninput = syncEmoji;
    q('#fPick').querySelectorAll('[data-e]').forEach(b => b.onclick = () => { pick = b.dataset.e; syncEmoji(); });
    syncEmoji();
    q('#fAdd').onclick = add;
    q('#fNew').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) add(); };
    q('#fReset').onclick = () => { mine.off = []; mine.add = []; save(); draw(); toast('已恢復預設清單'); };
    el.onClose = () => { if (state.screen === 'food') { newBatch(); go('food', {}, { quiet: true }); } };
    q('[data-close]').onclick = close;
  });
}


// ===== 回憶錄：挑一趟旅程 → 排成一本可以往下滑、也能列印成 PDF 的回憶錄 =====
screens.memoir = () => {
  const list = [...state.trips].sort((a, b) => (b.star ? 1 : 0) - (a.star ? 1 : 0) || String(b.start_date || b.created_at).localeCompare(String(a.start_date || a.created_at)));
  return `
<section class="screen">
  <p class="eyebrow">MEMOIR</p>
  <h1>旅行回憶錄</h1>
  <p class="sub" style="margin:-6px 0 0">每趟旅程的行程、照片和心得，自動排成一本回憶錄</p>
  ${list.length ? list.map(t => `<button class="memo-card" data-memoir="${t.id}">
      <span class="memo-cover" style="--c:${esc(t.color)}">${t.star ? `<img src="${esc(t.star.thumb)}" alt="">` : `<b>${esc(t.to_code)}</b>`}</span>
      <span class="grow" style="min-width:0"><b class="memo-name">${esc(t.name)}</b><span class="sub" style="font-size:12px">${esc(t.from_code)} → ${esc(t.to_code)}・${fmtRange(t.start_date, t.end_date)}</span>
        <span class="chip" style="margin-top:4px;align-self:flex-start;${t.star ? 'color:var(--gold);border-color:var(--gold)' : ''}">${t.star ? '已完成' : tripStatus(t).text}</span></span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
    </button>`).join('') : '<div class="empty">還沒有任何旅程<br>建立航程、寫下紀錄，回憶錄就會長出來</div>'}
</section>`;
};
screens.memoir.mount = () => $app.querySelectorAll('[data-memoir]').forEach(b => b.onclick = () => go('memoirView', { id: b.dataset.memoir }));

screens.memoirView = ({ id }) => {
  const t = tripById(id);
  if (!t) return `<section class="screen">${backBtn('memoir')}<div class="empty">找不到這趟航程</div></section>`;
  const M = state.mem[id], items = state.items[id] || [], logs = M?.list || [];
  const days = tripDays(t), photos = logs.reduce((a, m) => a + (m.photos || []).length, 0);
  const ids = new Set(items.map(i => i.id));
  const logHtml = m => `<div class="mm-log">
      ${(m.photos || []).length ? `<div class="mm-photos n${Math.min(m.photos.length, 3)}">${m.photos.map(p => photoImg(p, '', '旅行照片')).join('')}</div>` : ''}
      ${m.body ? `<p class="mm-body">${esc(m.body)}</p>` : ''}
      <p class="mm-by">— ${esc(m.profiles?.nickname || '')}</p></div>`;
  const dayHtml = d => {
    const stops = dayItems(id, d), other = logs.filter(m => m.day === d && !(m.item_id && ids.has(m.item_id)));
    if (!stops.length && !other.length) return '';
    return `<section class="mm-day"><h2><span>DAY ${d}</span>${dayLabel(t, d) ? `<small>${dayLabel(t, d)}</small>` : ''}</h2>
      ${stops.map(i => { const L = logs.filter(m => m.item_id === i.id); return `<div class="mm-stop"><div class="mm-stop-h"><span>${esc(i.time || '')}</span><b>${esc(i.title)}</b></div>${i.note ? `<p class="mm-note">${esc(i.note)}</p>` : ''}${L.map(logHtml).join('')}</div>`; }).join('')}
      ${other.length ? `<div class="mm-stop"><div class="mm-stop-h"><span></span><b>旅途片段</b></div>${other.map(logHtml).join('')}</div>` : ''}</section>`;
  };
  const body = Array.from({ length: days }, (_, k) => dayHtml(k + 1)).join('');
  return `
<section class="screen memoir-view">
  <div class="row no-print" style="justify-content:space-between">${backBtn('memoir')}<button class="btn sec" id="mmPrint" style="width:auto;padding:0 16px;height:40px">列印／存成 PDF</button></div>
  ${M === null ? '<div class="empty no-print">旅行紀錄還沒啟用，回憶錄只會顯示行程<br>請先在 Supabase 執行 004_memories.sql</div>' : ''}
  <div class="mm-cover" style="--c:${esc(t.color)}">
    <p class="mm-kicker">STAR TRIP MEMOIR</p>
    <h1>${esc(t.name)}</h1>
    <p class="mm-route">${esc(t.from_code)} → ${esc(t.to_code)}</p>
    <p class="mm-date">${fmtRange(t.start_date, t.end_date)}</p>
    <div class="mm-crew">${t.trip_members.map(m => `<span>${avatarHtml(m.profiles)}<small>${esc(m.profiles?.nickname)}</small></span>`).join('')}</div>
    <div class="mm-stats"><span><b>${days}</b>天</span><span><b>${items.length}</b>個景點</span><span><b>${logs.length}</b>則紀錄</span><span><b>${photos}</b>張照片</span></div>
  </div>
  ${body || '<div class="empty">這趟旅程還沒有行程和紀錄</div>'}
  <div class="mm-end">${t.star ? `<img src="${esc(t.star.thumb)}" alt="你為這趟旅程畫的星星" width="96" height="96">` : '<span class="mm-star">★</span>'}
    <p>${t.star ? '這顆星星已經收進許願小瓶' : '旅程結束後，畫一顆星星收進許願小瓶'}</p></div>
</section>`;
};
screens.memoirView.load = async ({ id }) => {
  if (!tripById(id)) await loadTrips();
  if (!tripById(id)) return;
  await Promise.all([state.items[id] ? null : loadItems(id), state.mem[id] !== undefined ? null : loadMemories(id)]);
};
screens.memoirView.mount = () => {
  hydratePhotos($app);
  $('#mmPrint') && ($('#mmPrint').onclick = async () => {
    // 先等所有照片載入，列印才不會缺圖
    await hydratePhotos($app);
    await Promise.all([...$app.querySelectorAll('.mm-photos img')].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    window.print();
  });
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
  ${incomingReqs().length ? `<div class="card"><b>加入申請</b>${incomingReqs().map(r => reqRowHtml(r, true)).join('')}</div>` : ''}
  ${list.length ? list.map(n => `<button class="card" data-trip="${n.trip.id}" style="display:flex;gap:12px;align-items:center;text-align:left;color:var(--text);cursor:pointer;${n.unread ? 'border-color:var(--coral)' : ''}">
      ${avatarHtml(n.who)}<span class="grow"><b>${esc(n.who?.nickname)}</b> 登上了「${esc(n.trip.name)}」<br><span class="sub">${new Date(n.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></span>
      ${n.unread ? '<span class="chip" style="border-color:var(--coral);color:var(--coral)">新</span>' : ''}</button>`).join('')
      : '<div class="empty">目前沒有通知<br>朋友用邀請碼登上你的航程時，會出現在這裡</div>'}
</section>`;
};
screens.notices.mount = () => { store.set('st.noticeSeen.' + state.user.id, new Date().toISOString()); bindRequests($app, () => go('notices', {}, { quiet: true })); };

// ===== 日期區間選擇：在同一個月曆上先點出發日、再點回程日 =====
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000) + 1;
function rangePicker(start, end, onDone) {
  let a = start || '', b = end || '';
  let view = parseYmd(a || ymd(new Date())); view.setDate(1);
  const today = ymd(new Date());
  openSheet(`<p class="eyebrow">TRAVEL DATES</p><h1 style="font-size:24px">選擇旅行日期</h1>
    <p class="sub" id="rHint" style="margin:0"></p>
    <div class="cal"><div class="cal-head"><button class="icon-btn" id="rPrev" aria-label="上個月">‹</button><b id="rMonth"></b><button class="icon-btn" id="rNext" aria-label="下個月">›</button></div>
      <div class="cal-grid cal-wk">${'日一二三四五六'.split('').map(w => `<span>${w}</span>`).join('')}</div>
      <div class="cal-grid" id="rGrid"></div></div>
    <p class="err" id="rErr"></p>
    <button class="btn" id="rOk">確定</button>
    <button class="btn sec" id="rClear">清除日期</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const draw = () => {
      q('#rMonth').textContent = `${view.getFullYear()} 年 ${view.getMonth() + 1} 月`;
      const first = view.getDay(), n = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
      let html = '<span></span>'.repeat(first);
      for (let d = 1; d <= n; d++) {
        const k = ymd(new Date(view.getFullYear(), view.getMonth(), d));
        const cls = [k === a && 'sel-a', k === b && 'sel-b', a && b && k > a && k < b && 'in-range', k === today && 'today'].filter(Boolean).join(' ');
        html += `<button class="cal-d ${cls}" data-d="${k}" aria-pressed="${k === a || k === b}">${d}</button>`;
      }
      q('#rGrid').innerHTML = html;
      q('#rHint').textContent = !a ? '先點出發日' : !b ? '再點回程日' : `${a.replace(/-/g, '.')} – ${b.replace(/-/g, '.')}・共 ${daysBetween(a, b)} 天`;
      q('#rGrid').querySelectorAll('[data-d]').forEach(x => x.onclick = () => {
        const k = x.dataset.d; q('#rErr').textContent = '';
        if (!a || b || k < a) { a = k; b = ''; }   // 重新開始、或點了比出發日更早的日子
        else b = k;                                // 同一天點兩次＝當天來回
        draw();
      });
    };
    q('#rPrev').onclick = () => { view.setMonth(view.getMonth() - 1); draw(); };
    q('#rNext').onclick = () => { view.setMonth(view.getMonth() + 1); draw(); };
    q('#rOk').onclick = () => {
      if (a && !b) { q('#rErr').textContent = '請再點一下回程日（當天來回就再點同一天）'; return; }
      if (a && daysBetween(a, b) > 60) { q('#rErr').textContent = '一趟航程最多 60 天'; return; }
      onDone(a, b); close();
    };
    q('#rClear').onclick = () => { onDone('', ''); close(); };
    draw();
  });
}

// 建立／編輯航程共用的表單
function tripFormHtml(t, { title, eyebrow, submit, back, extra = '' }) {
  const v = t || { name: '', from_code: 'TPE', to_code: '', start_date: '', end_date: '', color: TRIP_COLORS[0], day_count: 1 };
  return `
<section class="screen">
  <div>${backBtn(back)}</div>
  <p class="eyebrow">${eyebrow}</p>
  <h1>${title}</h1>
  <div><label for="tName">航程名稱</label><input id="tName" class="input" maxlength="40" placeholder="例如：首爾吃吃喝喝" value="${esc(v.name)}"></div>
  <div class="row">
    <div class="grow"><label for="tFrom">出發地代碼</label><input id="tFrom" class="input mono" maxlength="3" value="${esc(v.from_code)}" autocapitalize="characters" style="letter-spacing:2px;font-weight:700"></div>
    <div class="grow"><label for="tTo">目的地代碼</label><input id="tTo" class="input mono" maxlength="3" placeholder="ICN" value="${esc(v.to_code)}" autocapitalize="characters" style="letter-spacing:2px;font-weight:700"></div>
  </div>
  <div><label for="tDates">旅行日期（選填）</label><button id="tDates" type="button" class="input date-field"></button>
    <input id="tStart" type="hidden" value="${esc(v.start_date || '')}"><input id="tEnd" type="hidden" value="${esc(v.end_date || '')}"></div>
  <div id="dayCountRow"><label for="tDays">天數（沒有填日期時使用）</label><input id="tDays" class="input" type="number" inputmode="numeric" min="1" max="60" value="${v.day_count || 1}"></div>
  <div><label>機票星球顏色</label><div class="swatches">${TRIP_COLORS.map((c, k) => `<button class="swatch" data-color="${c}" aria-label="顏色 ${k + 1}" aria-pressed="${c === v.color || (!TRIP_COLORS.includes(v.color) && k === 0)}" style="background:${c}"></button>`).join('')}</div></div>
  <p class="err"></p>
  ${extra ? '' : '<div class="spacer"></div>'}
  <button class="btn" id="goBtn">${submit}</button>
  ${extra}
</section>`;
}
// 掛上表單的互動，送出時把整理好的資料交給 onSubmit
function mountTripForm(initialColor, onSubmit) {
  let color = TRIP_COLORS.includes(initialColor) ? initialColor : TRIP_COLORS[0];
  $app.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
    color = b.dataset.color;
    $app.querySelectorAll('.swatch').forEach(x => x.setAttribute('aria-pressed', x === b));
  });
  ['#tFrom', '#tTo'].forEach(s => { const i = $(s); i.oninput = () => { i.value = i.value.toUpperCase().replace(/[^A-Z]/g, ''); }; });
  const syncDays = () => {
    const a = $('#tStart').value, b = $('#tEnd').value;
    $('#dayCountRow').hidden = !!(a && b);
    $('#tDates').textContent = a && b ? `${a.replace(/-/g, '.')} – ${b.slice(5).replace('-', '.')}・${daysBetween(a, b)} 天` : '點這裡選擇出發日和回程日';
    $('#tDates').classList.toggle('empty-val', !(a && b));
  };
  $('#tDates').onclick = () => rangePicker($('#tStart').value, $('#tEnd').value, (a, b) => { $('#tStart').value = a; $('#tEnd').value = b; syncDays(); });
  syncDays();
  $('#goBtn').onclick = e => busy(e.currentTarget, async () => {
    const name = $('#tName').value.trim(), from = $('#tFrom').value, to = $('#tTo').value;
    const start = $('#tStart').value || null, end = $('#tEnd').value || null;
    const days = Math.round(+$('#tDays').value || 1);
    if (!name) throw new UErr('請輸入航程名稱');
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) throw new UErr('出發地和目的地請填 3 個英文字母的代碼，例如 TPE、ICN');
    if (start && end && end < start) throw new UErr('回程日不能早於出發日');
    if (start && end && (new Date(end) - new Date(start)) / 86400000 + 1 > 60) throw new UErr('一趟航程最多 60 天');
    if (days < 1 || days > 60) throw new UErr('天數請填 1 到 60');
    await onSubmit({ name, from, to, start, end, days, color });
  });
}
screens.newTrip = () => tripFormHtml(null, { title: '建立新航程', eyebrow: 'NEW MISSION', submit: '建立並產生邀請碼', back: 'home' });
screens.newTrip.mount = () => mountTripForm(TRIP_COLORS[0], async v => {
  const { data, error } = await sb.rpc('create_trip', { p_name: v.name, p_from: v.from, p_to: v.to, p_start: v.start, p_end: v.end, p_color: v.color });
  if (error) throw error;
  const id = data[0].trip_id;
  if (!(v.start && v.end) && v.days !== 1) await sb.from('trips').update({ day_count: v.days }).eq('id', id);
  await loadTrips();
  go('invite', { id });
});
// ===== 加入審核 =====
const incomingReqs = (tripId) => (state.requests || []).filter(r => r.user_id !== state.user.id && (!tripId || r.trip_id === tripId));
const outgoingReqs = () => (state.requests || []).filter(r => r.user_id === state.user.id);
const reqRowHtml = (r, showTrip) => `<div class="member">${avatarHtml(r.profiles)}<span class="grow"><b>${esc(r.profiles?.nickname || '有人')}</b> 想加入${showTrip ? `「${esc(r.trip_name)}」` : ''}<br><span class="sub" style="font-size:11px">${timeAgo(r.created_at)}</span></span>
  <button class="chip req-no" data-answer="${r.trip_id}|${r.user_id}|0">拒絕</button><button class="chip req-ok" data-answer="${r.trip_id}|${r.user_id}|1">同意</button></div>`;
function bindRequests(root, after) {
  root.querySelectorAll('[data-answer]').forEach(b => b.onclick = async () => {
    const [trip, user, ok] = b.dataset.answer.split('|');
    b.disabled = true;
    const { error } = await sb.rpc('answer_request', { p_trip: trip, p_user: user, p_ok: ok === '1' });
    if (error) { b.disabled = false; toast(errText(error)); return; }
    await loadTrips(); toast(ok === '1' ? '已同意，對方登上航程了' : '已拒絕申請'); after();
  });
}

// 船員區塊（航程設定頁）：我的星星、船員名單與角色、邀請、刪除／退出
function crewHtml(t) {
  const role = myRole(t);
  const ms = [...t.trip_members].sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : 0));
  return `
  ${t.star ? `<div class="card row"><img src="${esc(t.star.thumb)}" alt="你為這趟旅程畫的星星" width="72" height="72" style="width:72px;height:72px"><div class="grow"><b>你的星星</b><div class="sub">已收進小瓶・${fmtDate(t.star.created_at.slice(0, 10))}</div></div><a class="chip" href="${paintUrl(t)}" style="text-decoration:none;color:var(--gold);border-color:var(--gold);min-height:32px">重新塗色</a></div>` : ''}
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:4px"><b>船員名單</b>${role === 'owner' ? '<button class="chip" id="inviteBtn" style="background:transparent;color:var(--gold);border-color:var(--gold);cursor:pointer;min-height:32px">＋ 邀請朋友</button>' : ''}</div>
    ${ms.map(m => `<div class="member">${avatarHtml(m.profiles)}<span class="grow">${esc(m.profiles?.nickname)}${m.user_id === state.user.id ? '（你）' : ''}</span>
      ${role === 'owner' && m.role !== 'owner'
        ? `<button class="chip" data-role="${m.user_id}" data-to="${m.role === 'crew' ? 'passenger' : 'crew'}" style="background:transparent;cursor:pointer;min-height:32px">${ROLE[m.role]} ⇄</button>`
        : `<span class="chip">${ROLE[m.role]}</span>`}</div>`).join('')}
  </div>
  ${role === 'owner' ? `<div class="card">
    <label class="switch-row"><span class="grow"><b>加入需要我同意</b><br><span class="sub" style="font-size:12px">開啟後，朋友用邀請碼只會送出申請，你同意了才會登上航程</span></span>
      <input type="checkbox" id="needApprove" class="switch" ${t.join_approval ? 'checked' : ''}></label>
    ${incomingReqs(t.id).length ? `<p class="eyebrow" style="margin:10px 0 0">等待同意・${incomingReqs(t.id).length}</p>${incomingReqs(t.id).map(r => reqRowHtml(r, false)).join('')}` : ''}
  </div>` : ''}
  <p class="err"></p>
  ${role === 'owner' ? '<button class="btn sec danger" id="delBtn">刪除航程</button>' : '<button class="btn sec danger" id="leaveBtn">退出航程</button>'}`;
}
function mountCrew(t) {
  const id = t.id;
  bindRequests($app, () => go('editTrip', { id }, { quiet: true }));
  $('#needApprove') && ($('#needApprove').onchange = async e => {
    const on = e.target.checked;
    const { error } = await sb.from('trips').update({ join_approval: on }).eq('id', id);
    if (error) { e.target.checked = !on; toast(/join_approval|schema cache/i.test(error.message) ? '加入審核還沒啟用：請先在 Supabase 執行 011_checklist_approval.sql' : errText(error)); return; }
    await loadTrips(); toast(on ? '之後的加入都要經過你同意' : '已關閉加入審核');
  });
  $('#inviteBtn') && ($('#inviteBtn').onclick = () => go('invite', { id }));
  $app.querySelectorAll('[data-role]').forEach(b => b.onclick = () => busy(b, async () => {
    const { error } = await sb.from('trip_members').update({ role: b.dataset.to }).eq('trip_id', id).eq('user_id', b.dataset.role);
    if (error) throw error;
    await loadTrips(); go('editTrip', { id }, { quiet: true });
  }));
  $('#delBtn') && twoStep($('#delBtn'), '再按一次：所有人的資料都會刪除', async () => {
    const photos = memList(id).flatMap(m => m.photos || []);   // 照片檔案不會跟著資料表刪除，要先清掉
    if (photos.length) await removePhotos(photos);
    const { error } = await sb.from('trips').delete().eq('id', id);
    if (error) throw error;
    await loadTrips(); toast('航程已刪除'); go('home');
  });
  $('#leaveBtn') && twoStep($('#leaveBtn'), '再按一次確認退出', async () => {
    const { error } = await sb.from('trip_members').delete().eq('trip_id', id).eq('user_id', state.user.id);
    if (error) throw error;
    await loadTrips(); toast('已退出航程'); go('home');
  });
}
screens.editTrip = ({ id }) => {
  const t = tripById(id);
  if (!t) return `<section class="screen">${backBtn('home')}<div class="empty">找不到這趟航程</div></section>`;
  if (!canEdit(t)) return `
<section class="screen">
  <div>${backBtn('trip:' + id)}</div>
  <p class="eyebrow">MISSION</p>
  <h1>航程資訊</h1>
  ${ticketHtml(t).replace(`<button class="ticket" data-trip="${t.id}">`, '<div class="ticket" style="cursor:default">').replace(/<\/button>$/, '</div>')}
  ${crewHtml(t)}
</section>`;
  return tripFormHtml(t, { title: '航程設定', eyebrow: 'MISSION SETTINGS', submit: '儲存航程資料', back: 'trip:' + id, extra: `<p class="eyebrow" style="margin-top:14px">CREW</p>${crewHtml(t)}` });
};
screens.editTrip.mount = ({ id }) => {
  const t = tripById(id);
  if (!t) return;
  mountCrew(t);
  if (!canEdit(t)) return;
  mountTripForm(t.color, async v => {
    const patch = { name: v.name, from_code: v.from, to_code: v.to, start_date: v.start, end_date: v.end, color: v.color };
    if ('day_count' in t) patch.day_count = v.start && v.end ? t.day_count : v.days;
    const { error } = await sb.from('trips').update(patch).eq('id', id);
    if (error) throw error;
    await loadTrips(); toast('航程已更新'); go('trip', { id });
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
    <div class="row" style="justify-content:space-between"><span class="mono" style="font-size:18px;font-weight:700;white-space:nowrap;flex-shrink:0">${esc(t.from_code)} → ${esc(t.to_code)}</span><span class="sub grow" style="text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.name)}</span></div>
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

// ===== 行程景點 =====
const POS_STEP = 1024;
const mapsUrl = it => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(it.place || it.title);
const canEdit = t => ['owner', 'crew'].includes(myRole(t));
async function loadItems(id) {
  const { data, error } = await sb.from('trip_items').select('*').eq('trip_id', id).order('day').order('position');
  if (error) { if (isNetErr(error)) { state.items[id] = snapLoad('items.' + id) || []; goneOffline(); return; } throw error; }
  state.items[id] = data || []; snapSave('items.' + id, state.items[id]);
}
// 天數：有日期就用日期算，沒有就用自訂天數；有景點排在更後面的天，也一起顯示
function tripDays(t) {
  const byDate = t.start_date && t.end_date ? Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1 : (t.day_count || 1);
  const maxItem = Math.max(0, ...(state.items[t.id] || []).map(i => i.day));
  return Math.max(1, byDate, maxItem);
}
function dayLabel(t, d) {
  if (!t.start_date) return '';
  const x = new Date(t.start_date); x.setDate(x.getDate() + d - 1);
  return `${x.getMonth() + 1}/${x.getDate()}`;
}
// 時間順序檢查：時間比前面任何一個有填時間的景點還早，就標「!」提醒（只提醒，不擋操作）
function timeConflicts(list) {
  const bad = new Set(); let max = '';
  for (const it of list) { if (!it.time) continue; if (max && it.time < max) bad.add(it.id); else max = it.time; }
  return bad;
}
const dayItems = (id, d) => (state.items[id] || []).filter(i => i.day === d).sort((a, b) => a.position - b.position);

// ===== 底部彈出面板 =====
function openSheet(html, mount) {
  const el = document.createElement('div');
  el.className = 'sheet';
  el.innerHTML = `<div class="sheet-box" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(el);
  const close = () => { if (!el.isConnected) return; el.remove(); el.onClose?.(); flushTripRefresh(); };
  el.addEventListener('click', e => { if (e.target === el) close(); });
  mount?.(el, close);
  return close;
}

// 新增／編輯景點（乘客只能看）
function itemSheet(t, it, day) {
  const days = tripDays(t);
  if (!canEdit(t)) {
    openSheet(`<p class="eyebrow">DAY ${it.day}${it.time ? '・' + esc(it.time) : ''}</p><h1 style="font-size:24px">${esc(it.title)}</h1>
      ${it.note ? `<p class="sub" style="white-space:pre-line">${esc(it.note)}</p>` : ''}
      <a class="btn sec" href="${mapsUrl(it)}" target="_blank" rel="noopener">在 Google Maps 開啟</a>
      ${memLinks(t, it)}
      <button class="btn sec" data-close>關閉</button>`, (el, close) => { el.querySelector('[data-close]').onclick = close; bindMemLinks(t, it, el, close); });
    return;
  }
  const v = it || { time: '', title: '', place: '', note: '', day };
  openSheet(`<p class="eyebrow">${it ? 'EDIT STOP' : 'NEW STOP'}</p><h1 style="font-size:24px">${it ? '編輯景點' : '新增景點'}</h1>
    <div><label for="iTitle">名稱</label><input id="iTitle" class="input" maxlength="60" placeholder="例如：築地場外市場" value="${esc(v.title)}"></div>
    <div class="row">
      <div class="grow"><label for="iTime">時間（選填）</label><div class="time-wrap"><input id="iTime" class="input" type="time" value="${esc(v.time || '')}"><button type="button" class="time-clear" id="iTimeClr" aria-label="清除時間"${v.time ? '' : ' hidden'}>✕</button></div></div>
      <div class="grow"><label for="iDay">第幾天</label><select id="iDay" class="input">${Array.from({ length: days }, (_, k) => `<option value="${k + 1}" ${k + 1 === v.day ? 'selected' : ''}>Day ${k + 1}${dayLabel(t, k + 1) ? '（' + dayLabel(t, k + 1) + '）' : ''}</option>`).join('')}</select></div>
    </div>
    <div><label for="iPlace">地點（選填，用來開 Google Maps）</label><input id="iPlace" class="input" maxlength="120" placeholder="沒填就用名稱搜尋" value="${esc(v.place || '')}"></div>
    <div><label for="iNote">備註（選填）</label><textarea id="iNote" class="input" maxlength="500" rows="3" style="height:auto;padding:12px 14px;resize:none">${esc(v.note || '')}</textarea></div>
    <p class="err" id="iErr"></p>
    <button class="btn" id="iSave">${it ? '儲存' : '新增'}</button>
    ${it ? memLinks(t, it) : ''}
    ${it ? '<button class="btn sec danger" id="iDel">刪除這個景點</button>' : ''}
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = sel => el.querySelector(sel);
    q('[data-close]').onclick = close;
    if (it) bindMemLinks(t, it, el, close);
    q('#iTime').oninput = q('#iTime').onchange = () => { q('#iTimeClr').hidden = !q('#iTime').value; };
    q('#iTimeClr').onclick = () => { q('#iTime').value = ''; q('#iTimeClr').hidden = true; };
    q('#iSave').onclick = async () => {
      const err = q('#iErr'); err.textContent = '';
      const title = q('#iTitle').value.trim();
      if (!title) { err.textContent = '請輸入景點名稱'; return; }
      const d = +q('#iDay').value;
      const row = { title, time: q('#iTime').value || null, place: q('#iPlace').value.trim() || null, note: q('#iNote').value.trim() || null, day: d, updated_at: new Date().toISOString() };
      // 新增或換到別天：排在那一天的最後面
      if (!it || it.day !== d) { const last = dayItems(t.id, d).filter(x => x.id !== it?.id).pop(); row.position = (last ? last.position : 0) + POS_STEP; }
      q('#iSave').disabled = true;
      const { error } = it ? await sb.from('trip_items').update(row).eq('id', it.id) : await sb.from('trip_items').insert({ ...row, trip_id: t.id });
      if (error) { q('#iSave').disabled = false; err.textContent = errText(error); return; }
      await loadItems(t.id); close();
      go('trip', { id: t.id, tab: 'plan', day: d }, { quiet: true });
    };
    if (it) twoStep(q('#iDel'), '再按一次確認刪除', async () => {
      const { error } = await sb.from('trip_items').delete().eq('id', it.id);
      if (error) throw error;
      await loadItems(t.id); close();
      go('trip', { id: t.id, tab: 'plan', day: it.day }, { quiet: true });
    });
    if (!it) setTimeout(() => q('#iTitle').focus(), 50);
  });
}

// ===== 旅行紀錄：照片＋文字，可以掛在景點上，也可以只屬於某一天 =====
const MEM_MAX_PHOTOS = 9;
const thumbPath = p => p.replace(/\.jpg$/, '_t.jpg');
// state.mem[航程 id] = { list, likes: {紀錄 id: [user id]}, comments: {紀錄 id: [留言]} }；null 代表資料庫還沒設定好
async function loadMemories(id) {
  const [m, l, c] = await Promise.all([
    sb.from('memories').select('*,profiles:created_by(*)').eq('trip_id', id).order('day').order('created_at'),
    sb.from('memory_likes').select('memory_id,user_id').eq('trip_id', id),
    sb.from('memory_comments').select('id,memory_id,user_id,body,created_at,profiles(*)').eq('trip_id', id).order('created_at'),
  ]);
  const err = m.error || l.error || c.error;
  if (err) {
    if (isNetErr(err)) { state.mem[id] = snapLoad('mem.' + id) || { list: [], likes: {}, comments: {} }; goneOffline(); return; }
    if (/memories|memory_|schema cache|does not exist/i.test(err.message)) { state.mem[id] = null; return; }
    throw err;
  }
  const likes = {}, comments = {};
  l.data.forEach(x => (likes[x.memory_id] ||= []).push(x.user_id));
  c.data.forEach(x => (comments[x.memory_id] ||= []).push(x));
  state.mem[id] = { list: m.data, likes, comments };
  snapSave('mem.' + id, state.mem[id]);
}
const memList = id => state.mem[id]?.list || [];
const memById = (id, mid) => memList(id).find(m => m.id === mid);

// 照片是私人檔案，要換成有時效的網址才能顯示；換過的先記起來
const signed = {};
async function hydratePhotos(root) {
  const imgs = [...root.querySelectorAll('img[data-src]')];
  const now = Date.now(), need = [...new Set(imgs.map(i => i.dataset.src).filter(p => !(signed[p]?.exp > now)))];
  for (let k = 0; k < need.length; k += 100) {
    const { data } = await sb.storage.from('memories').createSignedUrls(need.slice(k, k + 100), 3600);
    (data || []).forEach(d => { if (d.signedUrl) signed[d.path] = { url: d.signedUrl, exp: now + 3500e3 }; });
  }
  imgs.forEach(i => { const s = signed[i.dataset.src]; if (s && document.contains(i)) { i.src = s.url; i.removeAttribute('data-src'); } });
}
const photoImg = (p, cls = '', alt = '旅行照片') => {
  const s = signed[p];
  return s?.exp > Date.now() ? `<img class="${cls}" src="${esc(s.url)}" alt="${alt}" loading="lazy">` : `<img class="${cls}" data-src="${esc(p)}" alt="${alt}" loading="lazy">`;
};

// 上傳前在手機上縮小、轉成 JPEG（順便去掉照片裡的 GPS 等資訊）
async function shrinkPhoto(file, max, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, bad) => c.toBlob(b => b ? ok(b) : bad(new UErr('照片處理失敗，請換一張試試')), 'image/jpeg', quality));
  } catch (e) { throw e instanceof UErr ? e : new UErr('這張照片讀不出來，請換一張試試'); }
  finally { URL.revokeObjectURL(url); }
}
async function uploadPhotos(t, memId, files, onStep) {
  const done = [], bucket = sb.storage.from('memories');
  try {
    for (let k = 0; k < files.length; k++) {
      onStep(k + 1, files.length);
      const [big, small] = await Promise.all([shrinkPhoto(files[k], 1600, 0.82), shrinkPhoto(files[k], 480, 0.75)]);
      const p = `${t.id}/${state.user.id}/${memId}/${Date.now().toString(36)}${k}.jpg`;
      for (const [path, blob] of [[p, big], [thumbPath(p), small]]) {
        const { error } = await bucket.upload(path, blob, { contentType: 'image/jpeg', upsert: false });
        if (error) throw error;
      }
      done.push(p);
    }
    return done;
  } catch (e) { await removePhotos(done); throw e; }
}
async function removePhotos(paths) {
  const all = paths.flatMap(p => [p, thumbPath(p)]);
  for (let k = 0; k < all.length; k += 100) await sb.storage.from('memories').remove(all.slice(k, k + 100));
}

const timeAgo = iso => new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const heart = on => `<svg width="20" height="20" viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/></svg>`;
const bubble = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>';
function memMeta(t, m) {
  const it = m.item_id && (state.items[t.id] || []).find(x => x.id === m.item_id);
  return `Day ${m.day}${dayLabel(t, m.day) ? '（' + dayLabel(t, m.day) + '）' : ''}${it ? '・📍' + esc(it.title) : ''}`;
}
function memActions(t, m) {
  const likes = state.mem[t.id].likes[m.id] || [], mine = likes.includes(state.user.id);
  const nc = (state.mem[t.id].comments[m.id] || []).length;
  return `<div class="mem-act"><button class="mem-like" data-like="${m.id}" aria-pressed="${mine}" aria-label="${mine ? '收回愛心' : '按愛心'}，目前 ${likes.length} 個">${heart(mine)}<span>${likes.length || ''}</span></button>
    <span class="mem-cmt">${bubble}<span>${nc || ''}</span></span></div>`;
}
function memCardHtml(t, m, compact = false) {
  const ph = m.photos || [];
  return `<article class="mem" data-mem="${m.id}" role="button" tabindex="0">
    <div class="row" style="gap:10px">${avatarHtml(m.profiles)}<div class="grow"><b>${esc(m.profiles?.nickname)}</b><div class="sub" style="font-size:12px">${compact ? timeAgo(m.created_at) : memMeta(t, m)}</div></div></div>
    ${m.body ? `<p class="mem-body">${esc(m.body)}</p>` : ''}
    ${ph.length ? `<div class="mem-grid n${Math.min(ph.length, 3)}">${ph.map(p => photoImg(thumbPath(p))).join('')}</div>` : ''}
    ${memActions(t, m)}
  </article>`;
}
async function toggleLike(t, mid) {
  const L = state.mem[t.id].likes, arr = L[mid] ||= [], mine = arr.includes(state.user.id);
  L[mid] = mine ? arr.filter(u => u !== state.user.id) : [...arr, state.user.id];   // 先更新畫面
  document.querySelectorAll(`[data-like="${mid}"]`).forEach(b => { b.outerHTML = memActions(t, memById(t.id, mid)).match(/<button[\s\S]*?<\/button>/)[0]; });
  bindLikes(t, document);
  const { error } = mine
    ? await sb.from('memory_likes').delete().eq('memory_id', mid).eq('user_id', state.user.id)
    : await sb.from('memory_likes').insert({ memory_id: mid, trip_id: t.id });
  if (error) { toast(errText(error)); await loadMemories(t.id); rerenderTrip(); }
}
function bindLikes(t, root) {
  root.querySelectorAll('[data-like]').forEach(b => { b.onclick = e => { e.stopPropagation(); toggleLike(t, b.dataset.like); }; });
}
const rerenderTrip = () => { const v = state.tripView; if (state.screen === 'trip' && v) go('trip', v, { quiet: true }); };

// 紀錄分頁：跟行程一樣依天數切換；每天用行程的景點當小標題，下面放這個景點的紀錄，沒掛景點的放在「其他」
// focus：從行程卡片的 📷 跳過來時，要捲到的景點
function memoTabHtml(t, focus, day) {
  const M = state.mem[t.id];
  if (M === null) return '<div class="empty">旅行紀錄還沒啟用<br>請先在 Supabase 執行 004_memories.sql</div>';
  if (!M) return '<div class="empty">載入中…</div>';
  const days = tripDays(t), stops = dayItems(t.id, day), edit = canEdit(t);
  const allIds = new Set((state.items[t.id] || []).map(i => i.id));
  const under = id => M.list.filter(m => m.item_id === id);
  const others = M.list.filter(m => m.day === day && !(m.item_id && allIds.has(m.item_id)));
  const add = id => edit ? `<button class="st-add" data-memadd="${id}" aria-label="新增紀錄">＋</button>` : '';
  const group = (id, time, title, list, empty) => `
    <div class="st-head" id="st-${id || 'other'}"><span class="st-time">${time}</span><span class="st-name">${title}</span>${add(id)}</div>
    ${list.length ? `<div class="st-logs">${list.map(m => memCardHtml(t, m, true)).join('')}</div>` : empty ? `<p class="st-empty">${empty}</p>` : ''}`;
  const n = stops.reduce((a, i) => a + under(i.id).length, 0) + others.length;
  return `
  <div class="days" role="tablist" aria-label="天數">${Array.from({ length: days }, (_, k) => `<button class="day" data-day="${k + 1}" aria-pressed="${k + 1 === day}"><b>D${k + 1}</b>${dayLabel(t, k + 1) ? `<small>${dayLabel(t, k + 1)}</small>` : ''}</button>`).join('')}</div>
  <p class="sub" style="font-size:12px;margin:-4px 0 0">Day ${day} 共 ${n} 則紀錄${edit ? '・按景點旁的＋直接記在那裡' : ''}</p>
  ${stops.map(i => group(i.id, esc(i.time || '--:--'), esc(i.title), under(i.id), '還沒有紀錄')).join('')}
  ${group('', '其他', stops.length ? '沒掛在景點上' : '這天的紀錄', others, stops.length ? '' : '還沒有紀錄')}`;
}
function mountMemoTab(t, focus, day) {
  $app.querySelectorAll('[data-day]').forEach(b => b.onclick = () => go('trip', { id: t.id, tab: 'memo', day: +b.dataset.day }, { quiet: true }));
  $app.querySelectorAll('[data-memadd]').forEach(b => b.onclick = () => memEditSheet(t, null, { day, item: b.dataset.memadd || null }));
  $app.querySelectorAll('.mem').forEach(el => {
    const open = () => memDetailSheet(t, el.dataset.mem);
    el.onclick = open; el.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
  bindLikes(t, $app);
  hydratePhotos($app);
  $app.querySelector('.day[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  const f = focus && document.getElementById('st-' + focus);
  if (f) { f.scrollIntoView({ block: 'start' }); $scroll.scrollTop -= 80; f.classList.add('flash'); }
}

// 新增／編輯紀錄
function memEditSheet(t, m, { day = 1, item = null } = {}) {
  const days = tripDays(t);
  const keep = [...(m?.photos || [])], picks = [];   // keep：原本的照片路徑；picks：新選的檔案
  const v = m || { body: '', day: item ? ((state.items[t.id] || []).find(x => x.id === item)?.day || day) : day, item_id: item };
  const stopOpts = d => `<option value="">不掛在景點上</option>` + dayItems(t.id, d).map(i => `<option value="${i.id}" ${i.id === v.item_id ? 'selected' : ''}>${esc((i.time ? i.time + ' ' : '') + i.title)}</option>`).join('');
  openSheet(`<p class="eyebrow">${m ? 'EDIT LOG' : 'NEW LOG'}</p><h1 style="font-size:24px">${m ? '編輯紀錄' : '新增紀錄'}</h1>
    <div class="mem-picks" id="mPicks"></div>
    <label class="btn sec" style="border-style:dashed" id="mPickBtn">＋ 選擇照片<input type="file" accept="image/*" multiple hidden id="mFile"></label>
    <div><label for="mBody">想記下什麼（選填）</label><textarea id="mBody" class="input" maxlength="1000" rows="4" style="height:auto;padding:12px 14px;resize:none" placeholder="今天最難忘的事…">${esc(v.body || '')}</textarea></div>
    <div class="row">
      <div class="grow"><label for="mDay">第幾天</label><select id="mDay" class="input">${Array.from({ length: days }, (_, k) => `<option value="${k + 1}" ${k + 1 === v.day ? 'selected' : ''}>Day ${k + 1}${dayLabel(t, k + 1) ? '（' + dayLabel(t, k + 1) + '）' : ''}</option>`).join('')}</select></div>
      <div class="grow"><label for="mItem">景點（選填）</label><select id="mItem" class="input">${stopOpts(v.day)}</select></div>
    </div>
    <p class="err" id="mErr"></p>
    <button class="btn" id="mSave">${m ? '儲存' : '發布紀錄'}</button>
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const urls = new Map();
    const draw = () => {
      q('#mPicks').innerHTML = keep.map((p, k) => `<span class="mem-pick">${photoImg(thumbPath(p))}<button data-rk="${k}" aria-label="移除這張照片">✕</button></span>`).join('')
        + picks.map((f, k) => { if (!urls.has(f)) urls.set(f, URL.createObjectURL(f)); return `<span class="mem-pick"><img src="${urls.get(f)}" alt="新選的照片"><button data-rp="${k}" aria-label="移除這張照片">✕</button></span>`; }).join('');
      q('#mPickBtn').hidden = keep.length + picks.length >= MEM_MAX_PHOTOS;
      q('#mPicks').querySelectorAll('[data-rk]').forEach(b => b.onclick = () => { keep.splice(+b.dataset.rk, 1); draw(); });
      q('#mPicks').querySelectorAll('[data-rp]').forEach(b => b.onclick = () => { picks.splice(+b.dataset.rp, 1); draw(); });
      hydratePhotos(q('#mPicks'));
    };
    draw();
    q('#mFile').onchange = e => {
      const room = MEM_MAX_PHOTOS - keep.length - picks.length, files = [...e.target.files];
      picks.push(...files.slice(0, room));
      if (files.length > room) toast(`一則紀錄最多 ${MEM_MAX_PHOTOS} 張照片`);
      e.target.value = ''; draw();
    };
    q('#mDay').onchange = () => { v.item_id = q('#mItem').value || null; q('#mItem').innerHTML = stopOpts(+q('#mDay').value); };
    const cleanup = () => urls.forEach(u => URL.revokeObjectURL(u));
    q('[data-close]').onclick = () => { cleanup(); close(); };
    q('#mSave').onclick = async () => {
      const err = q('#mErr'), btn = q('#mSave'); err.textContent = '';
      const body = q('#mBody').value.trim();
      if (!body && !keep.length && !picks.length) { err.textContent = '請至少放一張照片或寫幾個字'; return; }
      btn.disabled = true;
      const id = m?.id || crypto.randomUUID();
      let added = [];
      try {
        added = await uploadPhotos(t, id, picks, (k, n) => { btn.textContent = `上傳照片 ${k}/${n}…`; });
        btn.textContent = '儲存中…';
        const row = { body: body || null, day: +q('#mDay').value, item_id: q('#mItem').value || null, photos: [...keep, ...added], updated_at: new Date().toISOString() };
        const { error } = m ? await sb.from('memories').update(row).eq('id', id) : await sb.from('memories').insert({ ...row, id, trip_id: t.id });
        if (error) throw error;
        if (m) { const gone = m.photos.filter(p => !keep.includes(p)); if (gone.length) removePhotos(gone); }
        await loadMemories(t.id); cleanup(); close();
        const it = row.item_id && (state.items[t.id] || []).find(x => x.id === row.item_id);
        go('trip', { id: t.id, tab: 'memo', day: it ? it.day : row.day, focus: row.item_id || 'other' }, { quiet: true });
      } catch (e) {
        if (added.length) removePhotos(added);
        btn.disabled = false; btn.textContent = m ? '儲存' : '發布紀錄'; err.textContent = errText(e);
      }
    };
  });
}

// 紀錄內容：大圖、愛心、留言
function memDetailSheet(t, mid) {
  const m = memById(t.id, mid);
  if (!m) return;
  const own = m.created_by === state.user.id, owner = myRole(t) === 'owner';
  const cmts = () => (state.mem[t.id].comments[mid] || []).map(c => `<div class="cmt">${avatarHtml(c.profiles)}<div class="grow"><b>${esc(c.profiles?.nickname)}</b> <span class="sub" style="font-size:11px">${timeAgo(c.created_at)}</span><div>${esc(c.body)}</div></div>
      ${c.user_id === state.user.id || owner ? `<button class="cmt-del" data-dc="${c.id}" aria-label="刪除留言">✕</button>` : ''}</div>`).join('') || '<p class="sub" style="margin:0;font-size:13px">還沒有留言</p>';
  openSheet(`<div class="row" style="gap:10px">${avatarHtml(m.profiles)}<div class="grow"><b>${esc(m.profiles?.nickname)}</b><div class="sub" style="font-size:12px">${memMeta(t, m)}・${timeAgo(m.created_at)}</div></div></div>
    ${m.body ? `<p class="mem-body" style="-webkit-line-clamp:unset">${esc(m.body)}</p>` : ''}
    ${(m.photos || []).map(p => photoImg(p, 'mem-big')).join('')}
    ${memActions(t, m)}
    <div class="cmts" id="cmts">${cmts()}</div>
    <div class="row"><input id="cIn" class="input grow" maxlength="300" placeholder="留言…" enterkeyhint="send"><button class="btn" id="cSend" style="width:auto;padding:0 18px">送出</button></div>
    ${own && canEdit(t) ? '<button class="btn sec" id="mEdit">編輯這則紀錄</button>' : ''}
    ${own || owner ? '<button class="btn sec danger" id="mDel">刪除這則紀錄</button>' : ''}
    <button class="btn sec" data-close>關閉</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    hydratePhotos(el); bindLikes(t, el);
    el.onClose = () => { if (!el.toEdit) rerenderTrip(); };
    q('[data-close]').onclick = close;
    const bindDel = () => q('#cmts').querySelectorAll('[data-dc]').forEach(b => b.onclick = async () => {
      const { error } = await sb.from('memory_comments').delete().eq('id', b.dataset.dc);
      if (error) { toast(errText(error)); return; }
      state.mem[t.id].comments[mid] = (state.mem[t.id].comments[mid] || []).filter(c => c.id !== b.dataset.dc);
      q('#cmts').innerHTML = cmts(); bindDel();
    });
    bindDel();
    const send = async () => {
      const body = q('#cIn').value.trim();
      if (!body) return;
      q('#cSend').disabled = true;
      const { data, error } = await sb.from('memory_comments').insert({ memory_id: mid, trip_id: t.id, body }).select('id,memory_id,user_id,body,created_at,profiles(*)').single();
      q('#cSend').disabled = false;
      if (error) { toast(errText(error)); return; }
      (state.mem[t.id].comments[mid] ||= []).push(data);
      q('#cIn').value = ''; q('#cmts').innerHTML = cmts(); bindDel();
    };
    q('#cSend').onclick = send;
    q('#cIn').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) send(); };
    q('#mEdit') && (q('#mEdit').onclick = () => { el.toEdit = true; close(); memEditSheet(t, m); });
    q('#mDel') && twoStep(q('#mDel'), '再按一次確認刪除', async () => {
      const { error } = await sb.from('memories').delete().eq('id', mid);
      if (error) throw error;
      if (m.photos?.length) removePhotos(m.photos);
      await loadMemories(t.id); close();
    });
  });
}

// 景點卡片上的紀錄數、景點面板裡的紀錄入口
const memCount = (id, itemId) => memList(id).filter(m => m.item_id === itemId).length;
function memLinks(t, it) {
  if (state.mem[t.id] === null) return '';
  const n = memCount(t.id, it.id);
  return `${n ? `<button class="btn sec" data-mlook>看這裡的紀錄（${n}）</button>` : ''}${canEdit(t) ? '<button class="btn sec" data-mnew style="border-style:dashed">＋ 為這裡寫一則紀錄</button>' : ''}`;
}
function bindMemLinks(t, it, el, close) {
  const look = el.querySelector('[data-mlook]'), add = el.querySelector('[data-mnew]');
  look && (look.onclick = () => { close(); go('trip', { id: t.id, tab: 'memo', day: it.day, focus: it.id }, { quiet: true }); });
  add && (add.onclick = () => { close(); memEditSheet(t, null, { day: it.day, item: it.id }); });
}

// ===== 帳本：記帳、分帳、結清 =====
const CURRENCIES = [['TWD', '新台幣'], ['JPY', '日圓'], ['KRW', '韓元'], ['USD', '美元'], ['EUR', '歐元'], ['CNY', '人民幣'], ['HKD', '港幣'], ['THB', '泰銖'], ['SGD', '新加坡幣'],
  ['VND', '越南盾'], ['MYR', '馬幣'], ['PHP', '菲律賓披索'], ['GBP', '英鎊'], ['AUD', '澳幣'], ['CAD', '加幣'], ['CHF', '瑞士法郎'], ['SEK', '瑞典克朗'], ['NOK', '挪威克朗'], ['DKK', '丹麥克朗']];
const NO_DECIMAL = new Set(['TWD', 'JPY', 'KRW', 'VND']);
const curName = c => (CURRENCIES.find(x => x[0] === c) || [c, c])[1];
const decOf = c => NO_DECIMAL.has(c) ? 0 : 2;
const fmtMoney = (v, c) => { try { return new Intl.NumberFormat('zh-TW', { style: 'currency', currency: c, minimumFractionDigits: 0, maximumFractionDigits: decOf(c) }).format(v); } catch { return `${c} ${(+v).toFixed(decOf(c))}`; } };
const EXP_CATS = [['food', '🍜', '餐飲'], ['transport', '🚃', '交通'], ['stay', '🏨', '住宿'], ['ticket', '🎫', '門票'], ['shopping', '🛍️', '購物'], ['other', '📦', '其他']];
const catOf = k => EXP_CATS.find(c => c[0] === k) || EXP_CATS[5];
const SPLIT_MODES = [['equal', '平均'], ['amount', '指定金額'], ['shares', '份數'], ['personal', '個人']];
const num = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

// 匯率：ExchangeRate-API 免費版，每支手機每種結算幣別 12 小時內只抓一次
async function getRates(base) {
  const key = 'st.fx.' + base, c = store.get(key);
  if (c && Date.now() - c.at < 12 * 3600e3) return c;
  try {
    const r = await fetch(`https://open.er-api.com/v6/latest/${base}`);
    const j = await r.json();
    if (j.result !== 'success') throw new Error(j['error-type'] || 'fx');
    const v = { at: Date.now(), updated: j.time_last_update_unix * 1000, rates: j.rates };
    store.set(key, v); return v;
  } catch (e) { console.warn('匯率', e); return c || null; }   // 抓不到就用上次存的（可能是舊的）
}
// 1 單位 cur 等於多少 base
async function autoRate(cur, base) {
  if (cur === base) return { rate: 1, auto: true };
  const fx = await getRates(base);
  const r = fx?.rates?.[cur];
  return r ? { rate: 1 / r, auto: true, updated: fx.updated } : { rate: null, auto: false };
}

// state.money[航程 id] = { list, settles }；null 代表資料庫還沒設定好
async function loadMoney(id) {
  const [e, s] = await Promise.all([
    sb.from('expenses').select('*').eq('trip_id', id).order('created_at', { ascending: false }),
    sb.from('settlements').select('*').eq('trip_id', id).order('created_at', { ascending: false }),
  ]);
  const err = e.error || s.error;
  if (err) {
    if (isNetErr(err)) { state.money[id] = snapLoad('money.' + id) || { list: [], settles: [] }; goneOffline(); return; }
    if (/expenses|settlements|schema cache|does not exist/i.test(err.message)) { state.money[id] = null; return; }
    throw err;
  }
  state.money[id] = { list: e.data.map(x => ({ ...x, amount: num(x.amount), rate: num(x.rate) })), settles: s.data.map(x => ({ ...x, amount: num(x.amount) })) };
  snapSave('money.' + id, state.money[id]);
}
const baseCur = t => t.base_currency || 'TWD';
// 一筆花費每個人該負擔多少（結算幣別）
function shareOf(e) {
  const total = e.amount * e.rate, sh = e.shares || {}, ids = Object.keys(sh);
  if (e.split_mode === 'personal') return { [e.paid_by]: total };
  if (e.split_mode === 'amount') return Object.fromEntries(ids.map(u => [u, num(sh[u]) * e.rate]));
  const w = u => e.split_mode === 'equal' ? 1 : num(sh[u]);
  const sum = ids.reduce((a, u) => a + w(u), 0) || 1;
  return Object.fromEntries(ids.map(u => [u, total * w(u) / sum]));
}
// 每個人的結餘：正數＝別人欠他，負數＝他欠別人
function balances(t) {
  const M = state.money[t.id], bal = {};
  t.trip_members.forEach(m => { bal[m.user_id] = 0; });
  for (const e of M.list) {
    if (e.split_mode === 'personal') continue;
    bal[e.paid_by] = (bal[e.paid_by] || 0) + e.amount * e.rate;
    for (const [u, v] of Object.entries(shareOf(e))) bal[u] = (bal[u] || 0) - v;
  }
  for (const s of M.settles) { bal[s.from_user] = (bal[s.from_user] || 0) + s.amount; bal[s.to_user] = (bal[s.to_user] || 0) - s.amount; }
  return bal;
}
// 用最少筆數結清：每次讓欠最多的人還給被欠最多的人
function settlePlan(bal, cur) {
  const eps = decOf(cur) ? 0.005 : 0.5;
  const cred = Object.entries(bal).filter(([, v]) => v > eps).map(([u, v]) => ({ u, v })).sort((a, b) => b.v - a.v);
  const debt = Object.entries(bal).filter(([, v]) => v < -eps).map(([u, v]) => ({ u, v: -v })).sort((a, b) => b.v - a.v);
  const out = [];
  while (cred.length && debt.length) {
    const c = cred[0], d = debt[0], x = Math.min(c.v, d.v);
    out.push({ from: d.u, to: c.u, amount: +x.toFixed(decOf(cur)) });
    c.v -= x; d.v -= x;
    if (c.v <= eps) cred.shift();
    if (d.v <= eps) debt.shift();
  }
  return out.filter(p => p.amount > 0);
}
const memberOf = (t, uid) => t.trip_members.find(m => m.user_id === uid);
const nameOf = (t, uid) => uid === state.user.id ? '你' : (memberOf(t, uid)?.profiles?.nickname || '已離開的成員');
const avatarOf = (t, uid) => avatarHtml(memberOf(t, uid)?.profiles || { nickname: '?' });

function moneyTabHtml(t) {
  const M = state.money[t.id], cur = baseCur(t), me = state.user.id;
  if (M === null) return '<div class="empty">帳本還沒啟用<br>請先在 Supabase 執行 008_expenses.sql</div>';
  if (!M) return '<div class="empty">載入中…</div>';
  const shared = M.list.filter(e => e.split_mode !== 'personal');
  const total = shared.reduce((a, e) => a + e.amount * e.rate, 0);
  const mine = M.list.reduce((a, e) => a + (shareOf(e)[me] || 0), 0);
  const bal = balances(t), myBal = bal[me] || 0, plan = settlePlan(bal, cur);
  const eps = decOf(cur) ? 0.005 : 0.5;
  const byDay = {};
  M.list.forEach(e => (byDay[e.day || 0] ||= []).push(e));
  const days = Object.keys(byDay).map(Number).sort((a, b) => (a || 99) - (b || 99));
  return `
  <div class="card money-sum">
    <div class="row" style="justify-content:space-between"><span class="sub" style="font-size:13px">結算幣別</span>
      <button class="chip" id="baseCur" style="cursor:pointer;background:transparent;min-height:30px">${cur} ${curName(cur)}${canEdit(t) ? ' ✎' : ''}</button></div>
    <div class="money-grid">
      <div><span>分帳總花費</span><b>${fmtMoney(total, cur)}</b></div>
      <div><span>我的花費</span><b>${fmtMoney(mine, cur)}</b></div>
      <div><span>我的結餘</span><b class="${myBal > eps ? 'pos' : myBal < -eps ? 'neg' : ''}">${Math.abs(myBal) <= eps ? '已結清' : (myBal > 0 ? '應收 ' : '應付 ') + fmtMoney(Math.abs(myBal), cur)}</b></div>
    </div>
  </div>
  ${plan.length ? `<div class="card"><b>怎麼結清最快</b><div class="sub" style="font-size:12px;margin:2px 0 6px">照下面轉帳就能全部結清（共 ${plan.length} 筆）</div>
    ${plan.map((p, k) => `<div class="settle-row">${avatarOf(t, p.from)}<span class="grow"><b>${esc(nameOf(t, p.from))}</b> → <b>${esc(nameOf(t, p.to))}</b><br><span class="mono">${fmtMoney(p.amount, cur)}</span></span>
      ${p.from === me || p.to === me ? `<button class="chip" data-settle="${k}" style="cursor:pointer;background:transparent;color:var(--mint);border-color:var(--mint);min-height:32px">${p.from === me ? '我已還款' : '已收到'}</button>` : ''}</div>`).join('')}</div>`
    : shared.length ? '<div class="card" style="text-align:center"><b>🎉 大家都結清了</b></div>' : ''}
  <button class="btn" id="addExp">＋ 記一筆</button>
  ${M.list.length ? days.map(d => `<div class="mem-day"><b>${d ? 'DAY ' + d : '未指定日期'}</b>${d && dayLabel(t, d) ? `<span>${dayLabel(t, d)}</span>` : ''}</div>
    ${byDay[d].map(e => {
      const c = catOf(e.category), my = shareOf(e)[me] || 0;
      const who = e.split_mode === 'personal' ? '🔒 個人花費' : `${esc(nameOf(t, e.paid_by))}付・${e.split_mode === 'equal' ? Object.keys(e.shares).length + ' 人平分' : e.split_mode === 'shares' ? '依份數' : '指定金額'}`;
      return `<div class="exp" data-exp="${e.id}" role="button" tabindex="0"><span class="exp-cat" aria-hidden="true">${c[1]}</span>
        <span class="grow" style="min-width:0"><span class="ttl">${esc(e.title)}</span><span class="nt">${who}</span></span>
        <span class="exp-amt"><b>${fmtMoney(e.amount, e.currency)}</b>${e.currency !== cur ? `<small>≈ ${fmtMoney(e.amount * e.rate, cur)}</small>` : ''}${my && e.split_mode !== 'personal' ? `<small>你 ${fmtMoney(my, cur)}</small>` : ''}</span></div>`;
    }).join('')}`).join('') : '<div class="empty">還沒有任何花費<br>吃飯、交通、住宿，花了錢就記一筆</div>'}
  ${M.settles.length ? `<div class="mem-day"><b>還款紀錄</b></div><div class="card">${M.settles.map(s => `<div class="settle-row">${avatarOf(t, s.from_user)}<span class="grow">${esc(nameOf(t, s.from_user))} 還給 ${esc(nameOf(t, s.to_user))}<br><span class="mono">${fmtMoney(s.amount, cur)}</span>　<span class="sub" style="font-size:11px">${timeAgo(s.created_at)}</span></span>
      ${s.created_by === me || myRole(t) === 'owner' ? `<button class="cmt-del" data-unsettle="${s.id}" aria-label="刪除這筆還款紀錄">✕</button>` : ''}</div>`).join('')}</div>` : ''}
  <p class="sub" style="font-size:11px;text-align:center;margin:4px 0 0">匯率為每日參考值，可在每筆帳手動修改・<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener" style="color:inherit">Rates By Exchange Rate API</a></p>`;
}
function mountMoneyTab(t) {
  const cur = baseCur(t), plan = state.money[t.id] ? settlePlan(balances(t), cur) : [];
  $('#addExp') && ($('#addExp').onclick = () => expenseSheet(t, null));
  $app.querySelectorAll('[data-exp]').forEach(el => {
    const open = () => expenseSheet(t, state.money[t.id].list.find(e => e.id === el.dataset.exp));
    el.onclick = open; el.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
  $app.querySelectorAll('[data-settle]').forEach(b => b.onclick = () => settleSheet(t, plan[+b.dataset.settle]));
  $app.querySelectorAll('[data-unsettle]').forEach(b => twoStep(b, '再按一次刪除', async () => {
    const { error } = await sb.from('settlements').delete().eq('id', b.dataset.unsettle);
    if (error) throw error;
    await loadMoney(t.id); rerenderTrip();
  }));
  $('#baseCur') && ($('#baseCur').onclick = () => {
    if (!canEdit(t)) { toast('只有團主和船員可以更改結算幣別'); return; }
    if (state.money[t.id]?.list.length) { toast('已經有記帳了，不能再更改結算幣別'); return; }
    openSheet(`<p class="eyebrow">BASE CURRENCY</p><h1 style="font-size:24px">結算幣別</h1>
      <p class="sub" style="margin:0;font-size:13px">每筆帳最後都換算成這個幣別來分帳。開始記帳後就不能再改。</p>
      <select id="bcSel" class="input">${CURRENCIES.map(([c, n]) => `<option value="${c}" ${c === cur ? 'selected' : ''}>${c} ${n}</option>`).join('')}</select>
      <button class="btn" id="bcSave">儲存</button><button class="btn sec" data-close>取消</button>`, (el, close) => {
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('#bcSave').onclick = async () => {
        const { error } = await sb.from('trips').update({ base_currency: el.querySelector('#bcSel').value }).eq('id', t.id);
        if (error) { toast(errText(error)); return; }
        await loadTrips(); close(); rerenderTrip();
      };
    });
  });
}

function settleSheet(t, p) {
  const cur = baseCur(t);
  openSheet(`<p class="eyebrow">SETTLE UP</p><h1 style="font-size:24px">${esc(nameOf(t, p.from))} → ${esc(nameOf(t, p.to))}</h1>
    <div><label for="sAmt">還款金額（${cur}）</label><input id="sAmt" class="input mono" inputmode="decimal" value="${p.amount}"></div>
    <p class="sub" style="margin:0;font-size:13px">記下這筆之後，雙方的結餘會一起更新。只是紀錄，不會真的轉帳。</p>
    <p class="err" id="sErr"></p>
    <button class="btn" id="sSave">記下還款</button><button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    q('[data-close]').onclick = close;
    q('#sSave').onclick = async () => {
      const amount = num(q('#sAmt').value);
      if (amount <= 0) { q('#sErr').textContent = '請輸入金額'; return; }
      q('#sSave').disabled = true;
      const { error } = await sb.from('settlements').insert({ trip_id: t.id, from_user: p.from, to_user: p.to, amount: +amount.toFixed(decOf(cur)) });
      if (error) { q('#sSave').disabled = false; q('#sErr').textContent = errText(error); return; }
      await loadMoney(t.id); close(); rerenderTrip(); toast('已記下還款');
    };
  });
}

// 新增／編輯一筆花費（別人記的只能看；團主可以刪）
function expenseSheet(t, e) {
  const me = state.user.id, cur = baseCur(t), mine = !e || e.created_by === me;
  const ms = t.trip_members;
  if (!mine) {
    const sh = shareOf(e);
    openSheet(`<p class="eyebrow">${catOf(e.category)[1]} ${catOf(e.category)[2]}</p><h1 style="font-size:24px">${esc(e.title)}</h1>
      <div class="card"><div class="row" style="justify-content:space-between"><span>金額</span><b>${fmtMoney(e.amount, e.currency)}</b></div>
        ${e.currency !== cur ? `<div class="row sub" style="justify-content:space-between;font-size:13px"><span>匯率 1 ${e.currency} = ${(+e.rate).toPrecision(4)} ${cur}</span><span>≈ ${fmtMoney(e.amount * e.rate, cur)}</span></div>` : ''}
        <div class="row" style="justify-content:space-between"><span>付款人</span><b>${esc(nameOf(t, e.paid_by))}</b></div></div>
      <div class="card"><b>分攤</b>${Object.entries(sh).map(([u, v]) => `<div class="settle-row">${avatarOf(t, u)}<span class="grow">${esc(nameOf(t, u))}</span><span class="mono">${fmtMoney(v, cur)}</span></div>`).join('')}</div>
      ${e.note ? `<p class="sub" style="white-space:pre-line;margin:0">${esc(e.note)}</p>` : ''}
      <p class="sub" style="font-size:12px;margin:0">這筆是 ${esc(nameOf(t, e.created_by))} 記的，只有記的人可以修改</p>
      ${myRole(t) === 'owner' ? '<button class="btn sec danger" id="xDel">刪除這筆</button>' : ''}
      <button class="btn sec" data-close>關閉</button>`, (el, close) => {
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('#xDel') && twoStep(el.querySelector('#xDel'), '再按一次確認刪除', async () => {
        const { error } = await sb.from('expenses').delete().eq('id', e.id);
        if (error) throw error;
        await loadMoney(t.id); close(); rerenderTrip();
      });
    });
    return;
  }
  const lastCur = store.get('st.cur.' + t.id) || cur;
  const v = e ? { ...e, shares: { ...e.shares } } : { title: '', amount: '', currency: lastCur, rate: null, category: 'food', day: null, paid_by: me, split_mode: 'equal', shares: Object.fromEntries(ms.map(m => [m.user_id, 1])), note: '' };
  let rateAuto = !e, mode = v.split_mode;
  // 每種分攤方式各自記住輸入過的值，切換時不會不見
  const vals = { equal: mode === 'equal' ? { ...v.shares } : Object.fromEntries(ms.map(m => [m.user_id, 1])), amount: mode === 'amount' ? { ...v.shares } : {}, shares: mode === 'shares' ? { ...v.shares } : Object.fromEntries(ms.map(m => [m.user_id, 1])) };
  const days = tripDays(t);
  openSheet(`<p class="eyebrow">${e ? 'EDIT EXPENSE' : 'NEW EXPENSE'}</p><h1 style="font-size:24px">${e ? '編輯花費' : '記一筆'}</h1>
    <div class="row"><input id="xAmt" class="input grow mono money-in" inputmode="decimal" placeholder="0" value="${e ? e.amount : ''}" aria-label="金額">
      <select id="xCur" class="input" style="width:118px;flex-shrink:0" aria-label="幣別">${CURRENCIES.map(([c, n]) => `<option value="${c}" ${c === v.currency ? 'selected' : ''}>${c} ${n}</option>`).join('')}</select></div>
    <div class="rate-row" id="xRateRow"><span>1 <b id="xRateCur"></b> =</span><input id="xRate" class="input mono" inputmode="decimal" aria-label="匯率"><span>${cur}</span><small id="xRateNote"></small></div>
    <div class="cat-chips">${EXP_CATS.map(([k, ic, n]) => `<button class="food-chip" data-cat="${k}" aria-pressed="${k === v.category}">${ic} ${n}</button>`).join('')}</div>
    <div><label for="xTitle">項目</label><input id="xTitle" class="input" maxlength="60" placeholder="例如：一蘭拉麵" value="${esc(v.title)}"></div>
    <div class="row">
      <div class="grow"><label for="xPaid">誰付的</label><select id="xPaid" class="input">${ms.map(m => `<option value="${m.user_id}" ${m.user_id === v.paid_by ? 'selected' : ''}>${esc(m.user_id === me ? m.profiles?.nickname + '（你）' : m.profiles?.nickname)}</option>`).join('')}</select></div>
      <div class="grow"><label for="xDay">第幾天（選填）</label><select id="xDay" class="input"><option value="">不指定</option>${Array.from({ length: days }, (_, k) => `<option value="${k + 1}" ${k + 1 === v.day ? 'selected' : ''}>Day ${k + 1}${dayLabel(t, k + 1) ? '（' + dayLabel(t, k + 1) + '）' : ''}</option>`).join('')}</select></div>
    </div>
    <div><label>怎麼分</label><div class="tabs" id="xMode">${SPLIT_MODES.map(([k, n]) => `<button class="tab" data-mode="${k}" aria-pressed="${k === mode}">${n}</button>`).join('')}</div></div>
    <div id="xSplit"></div>
    <div><label for="xNote">備註（選填）</label><input id="xNote" class="input" maxlength="300" value="${esc(v.note || '')}"></div>
    <p class="err" id="xErr"></p>
    <button class="btn" id="xSave">${e ? '儲存' : '記下來'}</button>
    ${e ? '<button class="btn sec danger" id="xDel">刪除這筆</button>' : ''}
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const amt = () => num(q('#xAmt').value), curSel = () => q('#xCur').value, rate = () => num(q('#xRate').value);
    // 匯率：換幣別時自動帶入；手動改過就標「手動」
    const setRate = async () => {
      const c = curSel();
      q('#xRateCur').textContent = c;
      q('#xRateRow').hidden = c === cur;
      if (c === cur) { q('#xRate').value = 1; return; }
      if (!rateAuto && q('#xRate').value) return;
      q('#xRateNote').textContent = '抓取匯率中…';
      const r = await autoRate(c, cur);
      if (curSel() !== c) return;
      if (r.rate) { q('#xRate').value = +r.rate.toPrecision(6); q('#xRateNote').textContent = `自動・${new Date(r.updated).toLocaleDateString('zh-TW')} 更新`; }
      else q('#xRateNote').textContent = '抓不到匯率，請手動輸入';
      drawSplit();
    };
    if (e) { q('#xRate').value = +(+e.rate).toPrecision(6); q('#xRateCur').textContent = e.currency; q('#xRateRow').hidden = e.currency === cur; q('#xRateNote').textContent = '手動或先前的匯率'; }
    else setRate();
    q('#xCur').onchange = () => { rateAuto = true; q('#xRate').value = ''; setRate(); };
    q('#xRate').oninput = () => { rateAuto = false; q('#xRateNote').textContent = '手動'; drawSplit(); };
    el.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { v.category = b.dataset.cat; el.querySelectorAll('[data-cat]').forEach(x => x.setAttribute('aria-pressed', x === b)); });
    el.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { mode = b.dataset.mode; el.querySelectorAll('[data-mode]').forEach(x => x.setAttribute('aria-pressed', x === b)); drawSplit(); });
    const fmt = x => fmtMoney(x, curSel());
    function drawSplit() {
      const box = q('#xSplit'), a = amt();
      q('#xPaid').disabled = mode === 'personal';
      if (mode === 'personal') { q('#xPaid').value = me; box.innerHTML = '<p class="sub" style="margin:0;font-size:13px">🔒 只有你看得到，不算進分帳，只會計入「我的花費」。</p>'; return; }
      const S = vals[mode];
      if (mode === 'equal') {
        const ids = ms.filter(m => S[m.user_id]).map(m => m.user_id), each = ids.length ? a / ids.length : 0;
        box.innerHTML = ms.map(m => `<label class="split-row"><input type="checkbox" data-u="${m.user_id}" ${S[m.user_id] ? 'checked' : ''}>${avatarHtml(m.profiles)}<span class="grow">${esc(nameOf(t, m.user_id))}</span><span class="mono sub">${S[m.user_id] && a ? fmt(each) : ''}</span></label>`).join('');
        box.querySelectorAll('[data-u]').forEach(c => c.onchange = () => { if (c.checked) S[c.dataset.u] = 1; else delete S[c.dataset.u]; drawSplit(); });
      } else if (mode === 'amount') {
        const used = ms.reduce((s, m) => s + num(S[m.user_id]), 0), left = a - used;
        box.innerHTML = ms.map(m => `<div class="split-row">${avatarHtml(m.profiles)}<span class="grow">${esc(nameOf(t, m.user_id))}</span><input class="input mono split-in" inputmode="decimal" data-u="${m.user_id}" value="${S[m.user_id] ?? ''}" placeholder="0"></div>`).join('')
          + `<p class="sub split-left ${Math.abs(left) > 0.009 ? 'bad' : ''}" style="margin:0;font-size:13px">${Math.abs(left) <= 0.009 ? '✓ 金額剛好分完' : left > 0 ? `還有 ${fmt(left)} 沒分配` : `超過 ${fmt(-left)}`}</p>`;
        box.querySelectorAll('[data-u]').forEach(i => i.oninput = () => {
          S[i.dataset.u] = i.value;
          const used2 = ms.reduce((s, m) => s + num(S[m.user_id]), 0), l2 = amt() - used2, p = box.querySelector('.split-left');
          p.classList.toggle('bad', Math.abs(l2) > 0.009);
          p.textContent = Math.abs(l2) <= 0.009 ? '✓ 金額剛好分完' : l2 > 0 ? `還有 ${fmt(l2)} 沒分配` : `超過 ${fmt(-l2)}`;
        });
      } else {
        const sum = ms.reduce((s, m) => s + num(S[m.user_id]), 0);
        box.innerHTML = ms.map(m => `<div class="split-row">${avatarHtml(m.profiles)}<span class="grow">${esc(nameOf(t, m.user_id))}<br><small class="sub mono">${sum && a ? fmt(a * num(S[m.user_id]) / sum) : ''}</small></span>
          <span class="stepper"><button data-dec="${m.user_id}" aria-label="減一份">−</button><b>${num(S[m.user_id])}</b><button data-inc="${m.user_id}" aria-label="加一份">＋</button></span></div>`).join('');
        box.querySelectorAll('[data-dec]').forEach(b => b.onclick = () => { S[b.dataset.dec] = Math.max(0, num(S[b.dataset.dec]) - 1); drawSplit(); });
        box.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => { S[b.dataset.inc] = Math.min(99, num(S[b.dataset.inc]) + 1); drawSplit(); });
      }
    }
    q('#xAmt').oninput = () => { if (mode !== 'amount') drawSplit(); else box2(); };
    const box2 = () => { const i = q('#xSplit .split-in'); i?.dispatchEvent(new Event('input')); };
    drawSplit();
    q('[data-close]').onclick = close;
    q('#xSave').onclick = async () => {
      const err = q('#xErr'), a = amt(), c = curSel(), r = c === cur ? 1 : rate(); err.textContent = '';
      if (a <= 0) { err.textContent = '請輸入金額'; return; }
      if (!(r > 0)) { err.textContent = '請輸入匯率'; return; }
      const title = q('#xTitle').value.trim() || catOf(v.category)[2];
      let shares;
      if (mode === 'personal') shares = { [me]: 1 };
      else {
        const S = vals[mode];
        shares = Object.fromEntries(ms.map(m => [m.user_id, num(S[m.user_id])]).filter(([, x]) => x > 0));
        if (!Object.keys(shares).length) { err.textContent = '請至少選一個人分攤'; return; }
        if (mode === 'amount') { const used = Object.values(shares).reduce((s, x) => s + x, 0); if (Math.abs(used - a) > 0.009) { err.textContent = '每個人的金額加起來要等於總金額'; return; } }
      }
      const row = { title, amount: +a.toFixed(2), currency: c, rate: +r.toPrecision(10), category: v.category, day: +q('#xDay').value || null, paid_by: mode === 'personal' ? me : q('#xPaid').value, split_mode: mode, shares, note: q('#xNote').value.trim() || null, updated_at: new Date().toISOString() };
      q('#xSave').disabled = true;
      const { error } = e ? await sb.from('expenses').update(row).eq('id', e.id) : await sb.from('expenses').insert({ ...row, trip_id: t.id });
      if (error) { q('#xSave').disabled = false; err.textContent = errText(error); return; }
      store.set('st.cur.' + t.id, c);
      await loadMoney(t.id); close(); rerenderTrip();
    };
    q('#xDel') && twoStep(q('#xDel'), '再按一次確認刪除', async () => {
      const { error } = await sb.from('expenses').delete().eq('id', e.id);
      if (error) throw error;
      await loadMoney(t.id); close(); rerenderTrip();
    });
    if (!e) setTimeout(() => q('#xAmt').focus(), 60);
  });
}


// ===== 訪客瀏覽連結 =====
const shareLink = tok => `${location.origin}${location.pathname}?view=${tok}`;
const shareIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M5 12v6a2 2 0 002 2h10a2 2 0 002-2v-6"/></svg>';
function shareSheet(t) {
  const tok = t.share_token, edit = canEdit(t);
  openSheet(`<p class="eyebrow">GUEST LINK</p><h1 style="font-size:24px">分享給訪客</h1>
    <p class="sub" style="margin:0;font-size:13px">拿到連結的人<b>不用登入</b>就能看這趟的<b>行程</b>，不能修改，也看不到紀錄、帳本和船員資料。</p>
    ${tok ? `<div class="qr-box" id="sQr"></div>
      <div class="share-link mono">${esc(shareLink(tok))}</div>
      <div class="row"><button class="btn" id="sShare">分享</button><button class="btn sec" id="sCopy" style="width:auto;padding:0 18px;white-space:nowrap;flex-shrink:0">複製</button></div>
      ${edit ? '<button class="btn sec" id="sRenew">重新產生連結（舊連結會失效）</button><button class="btn sec danger" id="sOff">關閉分享</button>' : ''}`
      : edit ? '<button class="btn" id="sOn">開啟訪客連結</button>' : '<div class="empty" style="padding:16px">團主或船員還沒開啟訪客連結</div>'}
    <p class="err" id="sErr"></p>
    <button class="btn sec" data-close>關閉</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    q('[data-close]').onclick = close;
    const set = async (on, btn) => {
      btn.disabled = true;
      const { error } = await sb.rpc('set_trip_share', { p_trip: t.id, p_on: on });
      if (error) { btn.disabled = false; q('#sErr').textContent = /set_trip_share|schema cache|function/i.test(error.message) ? '分享功能還沒啟用：請先在 Supabase 執行 009_share.sql' : errText(error); return; }
      await loadTrips(); close(); toast(on ? '訪客連結已開啟' : '已關閉分享'); if (on) shareSheet(tripById(t.id));
    };
    q('#sOn') && (q('#sOn').onclick = e => set(true, e.currentTarget));
    q('#sRenew') && twoStep(q('#sRenew'), '再按一次：舊連結會失效', () => set(true, q('#sRenew')));
    q('#sOff') && twoStep(q('#sOff'), '再按一次確認關閉', () => set(false, q('#sOff')));
    if (!tok) return;
    const link = shareLink(tok), text = `來看看「${t.name}」的行程`;
    import('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/+esm').then(m => {
      const qr = m.default(0, 'M'); qr.addData(link); qr.make();
      const box = q('#sQr'); if (box) { box.innerHTML = qr.createSvgTag(3, 0); const svg = box.querySelector('svg'); svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%'); }
    }).catch(() => q('#sQr')?.remove());
    q('#sCopy').onclick = () => copyText(link, '訪客連結已複製');
    q('#sShare').onclick = async () => {
      if (navigator.share) { try { await navigator.share({ title: t.name, text, url: link }); } catch { } }
      else copyText(link, '訪客連結已複製');
    };
  });
}

// 訪客頁：不用登入，只能看行程
screens.guest = ({ token, day = 1 }) => {
  const G = state.guest;
  if (!G) return `<section class="screen" style="justify-content:center;text-align:center"><div class="empty">這個連結已經失效，或航程已關閉分享</div>
    <button class="btn" id="gStart">用 STAR TRIP 規劃自己的旅程</button></section>`;
  const t = G.trip, days = tripDays(t);
  day = Math.min(Math.max(1, +day || 1), days);
  const items = dayItems('guest', day);
  return `
<section class="screen">
  <p class="eyebrow">GUEST VIEW・唯讀</p>
  <div class="ticket" style="cursor:default"><span class="stripe" style="background:${esc(t.color)}"></span>
    <span class="main"><span class="route">${esc(t.from_code)}<svg width="22" height="14" viewBox="0 0 44 14" aria-hidden="true"><path d="M2 7h30" stroke="#9D8CFF" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/><circle cx="38" cy="7" r="4.5" fill="${esc(t.color)}"/></svg>${esc(t.to_code)}</span>
      <span class="name" style="display:block">${esc(t.name)}</span><span class="date" style="display:block">${fmtRange(t.start_date, t.end_date)}</span></span>
    <span class="stub"><span class="sub" style="font-size:12px">${t.member_count} 位船員</span></span></div>
  <div class="days" role="tablist" aria-label="天數">${Array.from({ length: days }, (_, k) => `<button class="day" data-day="${k + 1}" aria-pressed="${k + 1 === day}"><b>D${k + 1}</b>${dayLabel(t, k + 1) ? `<small>${dayLabel(t, k + 1)}</small>` : ''}</button>`).join('')}</div>
  <div class="items">${items.length ? items.map(it => `<div class="item" style="cursor:default">
      <span class="time">${esc(it.time || '--:--')}</span>
      <span class="grow"><span class="ttl">${esc(it.title)}</span>${it.note ? `<span class="nt" style="white-space:normal">${esc(it.note)}</span>` : ''}</span>
      <a class="maplink" href="${mapsUrl(it)}" target="_blank" rel="noopener" aria-label="在 Google Maps 開啟 ${esc(it.title)}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0112 2.5a7 7 0 017 7C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg></a>
    </div>`).join('') : `<div class="empty" style="padding:24px 10px">Day ${day} 還沒有安排</div>`}</div>
  <div class="spacer"></div>
  <button class="btn sec" id="gStart">用 STAR TRIP 規劃自己的旅程</button>
</section>`;
};
screens.guest.load = async ({ token }) => {
  if (state.guest?.token === token) return;
  const { data, error } = await sb.rpc('shared_trip', { p_token: token });
  if (error || !data) { state.guest = null; return; }
  state.guest = { token, trip: { ...data.trip, id: 'guest' } };
  state.items.guest = data.items;
};
screens.guest.mount = ({ token }) => {
  $app.querySelectorAll('[data-day]').forEach(b => b.onclick = () => go('guest', { token, day: +b.dataset.day }, { quiet: true }));
  $app.querySelector('.day[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  $('#gStart').onclick = () => { location.href = location.pathname; };
};
// 成員列放不下時，把超出的人藏起來，改顯示「…」
function fitCrewRow() {
  const row = $('#tripCrew'); if (!row) return;
  const box = row.querySelector('.crew-chips'), more = row.querySelector('.crew-more'), chips = [...box.children];
  chips.forEach(c => { c.hidden = false; }); more.hidden = true;
  if (box.scrollWidth <= box.clientWidth + 1) return;
  more.hidden = false;
  for (let k = chips.length - 1; k > 0 && box.scrollWidth > box.clientWidth + 1; k--) chips[k].hidden = true;
}
// ===== 即拍：選照片 → 依拍攝時間自動判斷航程、第幾天、景點 → 一鍵發布 =====
// 讀 JPEG 的拍攝時間（EXIF DateTimeOriginal）；讀不到就用檔案時間
async function photoTime(file) {
  try {
    const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (buf.getUint16(0) !== 0xFFD8) throw 0;
    let o = 2;
    while (o + 4 < buf.byteLength) {
      const mk = buf.getUint16(o), len = buf.getUint16(o + 2);
      if (mk === 0xFFE1 && buf.getUint32(o + 4) === 0x45786966) {   // "Exif"
        const T = o + 10, le = buf.getUint16(T) === 0x4949;
        const u16 = x => buf.getUint16(x, le), u32 = x => buf.getUint32(x, le);
        const findTag = (ifd, tag) => { const n = u16(T + ifd); for (let k = 0; k < n; k++) { const e = T + ifd + 2 + k * 12; if (u16(e) === tag) return e; } return null; };
        const sub = findTag(u32(T + 4), 0x8769);
        const e = sub && findTag(u32(sub + 8), 0x9003);
        if (e) {
          const at = T + u32(e + 8); let str = '';
          for (let k = 0; k < 19; k++) str += String.fromCharCode(buf.getUint8(at + k));
          const m = str.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
          if (m) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}`, exif: true };
        }
        break;
      }
      if ((mk & 0xFF00) !== 0xFF00) break;
      o += 2 + len;
    }
  } catch { }
  const d = new Date(file.lastModified || Date.now());
  return { date: ymd(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, exif: false };
}
// 可以即拍的航程：自己是團主或船員，還沒畫星星；排序：航行中 → 即將出發（越近越前）→ 沒填日期
function snapTrips() {
  const today = todayStr();
  const rank = t => !t.start_date ? 2 : today >= t.start_date && (!t.end_date || today <= t.end_date) ? 0 : today < t.start_date ? 1 : 3;
  return state.trips.filter(t => canEdit(t) && !t.star && rank(t) < 3)
    .sort((a, b) => rank(a) - rank(b) || String(a.start_date).localeCompare(String(b.start_date)));
}
// 依照片日期挑最適合的航程
function guessTrip(trips, dates) {
  return trips.find(t => t.start_date && t.end_date && dates.some(d => d >= t.start_date && d <= t.end_date)) || trips[0];
}
function guessDay(t, date) {
  if (t.start_date) { const d = daysBetween(t.start_date, date); if (d >= 1 && d <= tripDays(t)) return d; }
  return 1;
}
// 這個時間在那一天的哪個景點：時間不晚於照片的最後一個景點；比第一個景點還早一小時以內也算第一個
function guessStop(t, day, time) {
  const timed = dayItems(t.id, day).filter(i => i.time).sort((a, b) => a.time.localeCompare(b.time));
  if (!timed.length) return null;
  let hit = null;
  for (const i of timed) if (i.time <= time) hit = i;
  if (!hit) { const [h, m] = timed[0].time.split(':').map(Number), [h2, m2] = time.split(':').map(Number); if ((h * 60 + m) - (h2 * 60 + m2) <= 60) hit = timed[0]; }
  return hit?.id || null;
}

function quickSnap() {
  const trips = snapTrips();
  if (!trips.length) {
    openSheet(`<p class="eyebrow">即拍</p><h1 style="font-size:24px">還沒有可以記錄的航程</h1>
      <p class="sub" style="margin:0">即拍會把照片記到進行中或即將出發的航程。你需要是那趟航程的團主或船員。</p>
      <button class="btn" id="snapNew">＋ 建立新航程</button><button class="btn sec" data-close>關閉</button>`, (el, close) => {
      el.querySelector('[data-close]').onclick = close;
      el.querySelector('#snapNew').onclick = () => { close(); go('newTrip'); };
    });
    return;
  }
  // 要在按鈕的點擊當下打開相簿，iPhone 才允許
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*'; input.multiple = true;
  input.onchange = () => { const files = [...input.files].slice(0, MEM_MAX_PHOTOS * 3); if (files.length) snapSheet(trips, files); };
  input.click();
}
async function snapSheet(trips, files) {
  const metas = await Promise.all(files.map(photoTime));
  let trip = guessTrip(trips, metas.map(m => m.date));
  await Promise.all([state.items[trip.id] ? null : loadItems(trip.id), state.mem[trip.id] !== undefined ? null : loadMemories(trip.id)]);
  // 依「第幾天＋景點」分組，每組發成一則紀錄
  let groups = [];
  const regroup = () => {
    const map = new Map();
    files.forEach((f, k) => {
      const day = guessDay(trip, metas[k].date), item = guessStop(trip, day, metas[k].time), key = day + '|' + (item || '');
      if (!map.has(key)) map.set(key, { day, item, files: [], times: [], body: '' });
      const g = map.get(key); g.files.push(f); g.times.push(metas[k].time);
    });
    groups = [...map.values()].sort((a, b) => a.day - b.day || a.times[0].localeCompare(b.times[0]));
    // 一則最多 9 張，超過就拆開
    groups = groups.flatMap(g => { const out = []; for (let k = 0; k < g.files.length; k += MEM_MAX_PHOTOS) out.push({ ...g, files: g.files.slice(k, k + MEM_MAX_PHOTOS), times: g.times.slice(k, k + MEM_MAX_PHOTOS) }); return out; });
  };
  regroup();
  const urls = new Map(files.map(f => [f, URL.createObjectURL(f)]));
  const anyExif = metas.some(m => m.exif);
  openSheet(`<p class="eyebrow">即拍</p><h1 style="font-size:24px">${files.length} 張照片</h1>
    <div><label for="snTrip">記到哪趟航程</label><select id="snTrip" class="input">${trips.map(t => `<option value="${t.id}" ${t.id === trip.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>
    <p class="sub" style="margin:0;font-size:12px">${anyExif ? '已依照片的拍攝時間，自動分到對應的天數和景點，可以再調整' : '讀不到照片的拍攝時間，先依照片的檔案時間判斷，請確認天數和景點'}</p>
    <div id="snGroups"></div>
    <p class="err" id="snErr"></p>
    <button class="btn" id="snGo">發布</button>
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const cleanup = () => urls.forEach(u => URL.revokeObjectURL(u));
    const draw = () => {
      const days = tripDays(trip);
      const stopOpts = (d, cur) => `<option value="">不掛在景點上</option>` + dayItems(trip.id, d).map(i => `<option value="${i.id}" ${i.id === cur ? 'selected' : ''}>${esc((i.time ? i.time + ' ' : '') + i.title)}</option>`).join('');
      q('#snGroups').innerHTML = groups.map((g, k) => `<div class="card snap-group">
        <div class="mem-picks">${g.files.map(f => `<span class="mem-pick"><img src="${urls.get(f)}" alt="選取的照片"></span>`).join('')}</div>
        <div class="sub" style="font-size:12px">拍攝時間 ${g.times[0]}${g.times.length > 1 && g.times.at(-1) !== g.times[0] ? '～' + g.times.at(-1) : ''}</div>
        <div class="row">
          <div class="grow"><label for="snD${k}">第幾天</label><select id="snD${k}" class="input" data-gd="${k}">${Array.from({ length: days }, (_, i) => `<option value="${i + 1}" ${i + 1 === g.day ? 'selected' : ''}>Day ${i + 1}${dayLabel(trip, i + 1) ? '（' + dayLabel(trip, i + 1) + '）' : ''}</option>`).join('')}</select></div>
          <div class="grow"><label for="snI${k}">景點</label><select id="snI${k}" class="input" data-gi="${k}">${stopOpts(g.day, g.item)}</select></div>
        </div>
        <input class="input" data-gb="${k}" maxlength="1000" placeholder="想說點什麼（可以之後再補）" value="${esc(g.body)}">
      </div>`).join('');
      q('#snGroups').querySelectorAll('[data-gd]').forEach(s => s.onchange = () => { const g = groups[+s.dataset.gd]; g.day = +s.value; g.item = null; draw(); });
      q('#snGroups').querySelectorAll('[data-gi]').forEach(s => s.onchange = () => { groups[+s.dataset.gi].item = s.value || null; });
      q('#snGroups').querySelectorAll('[data-gb]').forEach(i => i.oninput = () => { groups[+i.dataset.gb].body = i.value; });
      q('#snGo').textContent = groups.length > 1 ? `發布 ${groups.length} 則紀錄` : '發布';
    };
    draw();
    q('#snTrip').onchange = async () => {
      trip = trips.find(t => t.id === q('#snTrip').value);
      await Promise.all([state.items[trip.id] ? null : loadItems(trip.id), state.mem[trip.id] !== undefined ? null : loadMemories(trip.id)]);
      regroup(); draw();
    };
    q('[data-close]').onclick = () => { cleanup(); close(); };
    q('#snGo').onclick = async () => {
      const btn = q('#snGo'), err = q('#snErr'); err.textContent = '';
      if (state.mem[trip.id] === null) { err.textContent = '旅行紀錄還沒啟用：請先在 Supabase 執行 004_memories.sql'; return; }
      btn.disabled = true;
      let done = 0;
      try {
        for (const g of groups) {
          const id = crypto.randomUUID();
          const photos = await uploadPhotos(trip, id, g.files, (k, n) => { btn.textContent = `上傳第 ${done + 1}/${groups.length} 則的照片 ${k}/${n}…`; });
          const { error } = await sb.from('memories').insert({ id, trip_id: trip.id, day: g.day, item_id: g.item, body: g.body.trim() || null, photos });
          if (error) { removePhotos(photos); throw error; }
          done++;
        }
        await loadMemories(trip.id); cleanup(); close();
        toast(`已發布 ${done} 則紀錄`);
        const g0 = groups[0];
        go('trip', { id: trip.id, tab: 'memo', day: g0.day, focus: g0.item || 'other' });
      } catch (e) {
        btn.disabled = false; btn.textContent = '重試發布剩下的';
        groups = groups.slice(done);   // 已發布的不重複發
        if (done) { await loadMemories(trip.id); draw(); }
        err.textContent = (done ? `已發布 ${done} 則，其餘失敗：` : '') + errText(e);
      }
    };
  });
}

// ===== 行前清單：大家共用的待辦／打包清單，所有成員都能打勾 =====
const CHECK_PRESETS = ['護照', '機票／登機證', '換匯', '網卡／漫遊', '旅遊保險', '充電器', '行動電源', '轉接頭', '常備藥', '盥洗用品', '換洗衣物', '雨具', '訂住宿', '訂交通票券'];
async function loadChecklist(id) {
  const { data, error } = await sb.from('checklist_items').select('*').eq('trip_id', id).order('position');
  if (error) {
    if (isNetErr(error)) { state.check[id] = snapLoad('check.' + id) || []; goneOffline(); return; }
    if (/checklist_items|schema cache|does not exist/i.test(error.message)) { state.check[id] = null; return; }
    throw error;
  }
  state.check[id] = data; snapSave('check.' + id, data);
}
const checkList = id => state.check[id] || [];
function checkTabHtml(t) {
  const L = state.check[t.id];
  if (L === null) return '<div class="empty">行前清單還沒啟用<br>請先在 Supabase 執行 011_checklist_approval.sql</div>';
  if (!L) return '<div class="empty">載入中…</div>';
  const todo = L.filter(i => !i.done), done = L.filter(i => i.done);
  const have = new Set(L.map(i => i.title));
  const presets = CHECK_PRESETS.filter(p => !have.has(p));
  const row = i => `<div class="chk${i.done ? ' done' : ''}" data-chk="${i.id}">
      <button class="chk-box" data-toggle="${i.id}" role="checkbox" aria-checked="${i.done}" aria-label="${esc(i.title)}">${i.done ? '✓' : ''}</button>
      <span class="chk-title">${esc(i.title)}</span>
      ${i.assignee ? `<span class="chk-who">${avatarOf(t, i.assignee)}</span>` : ''}
    </div>`;
  return `
  ${L.length ? `<div class="chk-progress"><div><b>${done.length}</b> / ${L.length} 完成</div><span><i style="width:${Math.round(done.length / L.length * 100)}%"></i></span></div>` : ''}
  <div class="row"><input id="chkNew" class="input grow" maxlength="80" placeholder="新增一項，例如：買 SIM 卡" enterkeyhint="done"><button class="btn" id="chkAdd" style="width:auto;padding:0 18px;white-space:nowrap;flex-shrink:0">加入</button></div>
  ${presets.length ? `<details class="chk-presets" ${L.length ? '' : 'open'}><summary>常用項目（點一下加入）</summary><div class="cat-chips">${presets.map(p => `<button class="food-chip" data-preset="${esc(p)}">＋ ${esc(p)}</button>`).join('')}</div></details>` : ''}
  ${todo.length ? `<div class="chk-list">${todo.map(row).join('')}</div>` : L.length ? '<div class="card" style="text-align:center"><b>🎉 全部準備好了</b></div>' : '<div class="empty">還沒有任何項目<br>出發前要準備的東西，大家一起列在這裡</div>'}
  ${done.length ? `<p class="eyebrow" style="margin-top:6px">已完成・${done.length}</p><div class="chk-list">${done.map(row).join('')}</div>` : ''}
  <p class="sub" style="font-size:12px;text-align:center;margin:0">點項目可以改名稱、指定誰負責</p>`;
}
function mountCheckTab(t) {
  const id = t.id;
  const add = async titles => {
    titles = titles.map(s => s.trim()).filter(Boolean);
    if (!titles.length) return;
    const last = checkList(id).reduce((m, i) => Math.max(m, i.position), 0);
    const rows = titles.map((title, k) => ({ trip_id: id, title, position: last + POS_STEP * (k + 1) }));
    const { error } = await sb.from('checklist_items').insert(rows);
    if (error) { toast(errText(error)); return; }
    await loadChecklist(id); rerenderTrip();
    setTimeout(() => $('#chkNew')?.focus(), 30);
  };
  $('#chkAdd') && ($('#chkAdd').onclick = () => { const v = $('#chkNew').value; $('#chkNew').value = ''; add([v]); });
  $('#chkNew') && ($('#chkNew').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('#chkAdd').click(); });
  $app.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => add([b.dataset.preset]));
  $app.querySelectorAll('[data-toggle]').forEach(b => b.onclick = async e => {
    e.stopPropagation();
    const it = checkList(id).find(i => i.id === b.dataset.toggle);
    it.done = !it.done; rerenderTrip();   // 先更新畫面
    const { error } = await sb.from('checklist_items').update({ done: it.done, updated_at: new Date().toISOString() }).eq('id', it.id);
    if (error) { toast(errText(error)); await loadChecklist(id); rerenderTrip(); }
  });
  $app.querySelectorAll('[data-chk]').forEach(el => el.onclick = () => checkSheet(t, checkList(id).find(i => i.id === el.dataset.chk)));
}
function checkSheet(t, it) {
  openSheet(`<p class="eyebrow">CHECKLIST</p><h1 style="font-size:24px">編輯項目</h1>
    <div><label for="ckTitle">項目</label><input id="ckTitle" class="input" maxlength="80" value="${esc(it.title)}"></div>
    <div><label for="ckWho">誰負責（選填）</label><select id="ckWho" class="input"><option value="">不指定</option>${t.trip_members.map(m => `<option value="${m.user_id}" ${m.user_id === it.assignee ? 'selected' : ''}>${esc(nameOf(t, m.user_id))}</option>`).join('')}</select></div>
    <p class="err" id="ckErr"></p>
    <button class="btn" id="ckSave">儲存</button>
    <button class="btn sec danger" id="ckDel">刪除這項</button>
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    q('[data-close]').onclick = close;
    q('#ckSave').onclick = async () => {
      const title = q('#ckTitle').value.trim();
      if (!title) { q('#ckErr').textContent = '請輸入項目名稱'; return; }
      const { error } = await sb.from('checklist_items').update({ title, assignee: q('#ckWho').value || null, updated_at: new Date().toISOString() }).eq('id', it.id);
      if (error) { q('#ckErr').textContent = errText(error); return; }
      await loadChecklist(t.id); close(); rerenderTrip();
    };
    twoStep(q('#ckDel'), '再按一次確認刪除', async () => {
      const { error } = await sb.from('checklist_items').delete().eq('id', it.id);
      if (error) throw error;
      await loadChecklist(t.id); close(); rerenderTrip();
    });
  });
}

const ROLE = { owner: '團主', crew: '船員', passenger: '乘客' };
screens.trip = ({ id, tab = 'plan', day = 1, focus = null }) => {
  if (!['plan', 'memo', 'money', 'check'].includes(tab)) tab = 'plan';
  const t = tripById(id);
  if (!t) return `<section class="screen">${backBtn('home')}<div class="empty">找不到這趟航程，可能已被刪除或你已退出</div></section>`;
  const role = myRole(t), edit = canEdit(t), days = tripDays(t);
  day = Math.min(Math.max(1, +day || 1), days);
  const items = dayItems(id, day), bad = timeConflicts(items);
  const tabBtn = (k, label) => `<button class="tab" data-tab="${k}" aria-pressed="${tab === k}">${label}</button>`;
  const grip = '<span class="grip" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>';
  const pin = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0112 2.5a7 7 0 017 7C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
  const plan = `
  <div class="days" role="tablist" aria-label="天數">${Array.from({ length: days }, (_, k) => `<button class="day" data-day="${k + 1}" aria-pressed="${k + 1 === day}"><b>D${k + 1}</b>${dayLabel(t, k + 1) ? `<small>${dayLabel(t, k + 1)}</small>` : ''}</button>`).join('')}</div>
  <div class="items" id="items">
    ${items.length ? items.map(it => `<div class="item" data-item="${it.id}" role="button" tabindex="0">
      <span class="time${bad.has(it.id) ? ' t-bad' : ''}">${esc(it.time || '--:--')}${bad.has(it.id) ? '<i class="warn-dot" aria-label="時間比前面的景點早">!</i>' : ''}</span>
      <span class="grow"><span class="ttl">${esc(it.title)}</span>${it.note ? `<span class="nt">${esc(it.note)}</span>` : ''}</span>
      ${memCount(t.id, it.id) ? `<button class="mem-badge" data-golog="${it.id}" aria-label="看這裡的 ${memCount(t.id, it.id)} 則紀錄">📷 ${memCount(t.id, it.id)}</button>` : ''}
      <a class="maplink" href="${mapsUrl(it)}" target="_blank" rel="noopener" aria-label="在 Google Maps 開啟 ${esc(it.title)}">${pin}</a>
      ${edit ? grip : ''}
    </div>`).join('') : `<div class="empty" style="padding:24px 10px">Day ${day} 還沒有安排${edit ? '<br>按下面的「＋ 新增景點」開始規劃' : ''}</div>`}
  </div>
  ${bad.size ? '<p class="sub" style="font-size:12px;margin:0;color:var(--coral)">標「!」的景點時間比前面的景點早，可以調整時間或順序</p>' : ''}
  ${edit ? `<button class="btn sec" id="addItem" style="border-style:dashed">＋ 新增景點</button>${items.length > 1 || days > 1 ? '<p class="sub" style="text-align:center;font-size:12px;margin:0">長按卡片可以拖拉排序，拖到上方的天數可以換到別天</p>' : ''}` : '<p class="sub" style="text-align:center;font-size:12px;margin:0">你是乘客，可以看行程但不能修改</p>'}
  ${!t.star ? `<a class="btn" href="${paintUrl(t)}" style="margin-top:8px">完成旅行，畫一顆星星</a>` : ''}`;
  return `
<section class="screen">
  <div class="trip-head">${backBtn(t.star ? 'bank' : 'home')}<h1 class="trip-title">${esc(t.name)}</h1><button class="icon-btn" id="shareTrip" aria-label="分享給訪客">${shareIcon}</button></div>
  <button class="crew-row" id="tripCrew" aria-label="${edit ? '航程設定與船員' : '航程資訊與船員'}，共 ${t.trip_members.length} 位">
    <span class="crew-chips">${[...t.trip_members].sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : 0)).map(m => `<span class="crew-chip">${avatarHtml(m.profiles)}<span>${esc(m.profiles?.nickname)}</span></span>`).join('')}</span>
    <span class="crew-more" hidden>…</span>
    <svg class="crew-go" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
  </button>
  <div class="tabs" role="tablist">${tabBtn('plan', '行程')}${tabBtn('memo', `紀錄${memList(id).length ? '・' + memList(id).length : ''}`)}${tabBtn('money', '帳本')}${tabBtn('check', checkList(id).length ? `清單 ${checkList(id).filter(i => i.done).length}/${checkList(id).length}` : '清單')}</div>
  ${tab === 'memo' ? memoTabHtml(t, focus, day) : tab === 'money' ? moneyTabHtml(t) : tab === 'check' ? checkTabHtml(t) : plan}
</section>`;
};
screens.trip.load = async ({ id }) => {
  if (!tripById(id)) await loadTrips();
  // 第一次進入這趟航程才重新讀取；之後切換分頁、天數靠即時同步保持最新
  if (tripById(id) && (state.chan?.id !== id || !state.items[id] || state.mem[id] === undefined || state.money[id] === undefined || state.check[id] === undefined)) await Promise.all([loadItems(id), loadMemories(id), loadMoney(id), loadChecklist(id)]);
};
screens.trip.mount = ({ id, tab = 'plan', day = 1, focus = null }) => {
  if (!['plan', 'memo', 'money', 'check'].includes(tab)) tab = 'plan';
  const t = tripById(id);
  if (!t) return;
  day = Math.min(Math.max(1, +day || 1), tripDays(t));
  state.tripView = { id, tab, day, focus };
  watchTrip(id);
  $('#tripCrew').onclick = () => go('editTrip', { id });
  fitCrewRow(); document.fonts?.ready.then(fitCrewRow);
  $('#shareTrip').onclick = () => shareSheet(t);
  $app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => go('trip', { id, tab: b.dataset.tab, day }, { quiet: true }));
  if (tab === 'plan') {
    $app.querySelectorAll('[data-day]').forEach(b => b.onclick = () => go('trip', { id, tab, day: +b.dataset.day }, { quiet: true }));
    $('#addItem') && ($('#addItem').onclick = () => itemSheet(t, null, day));
    $app.querySelectorAll('.item').forEach(el => {
      const it = (state.items[id] || []).find(x => x.id === el.dataset.item);
      el.addEventListener('click', e => { if (e.target.closest('.maplink') || drag.justDropped) return; if (e.target.closest('[data-golog]')) { go('trip', { id, tab: 'memo', day, focus: it.id }, { quiet: true }); return; } itemSheet(t, it, day); });
      el.addEventListener('keydown', e => { if (e.key === 'Enter') itemSheet(t, it, day); });
      if (canEdit(t)) el.addEventListener('pointerdown', e => dragStart(e, el, t, day));
    });
    $app.querySelector('.day[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    return;
  }
  if (tab === 'memo') { mountMemoTab(t, focus, day); return; }
  if (tab === 'money') { mountMoneyTab(t); return; }
  if (tab === 'check') { mountCheckTab(t); return; }
};

// ===== 長按拖拉排序（也可以拖到上方的天數，換到別天） =====
const drag = { active: false, justDropped: false };
document.addEventListener('touchmove', e => { if (drag.active) e.preventDefault(); }, { passive: false });
function dragStart(e, el, t, day) {
  if (e.target.closest('.maplink,.mem-badge') || drag.active) return;
  const x0 = e.clientX, y0 = e.clientY, pid = e.pointerId;
  let timer = setTimeout(begin, 300);
  const cancelEarly = ev => { if (ev.pointerId === pid && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) stopWait(); };
  const stopWait = () => { clearTimeout(timer); el.removeEventListener('pointermove', cancelEarly); el.removeEventListener('pointerup', stopWait); el.removeEventListener('pointercancel', stopWait); };
  el.addEventListener('pointermove', cancelEarly); el.addEventListener('pointerup', stopWait); el.addEventListener('pointercancel', stopWait);
  function begin() {
    stopWait();
    const list = [...$app.querySelectorAll('.item')], from = list.indexOf(el);
    const rects = list.map(x => x.getBoundingClientRect()), h = rects[from].height + 10;
    Object.assign(drag, { active: true, el, list, from, to: from, rects, h, x: x0, y: y0, startY: y0, scroll0: $scroll.scrollTop, overDay: null, t, day });
    try { el.setPointerCapture(pid); } catch { }
    el.classList.add('dragging');
    navigator.vibrate?.(15);
    el.addEventListener('pointermove', onMove); el.addEventListener('pointerup', onUp); el.addEventListener('pointercancel', onUp);
    requestAnimationFrame(autoScroll);
  }
  function onMove(ev) { if (ev.pointerId === pid) { drag.x = ev.clientX; drag.y = ev.clientY; layout(); } }
  function onUp(ev) {
    if (ev.pointerId !== pid) return;
    el.removeEventListener('pointermove', onMove); el.removeEventListener('pointerup', onUp); el.removeEventListener('pointercancel', onUp);
    drop();
  }
}
function layout() {
  const { el, list, from, rects, h } = drag;
  const dy = drag.y - drag.startY + ($scroll.scrollTop - drag.scroll0);
  el.style.transform = `translateY(${dy}px) scale(1.03)`;
  // 手指移到上方的天數：換到那一天
  const hit = document.elementFromPoint(drag.x, drag.y)?.closest?.('.day');
  drag.overDay = hit && +hit.dataset.day !== drag.day ? +hit.dataset.day : null;
  $app.querySelectorAll('.day').forEach(d => d.classList.toggle('drop-target', +d.dataset.day === drag.overDay));
  // 同一天裡：依手指位置算出新的順序，其他卡片讓出位置
  const cy = rects[from].top + rects[from].height / 2 + dy;
  let to = 0;
  rects.forEach((r, i) => { if (i !== from && cy > r.top + r.height / 2) to++; });
  if (drag.overDay) to = from;
  drag.to = to;
  list.forEach((x, i) => {
    if (i === from) return;
    let shift = 0;
    if (from < to && i > from && i <= to) shift = -h;
    if (from > to && i >= to && i < from) shift = h;
    x.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}
function autoScroll() {
  if (!drag.active) return;
  const vh = window.innerHeight;
  if (drag.y > vh - 170) $scroll.scrollTop += 8;
  else if (drag.y < 90) $scroll.scrollTop -= 8;
  layout();
  requestAnimationFrame(autoScroll);
}
async function drop() {
  const { el, from, to, t, day, overDay } = drag;
  drag.active = false; drag.justDropped = true; setTimeout(() => { drag.justDropped = false; }, 350);
  el.classList.remove('dragging');
  $app.querySelectorAll('.item').forEach(x => { x.style.transform = ''; });
  $app.querySelectorAll('.day').forEach(d => d.classList.remove('drop-target'));
  const order = dayItems(t.id, day), moved = order[from];
  let patch = null;
  if (moved && overDay) {
    const last = dayItems(t.id, overDay).pop();
    patch = { day: overDay, position: (last ? last.position : 0) + POS_STEP };
  } else if (moved && to !== from) {
    const rest = order.filter((_, i) => i !== from), prev = rest[to - 1], next = rest[to];
    const pos = prev && next ? (prev.position + next.position) / 2 : prev ? prev.position + POS_STEP : next ? next.position - POS_STEP : POS_STEP;
    patch = { position: pos };
  }
  if (patch) {
    Object.assign(moved, patch);   // 先更新畫面，再寫入資料庫
    go('trip', { id: t.id, tab: 'plan', day }, { quiet: true });
    const dd = overDay || day;
    if (timeConflicts(dayItems(t.id, dd)).has(moved.id)) toast(`${overDay ? `已移到 Day ${overDay}，` : ''}這個景點的時間跟前後順序不一致，已標上「!」`);
    else if (overDay) toast(`已移到 Day ${overDay}`);
    const { error } = await sb.from('trip_items').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', moved.id);
    if (error) { toast(errText(error)); await loadItems(t.id); go('trip', { id: t.id, tab: 'plan', day }, { quiet: true }); }
  }
  flushTripRefresh();
}

// ===== 即時同步：朋友改了行程、航程或成員，畫面馬上更新 =====
let refreshTimer = null, refreshPending = null;
function watchTrip(id) {
  if (state.chan?.id === id) return;
  unwatchTrip();
  const onItems = () => scheduleTripRefresh(id, false), onTrip = () => scheduleTripRefresh(id, true);
  const ch = sb.channel('trip-' + id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_items', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'trip_items' }, onItems)   // 刪除事件不支援篩選，收到就重新讀一次
    .on('postgres_changes', { event: '*', schema: 'public', table: 'memories', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'memory_likes', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'memory_comments', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'memories' }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'memory_likes' }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'memory_comments' }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settlements', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'expenses' }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'settlements' }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'checklist_items', filter: `trip_id=eq.${id}` }, onItems)
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'checklist_items' }, onItems)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'trips', filter: `id=eq.${id}` }, onTrip)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_members', filter: `trip_id=eq.${id}` }, onTrip)
    .subscribe();
  state.chan = { id, ch };
}
function unwatchTrip() { if (state.chan) { sb.removeChannel(state.chan.ch); state.chan = null; } }
function scheduleTripRefresh(id, trips) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    // 正在拖拉或正在填寫時先不刷新，結束後再補上
    if (drag.active || document.querySelector('.sheet')) { refreshPending = { id, trips: trips || refreshPending?.trips }; return; }
    try { if (trips) await loadTrips(); await Promise.all([loadItems(id), loadMemories(id), loadMoney(id), loadChecklist(id)]); } catch (e) { console.warn(e); return; }
    const v = state.tripView;
    if (state.screen === 'trip' && v?.id === id) go('trip', v, { quiet: true });
  }, 300);
}
function flushTripRefresh() { if (refreshPending) { const p = refreshPending; refreshPending = null; scheduleTripRefresh(p.id, p.trips); } }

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
      if (error && /PENDING/.test(error.message)) { await loadTrips(); toast('已送出加入申請，等團主同意'); return go('home'); }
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

screens.bank = ({ year = 'all', sel = null } = {}) => {
  const all = starredTrips();
  const years = [...new Set(all.map(tripYear))].sort().reverse();
  const list = year === 'all' ? all : all.filter(t => tripYear(t) === year);
  const cur = list.find(t => t.id === sel) || list[0];
  // 統計：城市（目的地代碼）、旅伴（不重複的其他成員）、天數（有填日期的旅程）
  const cities = new Set(all.map(t => t.to_code)).size;
  const mates = new Set(all.flatMap(t => t.trip_members.map(m => m.user_id)).filter(id => id !== state.user.id)).size;
  const days = all.reduce((n, t) => n + (t.start_date && t.end_date ? Math.round((new Date(t.end_date) - new Date(t.start_date)) / 86400000) + 1 : 0), 0);
  const chip = (y, label) => `<button class="chip" data-year="${y}" style="cursor:pointer;min-height:34px;padding:6px 14px;font-size:13px;${y === year ? 'background:var(--gold);color:var(--ink);border-color:var(--gold);font-weight:700' : 'background:transparent'}">${label}</button>`;
  if (!all.length) return `
<section class="screen">
  <p class="eyebrow" style="color:var(--purple)">STAR VIALS</p><h1>許願小瓶</h1>
  <div class="empty">還沒有完成的旅程<br>旅行結束後，在航程頁按「完成旅行」<br>幫這趟旅程畫一顆星星，收進小瓶裡</div>
</section>`;
  return `
<section class="screen">
  <div class="row" style="align-items:flex-end;justify-content:space-between">
    <div><p class="eyebrow" style="color:var(--purple)">STAR VIALS</p><h1>許願小瓶</h1></div>
    <div><b class="mono" style="font-size:30px;color:var(--gold)">${all.length}</b><span class="sub"> 瓶回憶</span></div>
  </div>
  <div class="row" style="flex-wrap:wrap;gap:8px">${chip('all', '全部')}${years.map(y => chip(y, y)).join('')}</div>
  <div style="margin:0 -22px">${vialsHtml(list, { sel: cur?.id })}</div>
  ${cur ? `<div class="card row" style="border-color:${esc(tripColor(cur))};gap:14px">
    <img src="${esc(cur.star.thumb)}" alt="" width="52" height="52" style="width:52px;height:52px;flex-shrink:0">
    <div class="grow"><div class="mono" style="font-size:13px;color:${esc(tripColor(cur))};letter-spacing:1px">${esc(cur.from_code)} → ${esc(cur.to_code)}</div>
      <div style="font-size:18px;font-weight:700">${esc(cur.name)}</div>
      <div class="sub" style="font-size:12px">${fmtRange(cur.start_date, cur.end_date)}・${cur.trip_members.length} 位船員</div></div>
    <button class="chip" data-trip="${cur.id}" style="cursor:pointer;min-height:36px;background:${esc(tripColor(cur))};color:var(--ink);border:none;font-weight:700">打開瓶子</button>
  </div>` : ''}
  <div class="grid3">
    <div class="card" style="text-align:center;padding:12px 8px"><b class="mono" style="font-size:24px;color:var(--gold)">${cities}</b><div class="sub" style="font-size:12px">個城市</div></div>
    <div class="card" style="text-align:center;padding:12px 8px"><b class="mono" style="font-size:24px;color:var(--mint)">${mates}</b><div class="sub" style="font-size:12px">位旅伴</div></div>
    <div class="card" style="text-align:center;padding:12px 8px"><b class="mono" style="font-size:24px;color:#F5A3C7">${days}</b><div class="sub" style="font-size:12px">天旅程</div></div>
  </div>
  ${tiltNeedsPermission && !store.get('st.tilt') && !reduceMotion ? '<button class="btn sec small" id="tiltBtn">開啟傾斜效果：傾斜手機，小瓶會跟著擺</button>' : ''}
  <p class="sub" style="text-align:center;font-size:12px">點小瓶看回憶・左右滑動瀏覽</p>
</section>`;
};

screens.bank.mount = ({ year = 'all' } = {}) => {
  const box = $('.vials-scroll');
  if (box && state.bankScroll != null) box.scrollLeft = state.bankScroll;
  if (box) box.addEventListener('scroll', () => { state.bankScroll = box.scrollLeft; }, { passive: true });
  $app.querySelectorAll('[data-year]').forEach(b => b.onclick = () => { state.bankScroll = 0; go('bank', { year: b.dataset.year }); });
  $app.querySelectorAll('.vial').forEach(v => v.addEventListener('click', () => go('bank', { year, sel: v.dataset.id }, { quiet: true })));
  const b = $('#tiltBtn');
  if (b) b.onclick = async () => { if (await enableTilt()) { b.remove(); toast('傾斜手機看看吧！'); } else toast('沒有取得權限，可以到設定裡允許「動作與方向」'); };
};

screens.profile = () => {
  const code = myStarId();
  return `
<section class="screen">
  <div>${backBtn('home')}</div>
  <p class="eyebrow">PROFILE</p>
  <div class="row"><button class="avatar-edit" id="pickAvatar" aria-label="更換頭像">${avatarHtml(state.profile, 'lg')}<span class="avatar-edit-badge" aria-hidden="true">✎</span></button><div class="grow"><h1 style="font-size:24px">${esc(state.profile.nickname)}</h1><span class="sub">${state.trips.length} 趟航程</span></div></div>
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
  <div class="row" style="justify-content:space-between;margin-top:4px">
    <a href="#" data-privacy class="sub" style="font-size:13px">隱私權政策</a>
    <button class="link-danger" id="delAcct">刪除帳號</button>
  </div>
</section>`;
};
screens.profile.mount = () => {
  const code = myStarId();
  if (code) {
    $('#showId').onclick = e => { const s = $('#sid'); const shown = s.textContent !== '••••-••••'; s.textContent = shown ? '••••-••••' : fmtId(code); e.currentTarget.textContent = shown ? '顯示' : '隱藏'; };
    $('#cp').onclick = () => copyText(fmtId(code), '星際編號已複製');
    $('#img').onclick = () => saveIdImage(code);
  }
  $('#pickAvatar').onclick = () => avatarSheet();
  $('#saveNick').onclick = e => busy(e.currentTarget, async () => {
    const nick = $('#nick').value.trim();
    if (!nick) throw new UErr('暱稱不能是空的');
    const { data, error } = await sb.from('profiles').update({ nickname: nick }).eq('id', state.user.id).select().single();
    if (error) throw error;
    state.profile = data; await loadTrips(); toast('暱稱已更新'); go('profile');
  });
  $('#delAcct').onclick = () => deleteAccountSheet();
  twoStep($('#logout'), '再按一次確認登出', async () => {
    await sb.auth.signOut();
    store.del('st.starId');
    Object.assign(state, { user: null, profile: null, trips: [] });
    go('start');
  });
};

// 刪除帳號：先刪自己上傳的檔案（星星、紀錄照片），再請資料庫刪掉帳號與資料
function deleteAccountSheet() {
  const owned = state.trips.filter(t => t.owner_id === state.user.id);
  openSheet(`<p class="eyebrow" style="color:var(--coral)">DELETE ACCOUNT</p><h1 style="font-size:24px">刪除帳號</h1>
    <div class="sub" style="margin:0;font-size:14px;line-height:1.7">刪除後<b>無法復原</b>，星際編號也會失效：<br>
      ・你的暱稱、頭像、星星、紀錄和照片、留言、愛心、你付款的帳都會刪除<br>
      ・你是團主的航程${owned.length ? `（${owned.length} 趟）` : ''}：還有其他成員的，團主會交給下一位成員；只有你一個人的，整趟刪除<br>
      ・你參加的其他航程會把你移出</div>
    <div><label for="delTxt">請輸入「刪除」確認</label><input id="delTxt" class="input" autocomplete="off"></div>
    <p class="err" id="delErr"></p>
    <button class="btn danger-solid" id="delGo" disabled>永久刪除我的帳號</button>
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    q('[data-close]').onclick = close;
    q('#delTxt').oninput = () => { q('#delGo').disabled = q('#delTxt').value.trim() !== '刪除'; };
    q('#delGo').onclick = async () => {
      const btn = q('#delGo'), uid = state.user.id; btn.disabled = true; btn.textContent = '刪除中…'; q('#delErr').textContent = '';
      try {
        // 1. 紀錄照片
        const { data: mine, error: e1 } = await sb.from('memories').select('photos').eq('created_by', uid);
        if (!e1 && mine?.length) await removePhotos(mine.flatMap(m => m.photos || []));
        // 2. 星星圖檔：stars/<我的 id>/<航程 id>/front.png、back.png
        const bucket = sb.storage.from('stars');
        const { data: dirs } = await bucket.list(uid, { limit: 1000 });
        const paths = [];
        for (const d of dirs || []) { const { data: fs } = await bucket.list(`${uid}/${d.name}`, { limit: 100 }); (fs || []).forEach(f => paths.push(`${uid}/${d.name}/${f.name}`)); }
        for (let k = 0; k < paths.length; k += 100) await bucket.remove(paths.slice(k, k + 100));
        // 3. 資料庫
        const { error } = await sb.rpc('delete_my_account');
        if (error) throw error;
        await sb.auth.signOut();
        ['st.starId', 'st.food', 'st.foodCat', 'st.tilt'].forEach(k => store.del(k));
        Object.assign(state, { user: null, profile: null, trips: [] });
        close(); toast('帳號已刪除'); go('start');
      } catch (e) {
        btn.disabled = false; btn.textContent = '永久刪除我的帳號';
        q('#delErr').textContent = /delete_my_account|schema cache|function/i.test(e.message || '') ? '刪除帳號功能還沒啟用：請先在 Supabase 執行 010_delete_account.sql' : errText(e);
      }
    };
  });
}

// 隱私權政策（不用登入也能看）
screens.privacy = () => `
<section class="screen privacy">
  <div>${backBtn(state.user ? 'profile' : 'start')}</div>
  <p class="eyebrow">PRIVACY</p>
  <h1>隱私權政策</h1>
  <p class="sub" style="margin:-6px 0 0;font-size:12px">最後更新：2026 年 12 月 23 日</p>
  <h2>我們收集哪些資料</h2>
  <ul><li><b>帳號</b>：你取的暱稱、選的頭像。登入用的星際編號只存在你的裝置上，伺服器只保存由它換算出的代碼，不會保存編號本身</li>
    <li><b>你建立或加入的航程</b>：航程名稱、日期、行程景點、備註</li>
    <li><b>旅行紀錄</b>：你上傳的照片和文字、留言、愛心。照片上傳前會在手機上壓縮，並移除照片裡的 GPS 定位等資訊</li>
    <li><b>帳本</b>：你記下的花費、分攤方式和還款紀錄</li>
    <li><b>你畫的星星</b>圖檔</li></ul>
  <p>我們<b>不會</b>收集你的電話、Email、通訊錄或所在位置，也不使用廣告追蹤。</p>
  <h2>誰看得到</h2>
  <ul><li>航程的內容只有<b>同一趟航程的成員</b>看得到</li>
    <li>個人花費只有你自己看得到；你畫的星星只有你自己看得到</li>
    <li>如果團主或船員開啟了<b>訪客連結</b>，拿到連結的人可以不登入就看到該航程的行程（不包含紀錄、照片、帳本和成員資料）</li></ul>
  <h2>資料存放與第三方服務</h2>
  <ul><li>資料存放在 <b>Supabase</b>（資料庫與檔案儲存服務），網頁由 <b>GitHub Pages</b> 提供</li>
    <li>帳本的參考匯率來自 <b>ExchangeRate-API</b>，只會送出要查詢的貨幣代碼</li>
    <li>點選地圖連結時會開啟 <b>Google Maps</b>，適用 Google 的隱私權政策</li>
    <li>部分程式元件從 <b>jsDelivr</b> 載入</li></ul>
  <p>我們不會販售或出租你的資料。</p>
  <h2>保存與刪除</h2>
  <ul><li>資料會保存到你刪除為止。你可以隨時刪除自己的紀錄、帳目，或退出航程</li>
    <li>在「個人檔案」→「刪除帳號」可以刪除帳號與你的所有資料。你是團主的航程如果還有其他成員，會交給下一位成員繼續使用</li>
    <li>星際編號遺失時無法找回帳號，請自行妥善保存</li></ul>
  <h2>聯絡我們</h2>
  <p>對隱私權有任何問題，可以到 <a href="https://github.com/lostar404/star-trip/issues" target="_blank" rel="noopener" style="color:var(--gold)">GitHub</a> 留言給作者。</p>
</section>`;

// 選頭像
function avatarSheet() {
  let cur = state.profile.avatar || 0;
  openSheet(`<p class="eyebrow">AVATAR</p><h1 style="font-size:24px">選擇頭像</h1>
    <div class="avatar-grid" role="radiogroup" aria-label="頭像">
      <button class="avatar-opt" data-a="0" aria-label="用暱稱第一個字">${avatarHtml({ ...state.profile, avatar: null }, 'xl')}</button>
      ${AVATARS.map((_, k) => `<button class="avatar-opt" data-a="${k + 1}" aria-label="太空動物 ${k + 1}"><img src="${avatarSrc(k + 1)}" alt="" width="128" height="128"></button>`).join('')}
    </div>
    <p class="err" id="aErr"></p>
    <button class="btn" id="aSave">使用這個頭像</button>
    <button class="btn sec" data-close>取消</button>`, (el, close) => {
    const q = s => el.querySelector(s);
    const mark = () => el.querySelectorAll('[data-a]').forEach(b => b.setAttribute('aria-checked', +b.dataset.a === cur));
    el.querySelectorAll('[data-a]').forEach(b => { b.setAttribute('role', 'radio'); b.onclick = () => { cur = +b.dataset.a; mark(); }; });
    mark();
    q('[data-close]').onclick = close;
    q('#aSave').onclick = async () => {
      q('#aSave').disabled = true; q('#aErr').textContent = '';
      const { data, error } = await sb.from('profiles').update({ avatar: cur || null }).eq('id', state.user.id).select().single();
      if (error) { q('#aSave').disabled = false; q('#aErr').textContent = /avatar/.test(error.message) ? '頭像功能還沒啟用：請先在 Supabase 執行 007_avatars.sql' : errText(error); return; }
      state.profile = data; close();
      await loadTrips(); toast('頭像已更新'); go('profile', {}, { quiet: true });
    };
  });
}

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

// ===== 許願小瓶的擺動：每個瓶子是一個擺錘 =====
// 靜止時有微風般的輕晃；左右捲動時依捲動的加速度甩動；相鄰兩瓶太靠近時互相擋開，不會穿透
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const tiltNeedsPermission = typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';
const VIAL_G = 1800, VIAL_DAMP = 1.1, VIAL_MAX = 0.62;   // 重力、阻尼、最大擺角（約 35 度）
const vialState = new Map();          // 每個小瓶的角度與角速度（依航程 id），切換頁面也保留
const grav = { x: 0 };                // 手機左右傾斜造成的重力偏移
let tiltOn = false, swayOn = false, lastT = 0;
function onOrient(e) {
  if (e.gamma == null) return;
  grav.x = Math.sin((e.gamma || 0) * Math.PI / 180);
}
// 單純的物理計算（也拿來做測試）：els 依 x 排序，每個 { x, a, w, ph }
function swayStep(els, dt, t, L, D, scrollAcc) {
  const eq = -Math.asin(Math.max(-1, Math.min(1, grav.x))) * 0.7;   // 傾斜手機時往低的一側垂
  for (const v of els) {
    const breeze = 0.7 * Math.sin(t * (0.9 + v.ph * 0.4) + v.ph * 6);
    const alpha = -(VIAL_G / L) * Math.sin(v.a - eq) - VIAL_DAMP * v.w + breeze - (scrollAcc / L) * 0.28;
    v.w += alpha * dt; v.a += v.w * dt;
    if (Math.abs(v.a) > VIAL_MAX) { v.a = Math.sign(v.a) * VIAL_MAX; v.w *= -0.3; }
  }
  // 相鄰兩瓶：瓶身中心水平距離小於 D 就推開，並交換一部分速度（像輕輕撞到）
  for (let it = 0; it < 3; it++) for (let i = 0; i + 1 < els.length; i++) {
    const p = els[i], q = els[i + 1];
    const px = p.x - L * Math.sin(p.a), qx = q.x - L * Math.sin(q.a), gap = qx - px;
    if (gap >= D) continue;
    const fix = (D - gap) / 2 / L;
    p.a += fix; q.a -= fix;
    const up = -L * Math.cos(p.a) * p.w, uq = -L * Math.cos(q.a) * q.w;   // 瓶身的水平速度
    if (up > uq) { const avg = (p.w + q.w) / 2, rel = (p.w - q.w) / 2; p.w = avg - rel * 0.35; q.w = avg + rel * 0.35; }
  }
}
function swayLoop(t) {
  const dt = Math.min(1 / 30, lastT ? (t - lastT) / 1000 : 0); lastT = t;
  document.querySelectorAll('.vials').forEach(box => {
    const sc = box.querySelector('.vials-scroll');
    const sl = sc ? sc.scrollLeft : 0;
    if (dt > 0) {
      const v = box._sl == null ? 0 : (sl - box._sl) / dt;
      box._acc = box._v == null ? 0 : (v - box._v) / dt;
      box._v = v;
    }
    box._sl = sl;
    const L = +box.dataset.l, D = +box.dataset.d;
    const els = [...box.querySelectorAll('.vial')].map(el => {
      let st = vialState.get(el.dataset.id);
      if (!st) { st = { a: 0, w: 0, ph: Math.random() }; vialState.set(el.dataset.id, st); }
      st.x = +el.dataset.x; st.el = el; return st;
    });
    if (dt > 0) { swayStep(els, dt / 2, t / 1000, L, D, box._acc || 0); swayStep(els, dt / 2, t / 1000, L, D, box._acc || 0); }
    for (const st of els) st.el.setAttribute('transform', `translate(${st.x} ${st.el.dataset.y}) rotate(${(st.a * 57.3).toFixed(2)})`);
  });
  requestAnimationFrame(swayLoop);
}
function startSway() { if (swayOn || reduceMotion) return; swayOn = true; requestAnimationFrame(swayLoop); }
function startTilt() {
  if (tiltOn || reduceMotion) return;
  tiltOn = true; addEventListener('deviceorientation', onOrient); startSway();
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
  document.querySelectorAll('.sheet').forEach(x => x.remove());
  if (state.chan && !(name === 'trip' && params.id === state.chan.id)) unwatchTrip();
  state.screen = name;
  $app.classList.toggle('no-nav', NO_NAV.has(name));
  $nav.hidden = NO_NAV.has(name);
  $nav.querySelectorAll('[data-go]').forEach(b => b.toggleAttribute('aria-current', b.dataset.go === name && name !== 'home'));
  $app.innerHTML = sc(params, extra);
  if (!opts.quiet) $scroll.scrollTop = 0;
  // 共用：返回鍵、機票點擊
  $app.querySelectorAll('[data-back]').forEach(b => b.onclick = () => {
    const [to, id] = b.dataset.back.split(':');
    go(to, id ? { id } : {});
  });
  $app.querySelectorAll('[data-trip]').forEach(b => b.onclick = () => go('trip', { id: b.dataset.trip }));
  sc.mount?.(params, extra);
}

// 背景先存一份還沒完成的航程行程和清單，之後沒網路也能看
function prefetchOffline() {
  if (state.offline) return;
  state.trips.filter(t => !t.star).reduce((p, t) => p.then(() => Promise.all([
    state.items[t.id] ? null : loadItems(t.id), state.check[t.id] !== undefined ? null : loadChecklist(t.id)]).catch(() => { })), Promise.resolve());
}
async function afterLogin() {
  try { await loadTrips(); } catch (e) { toast(errText(e)); }
  setTimeout(prefetchOffline, 1500);
  const pending = session.get('st.pendingJoin');
  if (pending) { session.del('st.pendingJoin'); return go('join', { code: pending }); }
  // 從塗色頁回來：剛畫好的星星掉進瓶子；或是直接打開某趟航程
  const back = session.get('st.return');
  if (back) {
    session.del('st.return');
    const [kind, id] = back.split(':');
    if (kind === 'star' && tripById(id)) { state.dropId = id; state.bankScroll = 0; toast('任務完成！星星已收進玻璃瓶'); go('bank'); setTimeout(() => { state.dropId = null; }, 1500); return; }
    if (kind === 'open' && tripById(id)) return go('trip', { id });
  }
  go('home');
}

$nav.addEventListener('click', e => {
  const b = e.target.closest('[data-go]');
  const snapBtn = e.target.closest('[data-snap]');
  if (snapBtn) { snapBtn.classList.remove('snap'); void snapBtn.offsetWidth; snapBtn.classList.add('snap'); quickSnap(); return; }
  if (!b) return;
  if (b.dataset.go === 'home') rocketHome();
  else go(b.dataset.go);
});

document.addEventListener('click', e => { if (e.target.closest('[data-privacy]')) { e.preventDefault(); go('privacy'); } });

// ===== 啟動 =====
// 小瓶擺動一開始就跑；Android 直接接上手機角度，iPhone 允許過一次後，之後點一下畫面就自動接上
startSway();
if (!tiltNeedsPermission) startTilt();
else if (store.get('st.tilt')) document.addEventListener('click', () => enableTilt(), { once: true });

// 離線快取（GitHub Pages 是 https，可以使用 Service Worker）
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(e => console.warn('sw', e));

(async function boot() {
  const url = new URL(location.href);
  const j = url.searchParams.get('join');
  if (j && /^\d{6}$/.test(j)) session.set('st.pendingJoin', j);
  const st = url.searchParams.get('star'), op = url.searchParams.get('open');
  if (st) session.set('st.return', 'star:' + st); else if (op) session.set('st.return', 'open:' + op);
  if (j || st || op) { ['join', 'star', 'open'].forEach(k => url.searchParams.delete(k)); history.replaceState(null, '', url.pathname + url.search + url.hash); }
  // 訪客連結：不用登入，直接看唯讀行程
  const view = url.searchParams.get('view');
  if (view) return go('guest', { token: view });
  if (url.searchParams.has('privacy')) return go('privacy');
  go('loading');
  try {
    const { data } = await sb.auth.getSession();
    // 沒網路、登入憑證又剛好過期時，先用上次的帳號離線瀏覽
    if (!data.session && !navigator.onLine && snapLoad('user')) { state.user = snapLoad('user'); goneOffline(); }
    else if (!data.session) return go('start');
    else { state.user = data.session.user; snapSave('user', { id: state.user.id }); }
    await loadProfile();
    if (!state.profile) return go('setupName');
    afterLogin();
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<section class="screen" style="justify-content:center;text-align:center"><p class="err">${esc(errText(e))}</p><button class="btn sec" onclick="location.reload()">重新整理</button></section>`;
  }
})();
