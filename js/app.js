'use strict';

const APP_VERSION = '13.5';
const APP_TITLE = '교육지원청용 회의(위원회)관리프로그램 v13.5 PWA 로그인복구판';
const DEFAULT_MANAGER_ID = 'admin';
const DEFAULT_MANAGER_PASSWORD_NOTICE = '1234';
const DEFAULT_MANAGER_PASSWORD_HASH = '03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4';
const COPYRIGHT = '2026@박주가리교감';
const TABS = [
  {id:'dashboardTab', label:'대시보드'},
  {id:'committeeTab', label:'위원회'},
  {id:'peopleTab', label:'위원'},
  {id:'actionTab', label:'인사처리'},
  {id:'meetingTab', label:'회의'},
  {id:'expenseTab', label:'지출'},
  {id:'reportsTab', label:'보고자료'},
  {id:'maintenanceTab', label:'점검/정비'},
  {id:'settingsTab', label:'설정'}
];
const DB_PREFIX = 'eduOfficeCommitteeManagerV13';
const LEGACY_DB_PREFIXES = ['eduOfficeCommitteeManagerV11', 'eduOfficeCommitteeManagerV12'];
const DB_KEYS = {
  settings: DB_PREFIX + ':settings',
  committees: DB_PREFIX + ':committees',
  people: DB_PREFIX + ':people',
  memberships: DB_PREFIX + ':memberships',
  actions: DB_PREFIX + ':actions',
  meetings: DB_PREFIX + ':meetings',
  expenses: DB_PREFIX + ':expenses',
  trash: DB_PREFIX + ':trash'
};
const EMPTY_STATE = {
  settings: { initialized:true, managerName:DEFAULT_MANAGER_ID, passwordHash:DEFAULT_MANAGER_PASSWORD_HASH, lastUser:'', schemaVersion:APP_VERSION },
  committees: [],
  people: [],
  memberships: [],
  actions: [],
  meetings: [],
  expenses: [],
  trash: []
};
let state = structuredClone(EMPTY_STATE);
let saveTimers = {};
let meetingDocHTML = '';
let actionDocHTML = '';
let currentMeetingDocType = 'minutes';
let loginMode = 'setup';
let isUnlocked = false;

function uid(prefix){
  if (window.crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,10)}`;
}
function nowIso(){ return new Date().toISOString(); }
function today(){ return new Date().toISOString().slice(0,10); }
function nowLocalInput(){
  const d = new Date();
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function safeText(v){
  return String(v ?? '').replace(/<[^>]*>/g,' ').replace(/[\u0000-\u001F]+/g,' ').replace(/\s+/g,' ').trim();
}
function normalizeText(v){ return safeText(v).replace(/\s+/g,'').toLowerCase(); }
function escapeHtml(v){
  return String(v ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
const CHO = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
function extractInitials(text){
  return Array.from(String(text||'')).map(ch => {
    const code = ch.charCodeAt(0) - 0xAC00;
    if (code >= 0 && code <= 11171) return CHO[Math.floor(code/588)];
    return ch;
  }).join('');
}
function matchKoreanQuery(source, query){
  const q = safeText(query);
  if (!q) return true;
  const src = safeText(source);
  const srcNorm = normalizeText(src);
  const qNorm = normalizeText(q);
  if (srcNorm.includes(qNorm)) return true;
  return extractInitials(src).includes(q);
}
function fmtDate(v){
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return `${d.getFullYear()}. ${String(d.getMonth()+1).padStart(2,'0')}. ${String(d.getDate()).padStart(2,'0')}.`;
}
function fmtDateShort(v){
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function fmtDateTime(v){
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return `${fmtDate(v)} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}
function fmtMoney(v){ return Number(v||0).toLocaleString('ko-KR'); }
function quarterOf(dateLike){
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return 1;
  return Math.floor(d.getMonth()/3)+1;
}
function parseDateFlexible(text){
  const s = safeText(text)
    .replace(/[년월]/g,'.')
    .replace(/일/g,'')
    .replace(/[\/-]/g,'.')
    .replace(/\s+/g,'');
  const m = s.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})/);
  if (!m) return '';
  return `${m[1]}-${String(m[2]).padStart(2,'0')}-${String(m[3]).padStart(2,'0')}`;
}
function parseTermRange(text){
  const raw = safeText(text);
  if (!raw) return { startDate:'', endDate:'', raw };
  // 날짜 내부의 하이픈(2026-01-01)은 보존하고, 범위 구분자(~, ∼, 부터/까지 등)만 분리한다.
  const normalized = raw.replace(/[．。]/g,'.').replace(/부터|에서/g,'~').replace(/까지/g,'');
  let parts = normalized.split(/\s*(?:~|∼|〜|–|—)\s*/).map(x=>x.trim()).filter(Boolean);
  if (parts.length < 2) {
    const found = normalized.match(/\d{4}\s*[년.\/-]\s*\d{1,2}\s*[월.\/-]\s*\d{1,2}\s*일?/g) || [];
    parts = found;
  }
  const start = parts[0] ? parseDateFlexible(parts[0]) : '';
  const end = parts[1] && !/직위재직기간/.test(parts[1]) ? parseDateFlexible(parts[1]) : '';
  return { startDate:start, endDate:end, raw };
}
function parseDateTimeLocal(value){
  const s = safeText(value);
  if (!s) return { iso:'', timeMs:null };
  const d = new Date(s);
  return { iso:Number.isNaN(d.getTime()) ? '' : d.toISOString(), timeMs:Number.isNaN(d.getTime()) ? null : d.getTime() };
}
function getJson(key, fallback){
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : structuredClone(fallback); }
  catch { return structuredClone(fallback); }
}
function saveSlice(slice){
  clearTimeout(saveTimers[slice]);
  document.getElementById('saveStatus').textContent = '저장 중...';
  saveTimers[slice] = setTimeout(() => {
    localStorage.setItem(DB_KEYS[slice], JSON.stringify(state[slice]));
    document.getElementById('saveStatus').textContent = `${new Date().toLocaleTimeString('ko-KR', {hour12:false})} 저장됨`;
  }, 120);
}
function saveSlices(...slices){ [...new Set(slices)].forEach(saveSlice); }
function getAllAppStorageKeys(){
  const slices = Object.keys(EMPTY_STATE);
  const keys = new Set(Object.values(DB_KEYS));
  (typeof LEGACY_DB_PREFIXES !== 'undefined' ? LEGACY_DB_PREFIXES : []).forEach(prefix => {
    slices.forEach(slice => keys.add(`${prefix}:${slice}`));
  });
  return [...keys];
}
function loadAllState(){
  Object.keys(EMPTY_STATE).forEach(k => {
    let loaded = null;
    const candidateKeys = [DB_KEYS[k]].concat((typeof LEGACY_DB_PREFIXES !== 'undefined' ? LEGACY_DB_PREFIXES : []).map(prefix => `${prefix}:${k}`));
    for (const key of candidateKeys) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) { loaded = JSON.parse(raw); break; }
      } catch {}
    }
    state[k] = loaded ?? structuredClone(EMPTY_STATE[k]);
  });
  ensureState();
}
function ensureState(){
  state.settings = Object.assign({}, EMPTY_STATE.settings, state.settings || {});
  ['committees','people','memberships','actions','meetings','expenses','trash'].forEach(k => { if (!Array.isArray(state[k])) state[k] = []; });
}

function ensureDefaultLoginSettings(){
  const s = state.settings || {};
  const schema = String(s.schemaVersion || '');
  const hasUsableLogin = !!safeText(s.managerName) && !!safeText(s.passwordHash) && s.initialized === true;
  const isOldTestVersion = !schema || /^1[1-2](\.|$)/.test(schema) || /^13\.[0-3](\.|$)/.test(schema);
  if (!hasUsableLogin || isOldTestVersion) {
    state.settings = Object.assign({}, s, {
      initialized: true,
      managerName: DEFAULT_MANAGER_ID,
      passwordHash: DEFAULT_MANAGER_PASSWORD_HASH,
      schemaVersion: APP_VERSION,
      defaultLoginAppliedAt: nowIso()
    });
    try { localStorage.setItem(DB_KEYS.settings, JSON.stringify(state.settings)); } catch {}
  }
}

function buildTabs(){
  const wrap = document.getElementById('tabButtons');
  wrap.innerHTML = TABS.map((t,i)=>`<button class="tab-btn ${i===0?'active':''}" data-tab="${t.id}">${t.label}</button>`).join('');
  wrap.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click',()=>goTab(btn.dataset.tab)));
}
function goTab(tabId){
  document.querySelectorAll('.tab-btn').forEach(el=>el.classList.toggle('active', el.dataset.tab===tabId));
  document.querySelectorAll('.tab').forEach(el=>el.classList.toggle('active', el.id===tabId));
}
function sha256Hex(text){
  const enc = new TextEncoder().encode(text);
  return crypto.subtle.digest('SHA-256', enc).then(buf => [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join(''));
}
function updateSecurityUI(){
  document.getElementById('currentManager').textContent = state.settings.managerName || '미설정';
  document.getElementById('securityStatus').textContent = isUnlocked ? '잠금 해제' : '잠금';
  document.getElementById('settingsManager').value = state.settings.managerName || '';
}
function openLoginOverlay(mode){
  loginMode = mode;
  const overlay = document.getElementById('loginOverlay');
  const title = document.getElementById('loginTitle');
  const desc = document.getElementById('loginDesc');
  const confirmRow = document.getElementById('loginConfirmRow');
  const manager = document.getElementById('loginManager');
  const pass = document.getElementById('loginPassword');
  const pass2 = document.getElementById('loginPassword2');
  const help = document.getElementById('loginHelp');
  help.textContent = '';
  manager.value = state.settings.managerName || '';
  pass.value = ''; pass2.value = '';
  if (mode === 'setup') {
    title.textContent = '초기 보안 설정';
    desc.textContent = `초기 계정은 ${DEFAULT_MANAGER_ID} / ${DEFAULT_MANAGER_PASSWORD_NOTICE} 입니다. 로그인 후 설정에서 변경할 수 있습니다.`;
    confirmRow.classList.remove('hidden');
  } else {
    title.textContent = '잠금 해제';
    desc.textContent = `작성관리 담당자와 암호를 입력하세요. 초기 계정: ${DEFAULT_MANAGER_ID} / ${DEFAULT_MANAGER_PASSWORD_NOTICE}`;
    confirmRow.classList.add('hidden');
  }
  overlay.style.display = 'flex';
  pass.focus();
}
function closeLoginOverlay(){ document.getElementById('loginOverlay').style.display = 'none'; }
async function submitLogin(){
  const manager = safeText(document.getElementById('loginManager').value);
  const pass = document.getElementById('loginPassword').value;
  const pass2 = document.getElementById('loginPassword2').value;
  const help = document.getElementById('loginHelp');
  if (loginMode === 'setup') {
    if (!manager || !pass) { help.textContent = '담당자와 암호를 입력하세요.'; return; }
    if (pass !== pass2) { help.textContent = '암호 확인이 일치하지 않습니다.'; return; }
    state.settings.managerName = manager;
    state.settings.passwordHash = await sha256Hex(pass);
    state.settings.initialized = true;
    state.settings.schemaVersion = APP_VERSION;
    state.settings.lastUser = manager;
    saveSlice('settings');
    isUnlocked = true;
    updateSecurityUI();
    closeLoginOverlay();
    refreshAll();
    return;
  }
  if (manager !== state.settings.managerName) { help.textContent = '담당자명이 일치하지 않습니다.'; return; }
  const hash = await sha256Hex(pass);
  if (hash !== state.settings.passwordHash) { help.textContent = '암호가 올바르지 않습니다.'; return; }
  isUnlocked = true;
  state.settings.lastUser = manager;
  saveSlice('settings');
  updateSecurityUI();
  refreshAll();
  closeLoginOverlay();
}
function lockApp(){ isUnlocked = false; updateSecurityUI(); openLoginOverlay('login'); }
function requireUnlocked(){
  if (!isUnlocked) { lockApp(); return false; }
  return true;
}
function bindSecurity(){
  document.getElementById('lockBtn').addEventListener('click', lockApp);
  document.getElementById('loginSubmitBtn').addEventListener('click', submitLogin);
  document.getElementById('loginCancelBtn').addEventListener('click', () => { if (loginMode === 'setup') return; alert('로그인 후 사용할 수 있습니다.'); });
  document.getElementById('saveSettingsBtn').addEventListener('click', saveSettings);
  document.getElementById('openLoginSetupBtn').addEventListener('click', () => openLoginOverlay(state.settings.initialized ? 'login' : 'setup'));
}
async function saveSettings(){
  if (!requireUnlocked()) return;
  const manager = safeText(document.getElementById('settingsManager').value);
  const p1 = document.getElementById('settingsPassword').value;
  const p2 = document.getElementById('settingsPassword2').value;
  if (!manager) return alert('작성관리 담당자를 입력하세요.');
  state.settings.managerName = manager;
  state.settings.schemaVersion = APP_VERSION;
  if (p1 || p2) {
    if (p1 !== p2) return alert('암호 확인이 일치하지 않습니다.');
    state.settings.passwordHash = await sha256Hex(p1);
    state.settings.initialized = true;
    state.settings.schemaVersion = APP_VERSION;
  }
  saveSlice('settings');
  document.getElementById('settingsPassword').value = '';
  document.getElementById('settingsPassword2').value = '';
  updateSecurityUI();
  alert('설정을 저장했습니다.');
}
function sanitizeCommitteeInput(){
  return {
    id: document.getElementById('committeeId').value || uid('committee'),
    name: safeText(document.getElementById('committeeName').value),
    dept: safeText(document.getElementById('committeeDept').value),
    manager: safeText(document.getElementById('committeeManager').value),
    standing: document.getElementById('committeeStanding').value,
    type: document.getElementById('committeeType').value,
    basis: safeText(document.getElementById('committeeBasis').value),
    note: safeText(document.getElementById('committeeNote').value)
  };
}
function clearCommitteeForm(){ ['committeeId','committeeName','committeeDept','committeeManager','committeeBasis','committeeNote'].forEach(id => document.getElementById(id).value=''); document.getElementById('committeeStanding').value='상설'; document.getElementById('committeeType').value='법정'; }
function saveCommittee(){
  if (!requireUnlocked()) return;
  const obj = sanitizeCommitteeInput();
  if (!obj.name) return alert('위원회명을 입력하세요.');
  const dup = state.committees.find(c => c.id !== obj.id && normalizeText(c.name) === normalizeText(obj.name));
  if (dup && !confirm('같은 이름의 위원회가 이미 있습니다. 계속 저장할까요?')) return;
  const idx = state.committees.findIndex(c => c.id === obj.id);
  if (idx >= 0) state.committees[idx] = obj; else state.committees.push(obj);
  saveSlices('committees');
  clearCommitteeForm();
  refreshAll();
}
function editCommittee(id){
  const c = state.committees.find(x=>x.id===id); if(!c) return;
  document.getElementById('committeeId').value = c.id;
  document.getElementById('committeeName').value = c.name || '';
  document.getElementById('committeeDept').value = c.dept || '';
  document.getElementById('committeeManager').value = c.manager || '';
  document.getElementById('committeeStanding').value = c.standing || '상설';
  document.getElementById('committeeType').value = c.type || '법정';
  document.getElementById('committeeBasis').value = c.basis || '';
  document.getElementById('committeeNote').value = c.note || '';
  goTab('committeeTab');
}
function archiveCommittees(ids){
  const targetIds = [...new Set(ids)].filter(Boolean);
  if (!targetIds.length) return;
  const snapshot = {
    id: uid('trash'), deletedAt: nowIso(),
    committees: state.committees.filter(c => targetIds.includes(c.id)),
    memberships: state.memberships.filter(m => targetIds.includes(m.committeeId)),
    actions: state.actions.filter(a => targetIds.includes(a.committeeId)),
    meetings: state.meetings.filter(m => targetIds.includes(m.committeeId)),
    expenses: state.expenses.filter(e => targetIds.includes(e.committeeId))
  };
  state.trash.unshift(snapshot);
  state.committees = state.committees.filter(c => !targetIds.includes(c.id));
  state.memberships = state.memberships.filter(m => !targetIds.includes(m.committeeId));
  state.actions = state.actions.filter(a => !targetIds.includes(a.committeeId));
  state.meetings = state.meetings.filter(m => !targetIds.includes(m.committeeId));
  state.expenses = state.expenses.filter(e => !targetIds.includes(e.committeeId));
  saveSlices('trash','committees','memberships','actions','meetings','expenses');
}
function deleteCommittee(id){
  if (!requireUnlocked()) return;
  const c = state.committees.find(x=>x.id===id); if(!c) return;
  if (!confirm(`위원회 [${c.name}] 을(를) 삭제합니다. 연결된 명단·회의·지출·이력도 함께 보관함으로 이동합니다.`)) return;
  archiveCommittees([id]);
  refreshAll();
}
function getVisibleCommittees(){
  const q = document.getElementById('committeeSearch').value;
  return [...state.committees].filter(c => {
    const blob = [c.name,c.dept,c.manager,c.basis].join(' ');
    return matchKoreanQuery(blob, q);
  }).sort((a,b)=>a.name.localeCompare(b.name,'ko'));
}
function getCheckedCommitteeIds(){ return [...document.querySelectorAll('.committee-check:checked')].map(el=>el.value); }
function updateCommitteeSelectionInfo(){
  const visibleCount = document.querySelectorAll('.committee-check').length;
  const checkedCount = getCheckedCommitteeIds().length;
  document.getElementById('committeeSelectionInfo').textContent = `선택 ${checkedCount}건 / 표시 ${visibleCount}건`;
  const all = document.getElementById('committeeSelectAll');
  all.checked = visibleCount > 0 && checkedCount === visibleCount;
  all.indeterminate = checkedCount > 0 && checkedCount < visibleCount;
}
function renderCommittees(){
  const rows = getVisibleCommittees();
  const tbody = document.getElementById('committeeTable');
  tbody.innerHTML = rows.map(c => {
    const activeCount = state.memberships.filter(m => m.committeeId===c.id && m.active).length;
    return `<tr>
      <td class="check-cell"><input type="checkbox" class="committee-check" value="${c.id}" /></td>
      <td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.dept)}</td><td>${escapeHtml(c.manager)}</td><td>${escapeHtml(c.standing)}</td><td>${activeCount}</td>
      <td class="no-print"><div class="toolbar"><button class="btn small" data-act="editCommittee" data-id="${c.id}">수정</button><button class="btn small danger" data-act="deleteCommittee" data-id="${c.id}">삭제</button></div></td>
    </tr>`;
  }).join('') || '<tr><td colspan="7">데이터가 없습니다.</td></tr>';
  tbody.querySelectorAll('[data-act="editCommittee"]').forEach(btn => btn.addEventListener('click', ()=>editCommittee(btn.dataset.id)));
  tbody.querySelectorAll('[data-act="deleteCommittee"]').forEach(btn => btn.addEventListener('click', ()=>deleteCommittee(btn.dataset.id)));
  tbody.querySelectorAll('.committee-check').forEach(chk => chk.addEventListener('change', updateCommitteeSelectionInfo));
  updateCommitteeSelectionInfo();
}
function bindCommitteeEvents(){
  document.getElementById('saveCommitteeBtn').addEventListener('click', saveCommittee);
  document.getElementById('clearCommitteeBtn').addEventListener('click', clearCommitteeForm);
  document.getElementById('committeeSearch').addEventListener('input', renderCommittees);
  document.getElementById('committeeSelectAllBtn').addEventListener('click', ()=>{ document.querySelectorAll('.committee-check').forEach(chk=>chk.checked=true); updateCommitteeSelectionInfo(); });
  document.getElementById('committeeClearSelectBtn').addEventListener('click', ()=>{ document.querySelectorAll('.committee-check').forEach(chk=>chk.checked=false); updateCommitteeSelectionInfo(); });
  document.getElementById('committeeSelectAll').addEventListener('change', e=>{ document.querySelectorAll('.committee-check').forEach(chk=>chk.checked=e.target.checked); updateCommitteeSelectionInfo(); });
  document.getElementById('committeeBulkDeleteBtn').addEventListener('click', ()=>{
    if (!requireUnlocked()) return;
    const ids = getCheckedCommitteeIds();
    if (!ids.length) return alert('삭제할 위원회를 선택하세요.');
    if (!confirm(`선택한 위원회 ${ids.length}건을 삭제 보관함으로 이동할까요?`)) return;
    archiveCommittees(ids); refreshAll();
  });
  document.getElementById('committeeImportBtn').addEventListener('click', ()=>{ if(!requireUnlocked()) return; document.getElementById('committeeImportInput').click(); });
  document.getElementById('committeeImportInput').addEventListener('change', importCommitteeWorkbookFromInput);
}
function clearPersonForm(){ ['personId','personName','personPhone','personOrg'].forEach(id=>document.getElementById(id).value=''); document.getElementById('personGender').value=''; }
function savePerson(){
  if (!requireUnlocked()) return;
  const obj = {
    id: document.getElementById('personId').value || uid('person'),
    name: safeText(document.getElementById('personName').value),
    gender: document.getElementById('personGender').value,
    phone: safeText(document.getElementById('personPhone').value),
    org: safeText(document.getElementById('personOrg').value)
  };
  if (!obj.name) return alert('성명을 입력하세요.');
  const idx = state.people.findIndex(p => p.id === obj.id);
  if (idx >= 0) state.people[idx] = obj; else state.people.push(obj);
  saveSlices('people'); clearPersonForm(); refreshAll();
}
function editPerson(id){
  const p = state.people.find(x=>x.id===id); if(!p) return;
  document.getElementById('personId').value = p.id; document.getElementById('personName').value = p.name || '';
  document.getElementById('personGender').value = p.gender || ''; document.getElementById('personPhone').value = p.phone || ''; document.getElementById('personOrg').value = p.org || '';
  goTab('peopleTab');
}
function deletePerson(id){
  if (!requireUnlocked()) return;
  const linked = state.memberships.some(m=>m.personId===id) || state.actions.some(a=>a.personId===id) || state.meetings.some(m=> (m.attendees||[]).some(a=>a.personId===id));
  if (linked && !confirm('연결된 이력이 있습니다. 기본정보만 삭제하면 기록에는 성명이 남지 않을 수 있습니다. 계속할까요?')) return;
  state.people = state.people.filter(p=>p.id!==id);
  saveSlices('people'); refreshAll();
}
function renderPeople(){
  const q = document.getElementById('personSearch').value;
  const rows = state.people.filter(p => matchKoreanQuery([p.name,p.org,p.phone].join(' '), q)).sort((a,b)=>a.name.localeCompare(b.name,'ko'));
  const tbody = document.getElementById('peopleTable');
  tbody.innerHTML = rows.map(p=>`<tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.org)}</td><td>${escapeHtml(p.phone)}</td><td>${state.memberships.filter(m=>m.personId===p.id && m.active).length}</td><td class="no-print"><div class="toolbar"><button class="btn small" data-edit="${p.id}">수정</button><button class="btn small danger" data-del="${p.id}">삭제</button></div></td></tr>`).join('') || '<tr><td colspan="5">데이터가 없습니다.</td></tr>';
  tbody.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',()=>editPerson(btn.dataset.edit)));
  tbody.querySelectorAll('[data-del]').forEach(btn=>btn.addEventListener('click',()=>deletePerson(btn.dataset.del)));
}
function bindPeopleEvents(){
  document.getElementById('savePersonBtn').addEventListener('click', savePerson);
  document.getElementById('clearPersonBtn').addEventListener('click', clearPersonForm);
  document.getElementById('personSearch').addEventListener('input', renderPeople);
}
function getCommittee(id){ return state.committees.find(c=>c.id===id); }
function getPerson(id){ return state.people.find(p=>p.id===id); }
function activeMembershipFor(committeeId, personId){ return state.memberships.find(m=>m.committeeId===committeeId && m.personId===personId && m.active); }
function populateSelect(selectId, items, placeholder='선택'){ const sel=document.getElementById(selectId); if(!sel) return; const cur=sel.value; sel.innerHTML = `<option value="">${placeholder}</option>` + items.map(it=>`<option value="${it.value}">${escapeHtml(it.label)}</option>`).join(''); if(items.some(it=>it.value===cur)) sel.value=cur; }
function populateSelectors(){
  const committees = [...state.committees].sort((a,b)=>a.name.localeCompare(b.name,'ko')).map(c=>({value:c.id,label:c.name}));
  const people = [...state.people].sort((a,b)=>a.name.localeCompare(b.name,'ko')).map(p=>({value:p.id,label:`${p.name}${p.org ? ' · '+p.org : ''}`}));
  ['actionCommittee','meetingCommittee','expenseCommittee','membershipCommitteeFilter','meetingCommitteeFilter','expenseCommitteeFilter'].forEach(id=>populateSelect(id, committees, '전체/선택'));
  populateSelect('actionPerson', people, '대상자 선택');
  populateSelect('reportScope', [{value:'all', label:'전체 위원회'}].concat(committees), '출력 범위');
  const expenseCommittee = document.getElementById('expenseCommittee')?.value || '';
  const meetingOptions = state.meetings.filter(m => !expenseCommittee || m.committeeId===expenseCommittee).sort((a,b)=>(b.timeMs||0)-(a.timeMs||0)).map(m=>({value:m.id,label:`${getCommittee(m.committeeId)?.name || ''} · ${m.title || m.round || '회의'} · ${fmtDateTime(m.timeIso)}`}));
  populateSelect('expenseMeeting', meetingOptions, '관련 회의 없음');
  const reportView = document.getElementById('reportViewSelect');
  if (reportView && !reportView.options.length) {
    ['총괄','가. 운영실적','나. 처리안건 목록','다. 예산집행현황','라. 위원회명단'].forEach(name=>{
      const opt=document.createElement('option'); opt.value=name; opt.textContent=name; reportView.appendChild(opt);
    });
  }
}
function clearActionForm(){ ['actionId','actionRole','actionNote'].forEach(id=>document.getElementById(id).value=''); ['actionCommittee','actionPerson'].forEach(id=>document.getElementById(id).value=''); document.getElementById('actionType').value='임명'; document.getElementById('actionMemberKind').value='당연직'; document.getElementById('actionDate').value=today(); document.getElementById('actionStartDate').value=''; document.getElementById('actionEndDate').value=''; document.getElementById('actionRenewal').value=''; }
function loadActionToForm(id){
  const a = state.actions.find(x=>x.id===id); if(!a) return;
  ['actionId','actionRole','actionDate','actionStartDate','actionEndDate','actionNote'].forEach(id2=>document.getElementById(id2).value = a[id2.replace('action','').replace(/^./,s=>s.toLowerCase())] || '');
  document.getElementById('actionId').value = a.id;
  document.getElementById('actionCommittee').value = a.committeeId || '';
  document.getElementById('actionPerson').value = a.personId || '';
  document.getElementById('actionType').value = a.type || '임명';
  document.getElementById('actionRole').value = a.role || '';
  document.getElementById('actionMemberKind').value = a.memberKind || '당연직';
  document.getElementById('actionDate').value = a.actionDate || today();
  document.getElementById('actionStartDate').value = a.startDate || '';
  document.getElementById('actionEndDate').value = a.endDate || '';
  document.getElementById('actionRenewal').value = a.renewalStage || '';
  document.getElementById('actionNote').value = a.note || '';
  goTab('actionTab');
}
function applyAction(){
  if (!requireUnlocked()) return;
  const obj = {
    id: document.getElementById('actionId').value || uid('action'),
    committeeId: document.getElementById('actionCommittee').value,
    personId: document.getElementById('actionPerson').value,
    type: document.getElementById('actionType').value,
    role: safeText(document.getElementById('actionRole').value),
    memberKind: document.getElementById('actionMemberKind').value,
    actionDate: document.getElementById('actionDate').value || today(),
    startDate: document.getElementById('actionStartDate').value,
    endDate: document.getElementById('actionEndDate').value,
    renewalStage: document.getElementById('actionRenewal').value,
    note: safeText(document.getElementById('actionNote').value)
  };
  if (!obj.committeeId || !obj.personId) return alert('위원회와 대상자를 선택하세요.');
  const aIdx = state.actions.findIndex(a=>a.id===obj.id);
  if (aIdx >= 0) state.actions[aIdx] = obj; else state.actions.push(obj);
  let membership = activeMembershipFor(obj.committeeId, obj.personId);
  if (['임명','위촉','재위촉'].includes(obj.type)) {
    if (membership) {
      membership.role = obj.role || membership.role;
      membership.memberKind = obj.memberKind;
      membership.startDate = obj.startDate || membership.startDate;
      membership.endDate = obj.endDate || membership.endDate;
      membership.renewalStage = obj.renewalStage || membership.renewalStage;
      membership.active = true;
      membership.updatedAt = nowIso();
    } else {
      state.memberships.push({
        id: uid('membership'),
        committeeId: obj.committeeId,
        personId: obj.personId,
        role: obj.role,
        memberKind: obj.memberKind,
        startDate: obj.startDate,
        endDate: obj.endDate,
        renewalStage: obj.renewalStage,
        active: true,
        createdAt: nowIso(),
        updatedAt: nowIso()
      });
    }
  } else {
    state.memberships.forEach(m => {
      if (m.committeeId===obj.committeeId && m.personId===obj.personId && m.active) {
        m.active = false;
        if (obj.endDate) m.endDate = obj.endDate;
        m.updatedAt = nowIso();
      }
    });
  }
  saveSlices('actions','memberships');
  clearActionForm();
  refreshAll();
}
function renderMembershipsAndActions(){
  const filterId = document.getElementById('membershipCommitteeFilter').value;
  const q = document.getElementById('actionSearch').value;
  const memberships = state.memberships.filter(m => m.active).filter(m => (!filterId || m.committeeId===filterId)).filter(m => {
    const c = getCommittee(m.committeeId); const p = getPerson(m.personId);
    return matchKoreanQuery([c?.name,p?.name,p?.org,m.role].join(' '), q);
  }).sort((a,b)=>(getCommittee(a.committeeId)?.name || '').localeCompare(getCommittee(b.committeeId)?.name || '', 'ko') || (getPerson(a.personId)?.name || '').localeCompare(getPerson(b.personId)?.name || '', 'ko'));
  document.getElementById('membershipTable').innerHTML = memberships.map(m=>{
    const c=getCommittee(m.committeeId), p=getPerson(m.personId);
    return `<tr><td>${escapeHtml(c?.name || '')}</td><td>${escapeHtml(p?.name || '')}</td><td>${escapeHtml(m.role || '')}</td><td>${escapeHtml(m.memberKind || '')}</td><td>${escapeHtml([m.startDate,m.endDate].filter(Boolean).map(fmtDateShort).join(' ~ '))}</td><td>${escapeHtml(m.renewalStage || '')}</td></tr>`;
  }).join('') || '<tr><td colspan="6">현재 활동 명단이 없습니다.</td></tr>';
  const actions = [...state.actions].filter(a => (!filterId || a.committeeId===filterId)).filter(a=>{
    const c=getCommittee(a.committeeId), p=getPerson(a.personId);
    return matchKoreanQuery([c?.name,p?.name,a.role,a.type].join(' '), q);
  }).sort((a,b)=> (b.actionDate||'').localeCompare(a.actionDate||''));
  const tbody = document.getElementById('actionTable');
  tbody.innerHTML = actions.map(a=>`<tr><td>${escapeHtml(fmtDateShort(a.actionDate))}</td><td>${escapeHtml(getCommittee(a.committeeId)?.name || '')}</td><td>${escapeHtml(getPerson(a.personId)?.name || '')}</td><td>${escapeHtml(a.type)}</td><td>${escapeHtml(a.role || '')}</td><td class="no-print"><div class="toolbar"><button class="btn small" data-edit="${a.id}">불러오기</button><button class="btn small" data-doc="${a.id}">문안</button></div></td></tr>`).join('') || '<tr><td colspan="6">인사처리 이력이 없습니다.</td></tr>';
  tbody.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',()=>loadActionToForm(btn.dataset.edit)));
  tbody.querySelectorAll('[data-doc]').forEach(btn=>btn.addEventListener('click',()=>{ loadActionToForm(btn.dataset.doc); makeActionDoc(); }));
}

function fillActionDoc(action){
  const c = getCommittee(action.committeeId); const p = getPerson(action.personId);
  const titleMap = {임명:'임명장', 위촉:'위촉장', 재위촉:'재위촉장', 해촉:'해촉 통지서', 임기종료:'임기만료 안내문'};
  const title = titleMap[action.type] || '인사 문서';
  const roleText = action.role ? `${action.role}` : '위원';
  const termText = [action.startDate, action.endDate].filter(Boolean).map(fmtDateShort).join(' ~ ');
  const committeeName = c?.name || '';
  const personName = p?.name || '';
  const actionVerb = ({임명:'임명', 위촉:'위촉', 재위촉:'재위촉', 해촉:'해촉', 임기종료:'임기 종료'})[action.type] || action.type;
  const introMap = {
    '임명': `${committeeName} 운영을 위하여 아래와 같이 ${roleText}으로 임명합니다.`,
    '위촉': `${committeeName} 운영을 위하여 아래와 같이 ${roleText}으로 위촉합니다.`,
    '재위촉': `${committeeName} 운영의 연속성과 전문성 확보를 위하여 아래와 같이 ${roleText}으로 재위촉합니다.`,
    '해촉': `${committeeName} ${roleText} 위촉을 아래와 같이 해촉합니다.`,
    '임기종료': `${committeeName} ${roleText} 임기가 아래와 같이 만료됨을 안내합니다.`
  };
  const closingMap = {
    '임명': '맡은 직무를 성실히 수행하여 주시기 바랍니다.',
    '위촉': '위원회 운영에 적극 협조하여 주시기 바랍니다.',
    '재위촉': '위원회 운영에 계속하여 적극 협조하여 주시기 바랍니다.',
    '해촉': '그동안 위원회 운영에 협조하여 주신 데 깊이 감사드립니다.',
    '임기종료': '그동안 위원회 운영에 협조하여 주신 데 깊이 감사드립니다.'
  };
  return `
  <div class="doc-sheet formal-doc">
    <div class="doc-title"><h1>${escapeHtml(title)}</h1></div>
    <p class="doc-p doc-intro">${escapeHtml(personName)} 님께</p>
    <p class="doc-p">${escapeHtml(introMap[action.type] || `${committeeName} ${roleText} ${actionVerb} 사항을 아래와 같이 안내합니다.`)}</p>
    <table class="doc-meta formal-meta">
      <tr><th>위원회명</th><td colspan="3">${escapeHtml(committeeName)}</td></tr>
      <tr><th>소관 부서</th><td>${escapeHtml(c?.dept || '')}</td><th>처리 유형</th><td>${escapeHtml(actionVerb)}</td></tr>
      <tr><th>성명</th><td>${escapeHtml(personName)}</td><th>직업/소속</th><td>${escapeHtml(p?.org || '')}</td></tr>
      <tr><th>직위</th><td>${escapeHtml(roleText)}</td><th>구분</th><td>${escapeHtml(action.memberKind || '')}</td></tr>
      <tr><th>임기</th><td colspan="3">${escapeHtml(termText || '-')}</td></tr>
      <tr><th>사유/비고</th><td colspan="3">${escapeHtml(action.note || '')}</td></tr>
    </table>
    ${termText ? `<p class="doc-p">임기는 <strong>${escapeHtml(termText)}</strong>로 합니다.</p>` : ''}
    <p class="doc-p">${escapeHtml(closingMap[action.type] || '위와 같이 처리합니다.')}</p>
    <div class="doc-date">${escapeHtml(fmtDate(action.actionDate))}</div>
    <div class="doc-authority">${escapeHtml(state.settings.managerName || '작성관리 담당자')} <span class="seal-space">(인)</span></div>
    <div class="doc-footer">비공개 · 작성관리 담당자: ${escapeHtml(state.settings.managerName || '')} · ${COPYRIGHT}</div>
  </div>`;
}
function makeActionDoc(){
  const action = {
    committeeId: document.getElementById('actionCommittee').value,
    personId: document.getElementById('actionPerson').value,
    type: document.getElementById('actionType').value,
    role: safeText(document.getElementById('actionRole').value),
    memberKind: document.getElementById('actionMemberKind').value,
    actionDate: document.getElementById('actionDate').value || today(),
    startDate: document.getElementById('actionStartDate').value,
    endDate: document.getElementById('actionEndDate').value,
    note: safeText(document.getElementById('actionNote').value)
  };
  if (!action.committeeId || !action.personId) return alert('위원회와 대상자를 먼저 선택하세요.');
  actionDocHTML = fillActionDoc(action);
  document.getElementById('actionDocPreview').innerHTML = actionDocHTML;
}
function bindActionEvents(){
  document.getElementById('applyActionBtn').addEventListener('click', applyAction);
  document.getElementById('clearActionBtn').addEventListener('click', clearActionForm);
  document.getElementById('makeActionDocBtn').addEventListener('click', makeActionDoc);
  document.getElementById('membershipCommitteeFilter').addEventListener('change', renderMembershipsAndActions);
  document.getElementById('actionSearch').addEventListener('input', renderMembershipsAndActions);
  document.getElementById('printActionDocBtn').addEventListener('click', ()=>printHtml(actionDocHTML || '<div class="doc-sheet"><p>먼저 문서를 생성하세요.</p></div>'));
  document.getElementById('downloadActionRtfBtn').addEventListener('click', ()=>downloadRtf('인사문서', actionDocHTML || '<p>먼저 문서를 생성하세요.</p>'));
  document.getElementById('downloadActionDocBtn').addEventListener('click', ()=>downloadDoc('인사문서', actionDocHTML || '<p>먼저 문서를 생성하세요.</p>'));
}
function addAgendaBox(data={}){
  const wrap = document.createElement('div');
  wrap.className = 'agenda-box';
  wrap.innerHTML = `
    <div class="toolbar"><strong>안건</strong><span class="spacer"></span><button class="btn small danger" type="button">삭제</button></div>
    <div class="row"><label>안건명</label><input class="ag-title" value="${escapeHtml(data.title || '')}" /></div>
    <div class="row"><label>간사 보고</label><textarea class="ag-report">${escapeHtml(data.report || '')}</textarea></div>
    <div class="row"><label>질의 내용</label><textarea class="ag-question">${escapeHtml(data.question || '')}</textarea></div>
    <div class="row"><label>답변 내용</label><textarea class="ag-answer">${escapeHtml(data.answer || '')}</textarea></div>
    <div class="row"><label>의견 내용</label><textarea class="ag-opinion">${escapeHtml(data.opinion || '')}</textarea></div>
    <div class="row"><label>의결 결과</label><textarea class="ag-result">${escapeHtml(data.result || '')}</textarea></div>`;
  wrap.querySelector('button').addEventListener('click', ()=>{ wrap.remove(); updateMeetingDocPreview(); });
  wrap.addEventListener('input', updateMeetingDocPreview);
  document.getElementById('agendaArea').appendChild(wrap);
}
function collectMeetingAttendees(){
  return [...document.querySelectorAll('.meeting-att-checkbox')].map(chk => ({
    personId: chk.value,
    membershipId: chk.dataset.membershipId,
    present: chk.checked
  }));
}
function getMeetingFormData(){
  const parsed = parseDateTimeLocal(document.getElementById('meetingDateTime').value);
  return {
    id: document.getElementById('meetingId').value || uid('meeting'),
    committeeId: document.getElementById('meetingCommittee').value,
    title: safeText(document.getElementById('meetingTitle').value),
    round: safeText(document.getElementById('meetingRound').value),
    timeIso: parsed.iso,
    timeMs: parsed.timeMs,
    localInput: document.getElementById('meetingDateTime').value,
    place: safeText(document.getElementById('meetingPlace').value),
    type: document.getElementById('meetingType').value,
    status: document.getElementById('meetingStatus').value,
    note: safeText(document.getElementById('meetingNote').value),
    attendees: collectMeetingAttendees(),
    agendas: [...document.querySelectorAll('#agendaArea .agenda-box')].map(box => ({
      title: safeText(box.querySelector('.ag-title').value),
      report: safeText(box.querySelector('.ag-report').value),
      question: safeText(box.querySelector('.ag-question').value),
      answer: safeText(box.querySelector('.ag-answer').value),
      opinion: safeText(box.querySelector('.ag-opinion').value),
      result: safeText(box.querySelector('.ag-result').value)
    })).filter(a => a.title || a.report || a.question || a.answer || a.opinion || a.result)
  };
}
function findRoleHolder(meeting, roleKeywords){
  const ids = (meeting.attendees || []).filter(a=>a.present).map(a=>a.personId);
  const membership = state.memberships.find(m=> ids.includes(m.personId) && m.committeeId===meeting.committeeId && roleKeywords.some(k => (m.role||'').includes(k)) && m.active);
  return getPerson(membership?.personId)?.name || '';
}

function buildMeetingMinutes(meeting){
  const c = getCommittee(meeting.committeeId);
  const activeMemberships = state.memberships.filter(m=>m.committeeId===meeting.committeeId && m.active);
  const presentMemberships = (meeting.attendees || []).filter(a=>a.present).map(a=>state.memberships.find(m=>m.id===a.membershipId) || state.memberships.find(m=>m.personId===a.personId && m.committeeId===meeting.committeeId));
  const presentNames = presentMemberships.filter(Boolean).map(m=>`${getPerson(m.personId)?.name || ''}(${m.role || '위원'})`).join(', ');
  const absentNames = activeMemberships.filter(m=>!(meeting.attendees||[]).some(a=>a.personId===m.personId && a.present)).map(m=>`${getPerson(m.personId)?.name || ''}(${m.role || '위원'})`).join(', ');
  const chair = findRoleHolder(meeting, ['위원장']) || '위원장';
  const secretary = findRoleHolder(meeting, ['간사']) || '간사';
  const title = safeText(meeting.title || `${c?.name || ''} ${meeting.round || ''}`);
  const agendaRows = meeting.agendas.map((a, idx)=>`<tr><td class="num-cell">${idx+1}</td><td>${escapeHtml(a.title || `안건 ${idx+1}`)}</td><td>${escapeHtml(a.result || '원안가결')}</td></tr>`).join('');
  const body = meeting.agendas.map((a, idx) => {
    const parts = [];
    parts.push(`<div class="agenda-print-block"><div class="doc-section-title">제${idx+1}호 안건: ${escapeHtml(a.title || `안건 ${idx+1}`)}</div>`);
    parts.push(`<p class="doc-p">간사가 제${idx+1}호 안건을 설명하고, 위원장이 해당 안건을 상정함.</p>`);
    if (a.report) parts.push(`<p class="doc-p"><strong>간사 보고</strong>: ${escapeHtml(a.report)}</p>`);
    if (a.question) parts.push(`<p class="doc-p"><strong>질의 내용</strong>: ${escapeHtml(a.question)}</p>`);
    if (a.answer) parts.push(`<p class="doc-p"><strong>답변 내용</strong>: ${escapeHtml(a.answer)}</p>`);
    if (a.opinion) parts.push(`<p class="doc-p"><strong>주요 의견</strong>: ${escapeHtml(a.opinion)}</p>`);
    parts.push(`<p class="doc-p"><strong>의결 결과</strong>: ${escapeHtml(a.result || '다른 의견이 없으므로 원안가결함.')}</p></div>`);
    return parts.join('');
  }).join('');
  return `
  <div class="doc-sheet formal-doc minutes-doc">
    <div class="doc-title"><h1>회의록</h1></div>
    <table class="doc-meta formal-meta">
      <tr><th>회의명</th><td colspan="3">${escapeHtml(title)}</td></tr>
      <tr><th>위원회</th><td>${escapeHtml(c?.name || '')}</td><th>회의유형</th><td>${escapeHtml(meeting.type)}</td></tr>
      <tr><th>일시</th><td>${escapeHtml(fmtDateTime(meeting.timeIso))}</td><th>장소</th><td>${escapeHtml(meeting.place || '')}</td></tr>
      <tr><th>재적/참석</th><td>재적 ${activeMemberships.length}명 / 참석 ${presentMemberships.filter(Boolean).length}명</td><th>상태</th><td>${meeting.status==='completed' ? '완료' : '예정'}</td></tr>
      <tr><th>참석위원</th><td colspan="3">${escapeHtml(presentNames || '없음')}</td></tr>
      <tr><th>불참위원</th><td colspan="3">${escapeHtml(absentNames || '없음')}</td></tr>
    </table>
    <div class="doc-section-title">1. 안건 목록</div>
    <table class="sign-table agenda-summary"><tr><th style="width:12%">순</th><th>안건명</th><th style="width:28%">처리 결과</th></tr>${agendaRows || '<tr><td colspan="3">상정 안건 없음</td></tr>'}</table>
    <div class="doc-section-title">2. 회의 내용</div>
    <p class="doc-p">간사가 재적위원 ${activeMemberships.length}명 중 ${presentMemberships.filter(Boolean).length}명 참석으로 성원이 되었음을 보고함.</p>
    <p class="doc-p">위원장 ${escapeHtml(chair)}이(가) 개회를 선언함.</p>
    ${body || '<p class="doc-p">상정 안건 없음.</p>'}
    ${meeting.note ? `<p class="doc-p"><strong>기타사항</strong>: ${escapeHtml(meeting.note)}</p>` : ''}
    <p class="doc-p">위원장 ${escapeHtml(chair)}이(가) 이상으로 회의를 마치고 폐회를 선언함.</p>
    <div class="doc-section-title">3. 서명</div>
    <table class="sign-table sign-grid"><tr><th>구분</th><th>성명</th><th>서명</th></tr>
      <tr><td>위원장</td><td>${escapeHtml(chair)}</td><td></td></tr>
      <tr><td>간사</td><td>${escapeHtml(secretary)}</td><td></td></tr>
      <tr><td>서명위원</td><td></td><td></td></tr>
      <tr><td>서명위원</td><td></td><td></td></tr>
    </table>
    <div class="doc-footer">비공개 · 작성관리 담당자: ${escapeHtml(state.settings.managerName || '')} · ${COPYRIGHT}</div>
  </div>`;
}
function buildMeetingScript(meeting){
  const c = getCommittee(meeting.committeeId);
  const chair = findRoleHolder(meeting, ['위원장']) || '위원장';
  const secretary = findRoleHolder(meeting, ['간사']) || '간사';
  const lines = [];
  lines.push(`<p class="doc-p"><strong>[간사]</strong> 지금부터 ${escapeHtml(c?.name || '')} ${escapeHtml(meeting.round || '')} 회의를 시작하겠습니다. 재적위원 수와 참석 인원을 보고함.</p>`);
  lines.push(`<p class="doc-p"><strong>[위원장 ${escapeHtml(chair)}]</strong> 성원이 되었으므로 개회를 선언함.</p>`);
  meeting.agendas.forEach((a, idx) => {
    lines.push(`<p class="doc-p"><strong>[간사 ${escapeHtml(secretary)}]</strong> 제${idx+1}안 「${escapeHtml(a.title || `안건 ${idx+1}`)}」을 보고함.</p>`);
    lines.push(`<p class="doc-p"><strong>[위원장 ${escapeHtml(chair)}]</strong> 제${idx+1}안을 상정함. 질의나 의견이 있으면 말씀해 주시기 바람.</p>`);
    if (a.report) lines.push(`<p class="doc-p"><strong>[간사]</strong> ${escapeHtml(a.report)}</p>`);
    if (a.question) lines.push(`<p class="doc-p"><strong>[위원 질의 예상]</strong> ${escapeHtml(a.question)}</p>`);
    if (a.answer) lines.push(`<p class="doc-p"><strong>[간사 답변]</strong> ${escapeHtml(a.answer)}</p>`);
    if (a.opinion) lines.push(`<p class="doc-p"><strong>[의견 정리]</strong> ${escapeHtml(a.opinion)}</p>`);
    lines.push(`<p class="doc-p"><strong>[위원장]</strong> 다른 의견이 없으면 ${escapeHtml(a.result || '원안가결')}(으)로 의결하고자 함.</p>`);
  });
  if (meeting.note) lines.push(`<p class="doc-p"><strong>[간사]</strong> 기타사항으로 ${escapeHtml(meeting.note)}을(를) 보고함.</p>`);
  lines.push(`<p class="doc-p"><strong>[위원장 ${escapeHtml(chair)}]</strong> 이상으로 회의를 마치고 폐회를 선언함.</p>`);
  return `
  <div class="doc-sheet">
    <div class="doc-title"><h1>회의 진행 시나리오</h1></div>
    <table class="doc-meta">
      <tr><th>회의명</th><td>${escapeHtml(meeting.title || '')}</td><th>위원회</th><td>${escapeHtml(c?.name || '')}</td></tr>
      <tr><th>일시</th><td>${escapeHtml(fmtDateTime(meeting.timeIso))}</td><th>장소</th><td>${escapeHtml(meeting.place || '')}</td></tr>
    </table>
    ${lines.join('')}
    <div class="doc-footer">비공개 · 작성관리 담당자: ${escapeHtml(state.settings.managerName || '')} · ${COPYRIGHT}</div>
  </div>`;
}
function buildMeetingNotice(meeting){
  const c = getCommittee(meeting.committeeId);
  return `
  <div class="doc-sheet">
    <div class="doc-title"><h1>회의 소집 안내문</h1></div>
    <p class="doc-p">다음과 같이 ${escapeHtml(c?.name || '')} 회의를 개최하오니 참석하여 주시기 바랍니다.</p>
    <table class="doc-meta">
      <tr><th>회의명</th><td>${escapeHtml(meeting.title || '')}</td></tr>
      <tr><th>일시</th><td>${escapeHtml(fmtDateTime(meeting.timeIso))}</td></tr>
      <tr><th>장소</th><td>${escapeHtml(meeting.place || '')}</td></tr>
      <tr><th>안건</th><td>${meeting.agendas.map((a,i)=>`${i+1}. ${escapeHtml(a.title || '')}`).join('<br>') || '-'}</td></tr>
    </table>
    <p class="doc-p">문의: ${escapeHtml(c?.manager || state.settings.managerName || '')}</p>
    <div class="doc-footer">비공개 · 작성관리 담당자: ${escapeHtml(state.settings.managerName || '')} · ${COPYRIGHT}</div>
  </div>`;
}

function buildAttendanceSheet(meeting){
  const c = getCommittee(meeting.committeeId);
  const rows = (meeting.attendees||[]).map((a, idx) => {
    const membership = state.memberships.find(m=>m.id===a.membershipId) || state.memberships.find(m=>m.personId===a.personId && m.committeeId===meeting.committeeId);
    const p = getPerson(a.personId);
    return `<tr><td class="num-cell">${idx+1}</td><td>${escapeHtml(p?.name || '')}</td><td>${escapeHtml(membership?.role || '')}</td><td>${escapeHtml(p?.org || '')}</td><td>${a.present ? '참석' : '불참'}</td><td class="sign-cell"></td></tr>`;
  }).join('');
  return `
  <div class="doc-sheet formal-doc attendance-doc">
    <div class="doc-title"><h1>참석부</h1></div>
    <table class="doc-meta formal-meta">
      <tr><th>위원회</th><td>${escapeHtml(c?.name || '')}</td><th>회의명</th><td>${escapeHtml(meeting.title || '')}</td></tr>
      <tr><th>일시</th><td>${escapeHtml(fmtDateTime(meeting.timeIso))}</td><th>장소</th><td>${escapeHtml(meeting.place || '')}</td></tr>
    </table>
    <table class="sign-table attendance-table"><tr><th style="width:9%">순</th><th style="width:18%">성명</th><th style="width:16%">직위</th><th>소속</th><th style="width:13%">참석여부</th><th style="width:18%">서명</th></tr>${rows || '<tr><td colspan="6">참석자 정보 없음</td></tr>'}</table>
    <p class="doc-p attendance-note">※ 참석자는 본인 서명 또는 날인으로 참석 사실을 확인합니다.</p>
    <div class="doc-footer">비공개 · 작성관리 담당자: ${escapeHtml(state.settings.managerName || '')} · ${COPYRIGHT}</div>
  </div>`;
}
function refreshMeetingMembers(){
  const committeeId = document.getElementById('meetingCommittee').value;
  const tbody = document.getElementById('meetingMembersTable');
  const memberships = state.memberships.filter(m => m.committeeId===committeeId && m.active).sort((a,b)=>(a.role||'').localeCompare(b.role||'','ko') || (getPerson(a.personId)?.name || '').localeCompare(getPerson(b.personId)?.name || '','ko'));
  const currentMeetingId = document.getElementById('meetingId').value;
  const currentMeeting = state.meetings.find(m=>m.id===currentMeetingId);
  tbody.innerHTML = memberships.map(m=>{
    const p = getPerson(m.personId);
    const existing = currentMeeting?.attendees?.find(a=>a.personId===m.personId);
    const checked = existing ? existing.present : true;
    return `<tr><td class="check-cell"><input type="checkbox" class="meeting-att-checkbox" value="${m.personId}" data-membership-id="${m.id}" ${checked ? 'checked' : ''}></td><td>${escapeHtml(p?.name || '')}</td><td>${escapeHtml(m.role || '')}</td><td>${escapeHtml(m.memberKind || '')}</td><td>${escapeHtml([m.startDate,m.endDate].filter(Boolean).map(fmtDateShort).join(' ~ '))}</td></tr>`;
  }).join('') || '<tr><td colspan="5">현재 활동 명단이 없습니다.</td></tr>';
  tbody.querySelectorAll('.meeting-att-checkbox').forEach(chk=>chk.addEventListener('change', updateAttendanceSummary));
  updateAttendanceSummary();
  updateMeetingDocPreview();
}
function updateAttendanceSummary(){
  const rows = [...document.querySelectorAll('.meeting-att-checkbox')];
  const checked = rows.filter(x=>x.checked).length;
  document.getElementById('attendanceSummary').textContent = `참석 ${checked}명 / 대상 ${rows.length}명`;
}
function clearMeetingForm(){ ['meetingId','meetingTitle','meetingRound','meetingPlace','meetingNote'].forEach(id=>document.getElementById(id).value=''); document.getElementById('meetingCommittee').value=''; document.getElementById('meetingDateTime').value = nowLocalInput(); document.getElementById('meetingType').value='회의'; document.getElementById('meetingStatus').value='scheduled'; document.getElementById('agendaArea').innerHTML=''; addAgendaBox(); refreshMeetingMembers(); meetingDocHTML=''; document.getElementById('meetingDocPreview').innerHTML=''; }
function saveMeeting(){
  if (!requireUnlocked()) return;
  const obj = getMeetingFormData();
  if (!obj.committeeId) return alert('위원회를 선택하세요.');
  if (!obj.title) obj.title = `${getCommittee(obj.committeeId)?.name || ''} ${obj.round || ''}`.trim();
  if (!obj.timeIso) return alert('회의 일시를 입력하세요.');
  const idx = state.meetings.findIndex(m=>m.id===obj.id);
  if (idx >= 0) state.meetings[idx] = obj; else state.meetings.push(obj);
  saveSlices('meetings');
  refreshAll();
  document.getElementById('meetingId').value = obj.id;
  updateMeetingDocPreview();
}
function editMeeting(id){
  const m = state.meetings.find(x=>x.id===id); if(!m) return;
  document.getElementById('meetingId').value = m.id;
  document.getElementById('meetingCommittee').value = m.committeeId || '';
  document.getElementById('meetingTitle').value = m.title || '';
  document.getElementById('meetingRound').value = m.round || '';
  document.getElementById('meetingDateTime').value = m.localInput || '';
  document.getElementById('meetingPlace').value = m.place || '';
  document.getElementById('meetingType').value = m.type || '회의';
  document.getElementById('meetingStatus').value = m.status || 'scheduled';
  document.getElementById('meetingNote').value = m.note || '';
  document.getElementById('agendaArea').innerHTML='';
  (m.agendas || []).forEach(addAgendaBox);
  if (!(m.agendas || []).length) addAgendaBox();
  refreshMeetingMembers();
  goTab('meetingTab');
  updateMeetingDocPreview();
}
function deleteMeeting(id){
  if (!requireUnlocked()) return;
  if (!confirm('해당 회의를 삭제할까요?')) return;
  state.meetings = state.meetings.filter(m=>m.id!==id);
  saveSlices('meetings'); refreshAll();
}
function getCurrentMeetingForPreview(){
  const form = getMeetingFormData();
  return form.committeeId ? form : null;
}
function updateMeetingDocPreview(type=currentMeetingDocType){
  currentMeetingDocType = type;
  const meeting = getCurrentMeetingForPreview();
  if (!meeting) { document.getElementById('meetingDocPreview').innerHTML = '<div class="doc-sheet"><p>위원회를 선택하고 회의 정보를 입력하세요.</p></div>'; meetingDocHTML=''; return; }
  if (type === 'minutes') meetingDocHTML = buildMeetingMinutes(meeting);
  else if (type === 'script') meetingDocHTML = buildMeetingScript(meeting);
  else if (type === 'notice') meetingDocHTML = buildMeetingNotice(meeting);
  else meetingDocHTML = buildAttendanceSheet(meeting);
  document.getElementById('meetingDocPreview').innerHTML = meetingDocHTML;
}
function renderMeetings(){
  const filterId = document.getElementById('meetingCommitteeFilter').value;
  const q = document.getElementById('meetingSearch').value;
  const rows = [...state.meetings].filter(m => (!filterId || m.committeeId===filterId)).filter(m => matchKoreanQuery([getCommittee(m.committeeId)?.name,m.title,(m.agendas||[]).map(a=>a.title).join(' ')].join(' '), q)).sort((a,b)=>(b.timeMs||0)-(a.timeMs||0));
  const tbody = document.getElementById('meetingTable');
  tbody.innerHTML = rows.map(m=>`<tr><td>${escapeHtml(fmtDateTime(m.timeIso))}</td><td>${escapeHtml(getCommittee(m.committeeId)?.name || '')}</td><td>${escapeHtml(m.title || '')}</td><td>${escapeHtml(m.type || '')}</td><td>${m.status==='completed' ? '완료' : '예정'}</td><td>${(m.agendas||[]).length}</td><td class="no-print"><div class="toolbar"><button class="btn small" data-edit="${m.id}">불러오기</button><button class="btn small danger" data-del="${m.id}">삭제</button></div></td></tr>`).join('') || '<tr><td colspan="7">회의가 없습니다.</td></tr>';
  tbody.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',()=>editMeeting(btn.dataset.edit)));
  tbody.querySelectorAll('[data-del]').forEach(btn=>btn.addEventListener('click',()=>deleteMeeting(btn.dataset.del)));
}
function bindMeetingEvents(){
  document.getElementById('meetingCommittee').addEventListener('change', refreshMeetingMembers);
  document.getElementById('meetingDateTime').value = nowLocalInput();
  document.getElementById('meetingDateTime').addEventListener('change', ()=>updateMeetingDocPreview());
  ['meetingTitle','meetingRound','meetingPlace','meetingNote','meetingType','meetingStatus'].forEach(id=>document.getElementById(id).addEventListener('input', ()=>updateMeetingDocPreview()));
  document.getElementById('addAgendaBtn').addEventListener('click', ()=>{ addAgendaBox(); updateMeetingDocPreview(); });
  document.getElementById('saveMeetingBtn').addEventListener('click', saveMeeting);
  document.getElementById('clearMeetingBtn').addEventListener('click', clearMeetingForm);
  document.getElementById('makeMinutesBtn').addEventListener('click', ()=>updateMeetingDocPreview('minutes'));
  document.getElementById('makeScriptBtn').addEventListener('click', ()=>updateMeetingDocPreview('script'));
  document.getElementById('makeNoticeBtn').addEventListener('click', ()=>updateMeetingDocPreview('notice'));
  document.getElementById('makeAttendanceBtn').addEventListener('click', ()=>updateMeetingDocPreview('attendance'));
  document.getElementById('meetingCommitteeFilter').addEventListener('change', renderMeetings);
  document.getElementById('meetingSearch').addEventListener('input', renderMeetings);
  document.getElementById('attAllBtn').addEventListener('click', ()=>{ document.querySelectorAll('.meeting-att-checkbox').forEach(chk=>chk.checked=true); updateAttendanceSummary(); updateMeetingDocPreview(); });
  document.getElementById('attChairOnlyBtn').addEventListener('click', ()=>{ document.querySelectorAll('.meeting-att-checkbox').forEach(chk=>chk.checked=false); state.memberships.filter(m=>m.committeeId===document.getElementById('meetingCommittee').value && m.active && /(위원장|간사)/.test(m.role||'')).forEach(m=>{ const chk=document.querySelector(`.meeting-att-checkbox[data-membership-id="${m.id}"]`); if(chk) chk.checked=true; }); updateAttendanceSummary(); updateMeetingDocPreview(); });
  document.getElementById('attClearBtn').addEventListener('click', ()=>{ document.querySelectorAll('.meeting-att-checkbox').forEach(chk=>chk.checked=false); updateAttendanceSummary(); updateMeetingDocPreview(); });
  document.getElementById('printMeetingDocBtn').addEventListener('click', ()=>printHtml(meetingDocHTML || '<div class="doc-sheet"><p>먼저 문서를 생성하세요.</p></div>'));
  document.getElementById('downloadMeetingRtfBtn').addEventListener('click', ()=>downloadRtf('회의문서', meetingDocHTML || '<p>먼저 문서를 생성하세요.</p>'));
  document.getElementById('downloadMeetingDocBtn').addEventListener('click', ()=>downloadDoc('회의문서', meetingDocHTML || '<p>먼저 문서를 생성하세요.</p>'));
}
function clearExpenseForm(){ ['expenseId','expenseAmount','expenseNote'].forEach(id=>document.getElementById(id).value=''); document.getElementById('expenseCommittee').value=''; document.getElementById('expenseMeeting').value=''; document.getElementById('expenseDate').value=today(); document.getElementById('expenseType').value='수당'; document.getElementById('expenseProof').value='있음'; }
function saveExpense(){
  if (!requireUnlocked()) return;
  const obj = {
    id: document.getElementById('expenseId').value || uid('expense'),
    committeeId: document.getElementById('expenseCommittee').value,
    meetingId: document.getElementById('expenseMeeting').value,
    expenseDate: document.getElementById('expenseDate').value || today(),
    type: document.getElementById('expenseType').value,
    amount: Number(document.getElementById('expenseAmount').value || 0),
    proof: document.getElementById('expenseProof').value,
    note: safeText(document.getElementById('expenseNote').value)
  };
  if (!obj.committeeId) return alert('위원회를 선택하세요.');
  const idx = state.expenses.findIndex(e=>e.id===obj.id);
  if (idx >= 0) state.expenses[idx] = obj; else state.expenses.push(obj);
  saveSlices('expenses'); clearExpenseForm(); refreshAll();
}
function editExpense(id){ const e=state.expenses.find(x=>x.id===id); if(!e) return; document.getElementById('expenseId').value=e.id; document.getElementById('expenseCommittee').value=e.committeeId||''; populateSelectors(); document.getElementById('expenseMeeting').value=e.meetingId||''; document.getElementById('expenseDate').value=e.expenseDate||today(); document.getElementById('expenseType').value=e.type||'수당'; document.getElementById('expenseAmount').value=e.amount||0; document.getElementById('expenseProof').value=e.proof||'있음'; document.getElementById('expenseNote').value=e.note||''; goTab('expenseTab'); }
function deleteExpense(id){ if(!requireUnlocked()) return; if(!confirm('지출 내역을 삭제할까요?')) return; state.expenses=state.expenses.filter(e=>e.id!==id); saveSlices('expenses'); refreshAll(); }
function renderExpenses(){
  const filterId = document.getElementById('expenseCommitteeFilter').value;
  const q = document.getElementById('expenseSearch').value;
  const rows = [...state.expenses].filter(e => (!filterId || e.committeeId===filterId)).filter(e => matchKoreanQuery([getCommittee(e.committeeId)?.name,e.note,e.type].join(' '), q)).sort((a,b)=>(b.expenseDate||'').localeCompare(a.expenseDate||''));
  const tbody = document.getElementById('expenseTable');
  tbody.innerHTML = rows.map(e=>`<tr><td>${escapeHtml(fmtDateShort(e.expenseDate))}</td><td>${escapeHtml(getCommittee(e.committeeId)?.name || '')}</td><td>${escapeHtml(e.type)}</td><td>${fmtMoney(e.amount)}</td><td>${escapeHtml(e.proof)}</td><td>${escapeHtml(e.note)}</td><td class="no-print"><div class="toolbar"><button class="btn small" data-edit="${e.id}">수정</button><button class="btn small danger" data-del="${e.id}">삭제</button></div></td></tr>`).join('') || '<tr><td colspan="7">지출 내역이 없습니다.</td></tr>';
  tbody.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',()=>editExpense(btn.dataset.edit)));
  tbody.querySelectorAll('[data-del]').forEach(btn=>btn.addEventListener('click',()=>deleteExpense(btn.dataset.del)));
}
function bindExpenseEvents(){
  document.getElementById('expenseCommittee').addEventListener('change', populateSelectors);
  document.getElementById('saveExpenseBtn').addEventListener('click', saveExpense);
  document.getElementById('clearExpenseBtn').addEventListener('click', clearExpenseForm);
  document.getElementById('expenseCommitteeFilter').addEventListener('change', renderExpenses);
  document.getElementById('expenseSearch').addEventListener('input', renderExpenses);
  document.getElementById('expenseDate').value = today();
}
function buildSummaryMetrics(scopeCommittees){
  const scopeIds = new Set(scopeCommittees.map(c=>c.id));
  const activeMemberships = state.memberships.filter(m=>m.active && scopeIds.has(m.committeeId));
  const women = activeMemberships.filter(m=>getPerson(m.personId)?.gender==='여').length;
  const officers = activeMemberships.filter(m=>normalizeText(getPerson(m.personId)?.org || '').includes('공무원') || m.memberKind==='당연직').length;
  const commissioned = activeMemberships.length - officers;
  const meetingCount = state.meetings.filter(m=>scopeIds.has(m.committeeId) && m.type==='회의').length;
  const writtenCount = state.meetings.filter(m=>scopeIds.has(m.committeeId) && m.type==='서면').length;
  const agendaCount = state.meetings.filter(m=>scopeIds.has(m.committeeId)).reduce((sum,m)=>sum + (m.agendas||[]).length, 0);
  return { activeCommitteeCount: scopeCommittees.length, totalMembers: activeMemberships.length, women, officers, commissioned, meetingCount, writtenCount, agendaCount };
}
function buildSummarySheet(scopeCommittees){
  const m = buildSummaryMetrics(scopeCommittees);
  return [
    ['총괄'], [],
    ['구분','값'],
    ['대상 위원회 수', m.activeCommitteeCount],
    ['현재 활동 위원 수', m.totalMembers],
    ['공무원위원 수', m.officers],
    ['위촉위원 수', m.commissioned],
    ['여성위원 수', m.women],
    ['회의 개최 수', m.meetingCount],
    ['서면 처리 수', m.writtenCount],
    ['처리 안건 수', m.agendaCount],
    [], ['작성관리 담당자', state.settings.managerName || ''], ['저작권', COPYRIGHT]
  ];
}
function buildOpsSheet(scopeCommittees){
  const scopeIds = new Set(scopeCommittees.map(c=>c.id));
  const rows = [['가. 운영실적'],[],['부서','위원회명','유형','1분기','2분기','3분기','4분기','합계','안건 수']];
  scopeCommittees.forEach(c=>{
    ['회의','서면'].forEach(type=>{
      const q = [1,2,3,4].map(n => state.meetings.filter(m=>m.committeeId===c.id && m.type===type && quarterOf(m.timeIso)===n).length);
      const agendaCount = state.meetings.filter(m=>m.committeeId===c.id && m.type===type).reduce((sum,m)=>sum + (m.agendas||[]).length, 0);
      rows.push([c.dept || '', c.name, type, q[0], q[1], q[2], q[3], q.reduce((a,b)=>a+b,0), agendaCount]);
    });
  });
  return rows;
}
function buildAgendaSheet(scopeCommittees){
  const scopeIds = new Set(scopeCommittees.map(c=>c.id));
  const rows = [['나. 처리안건 목록'],[],['부서','위원회명','담당자','회의 개최일자','안건명','회의 결과','비고']];
  state.meetings.filter(m=>scopeIds.has(m.committeeId)).sort((a,b)=>(a.timeMs||0)-(b.timeMs||0)).forEach(m=>{
    const c = getCommittee(m.committeeId);
    (m.agendas || []).forEach(a=> rows.push([c?.dept || '', c?.name || '', c?.manager || '', fmtDateShort(m.timeIso), a.title || '', a.result || '', m.note || '']));
  });
  return rows;
}
function buildBudgetSheet(scopeCommittees){
  const scopeIds = new Set(scopeCommittees.map(c=>c.id));
  const rows = [['다. 예산집행현황'],[],['부서','위원회명','항목','1분기','2분기','3분기','4분기','합계']];
  scopeCommittees.forEach(c=>{
    ['수당','업무추진비','여비','기타'].forEach(type=>{
      const q=[1,2,3,4].map(n=>state.expenses.filter(e=>e.committeeId===c.id && e.type===type && quarterOf(e.expenseDate)===n).reduce((sum,e)=>sum+(Number(e.amount)||0),0));
      rows.push([c.dept || '', c.name, type, ...q, q.reduce((a,b)=>a+b,0)]);
    });
  });
  return rows;
}
function buildRosterSheet(scopeCommittees){
  const rows = [['라. 위원회명단'],[],['번호','부서','상설 여부','위원회명','설치근거','순','직','성명','직업(소속기관명 포함)','성별','임명(위촉)기간','연임단계','구분']];
  scopeCommittees.forEach((c, idx)=>{
    const members = state.memberships.filter(m=>m.committeeId===c.id && m.active).sort((a,b)=>(a.role||'').localeCompare(b.role||'','ko') || (getPerson(a.personId)?.name || '').localeCompare(getPerson(b.personId)?.name || '','ko'));
    members.forEach((m, seq)=>{
      const p=getPerson(m.personId);
      rows.push([idx+1, c.dept || '', c.standing || '', c.name, c.basis || '', seq+1, m.role || '', p?.name || '', p?.org || '', p?.gender || '', [m.startDate,m.endDate].filter(Boolean).map(fmtDateShort).join(' ~ '), m.renewalStage || '', m.memberKind || '']);
    });
    rows.push(['계','','',`${c.name} 소계`,'',members.length,'','','','','','','']);
  });
  return rows;
}
function aoaToHtml(aoa){
  return `<div class="doc-sheet"><table class="sign-table">${aoa.map((row,i)=>`<tr>${row.map(cell=>`<${i<3?'th':'td'}>${cell === null || cell === undefined ? '' : escapeHtml(String(cell))}</${i<3?'th':'td'}>`).join('')}</tr>`).join('')}</table><div class="doc-footer">${COPYRIGHT}</div></div>`;
}
function getScopeCommittees(){
  const scope = document.getElementById('reportScope').value;
  if (!scope || scope === 'all') return [...state.committees].sort((a,b)=>a.name.localeCompare(b.name,'ko'));
  return state.committees.filter(c=>c.id===scope);
}
function buildReportPackage(){
  const committees = getScopeCommittees();
  return {
    '총괄': buildSummarySheet(committees),
    '가. 운영실적': buildOpsSheet(committees),
    '나. 처리안건 목록': buildAgendaSheet(committees),
    '다. 예산집행현황': buildBudgetSheet(committees),
    '라. 위원회명단': buildRosterSheet(committees)
  };
}
function renderReportViewer(){
  if (!isUnlocked && state.settings.initialized) {
    document.getElementById('reportPreview').innerHTML = '<div class="doc-sheet"><p>로그인 후 보고자료를 확인할 수 있습니다.</p></div>';
    return;
  }
  const pack = buildReportPackage();
  const view = document.getElementById('reportViewSelect').value || '총괄';
  document.getElementById('reportPreview').innerHTML = aoaToHtml(pack[view]);
}
function exportWorkbook(sheetNames){
  if (!requireUnlocked()) return;
  if (typeof XLSX === 'undefined' || !XLSX.utils || typeof XLSX.writeFile !== 'function') return alert('엑셀 출력 모듈을 불러오지 못했습니다. vendor/xlsx-local.js 모듈을 확인하세요.');
  const pack = buildReportPackage();
  const wb = XLSX.utils.book_new();
  sheetNames.forEach(name=>{
    const ws = XLSX.utils.aoa_to_sheet(pack[name]);
    ws['!cols'] = (pack[name][2] || pack[name][0] || []).map(()=>({wch:18}));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0,31));
  });
  XLSX.writeFile(wb, `위원회보고자료_${today()}.xlsx`);
}
function bindReportEvents(){
  document.getElementById('reportScope').addEventListener('change', renderReportViewer);
  document.getElementById('reportViewSelect').addEventListener('change', renderReportViewer);
  document.getElementById('exportCurrentReportBtn').addEventListener('click', ()=>exportWorkbook([document.getElementById('reportViewSelect').value || '총괄']));
  document.getElementById('exportAllReportsBtn').addEventListener('click', ()=>exportWorkbook(['총괄','가. 운영실적','나. 처리안건 목록','다. 예산집행현황','라. 위원회명단']));
}
function renderDashboard(){
  const metrics = buildSummaryMetrics(state.committees);
  document.getElementById('metricPanel').innerHTML = [
    ['위원회', metrics.activeCommitteeCount], ['현재 위원', metrics.totalMembers], ['공무원위원', metrics.officers], ['위촉위원', metrics.commissioned], ['처리 안건', metrics.agendaCount]
  ].map(([k,v])=>`<div class="metric"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
  const todayDate = new Date(today());
  const expiring = state.memberships.filter(m=>m.active && m.endDate).map(m=>{
    const d = new Date(m.endDate); const diff = Math.ceil((d - todayDate)/(1000*60*60*24));
    return { m, diff };
  }).filter(x=>x.diff >= 0 && x.diff <= 60).sort((a,b)=>a.diff-b.diff);
  document.getElementById('expiringTable').innerHTML = expiring.map(x=>`<tr><td>${escapeHtml(getCommittee(x.m.committeeId)?.name || '')}</td><td>${escapeHtml(getPerson(x.m.personId)?.name || '')}</td><td>${escapeHtml(x.m.role || '')}</td><td>${escapeHtml(fmtDateShort(x.m.endDate))}</td><td>${x.diff}</td></tr>`).join('') || '<tr><td colspan="5">임기만료 예정자가 없습니다.</td></tr>';
  const audits = [];
  const dupPeople = new Map();
  state.people.forEach(p => {
    const key = `${normalizeText(p.name)}|${normalizeText(p.org)}`;
    dupPeople.set(key, (dupPeople.get(key)||0)+1);
  });
  const duplicateCount = [...dupPeople.values()].filter(v=>v>1).length;
  if (duplicateCount) audits.push(`<p class="danger-text">동일 성명/소속 중복 인물 ${duplicateCount}건</p>`);
  const noChair = state.committees.filter(c=>!state.memberships.some(m=>m.committeeId===c.id && m.active && /위원장/.test(m.role||''))).length;
  if (noChair) audits.push(`<p class="danger-text">위원장 미지정 위원회 ${noChair}건</p>`);
  const noSecretary = state.committees.filter(c=>!state.memberships.some(m=>m.committeeId===c.id && m.active && /간사/.test(m.role||''))).length;
  if (noSecretary) audits.push(`<p class="danger-text">간사 미지정 위원회 ${noSecretary}건</p>`);
  const invalidTerm = state.memberships.filter(m=>m.active && m.endDate && new Date(m.endDate) < todayDate).length;
  if (invalidTerm) audits.push(`<p class="danger-text">임기 종료 후 활동 중 명단 ${invalidTerm}건</p>`);
  const noMeetingThisQuarter = state.committees.filter(c=>!state.meetings.some(m=>m.committeeId===c.id && quarterOf(m.timeIso)===quarterOf(today()))).length;
  audits.push(`<p class="muted">이번 분기 회의 실적 없는 위원회 ${noMeetingThisQuarter}건</p>`);
  if (!audits.length) audits.push('<p class="ok-text">주요 자동 점검 항목 이상 없음</p>');
  document.getElementById('auditPanel').innerHTML = audits.join('');
}
function renderTrash(){
  const tbody = document.getElementById('trashTable');
  tbody.innerHTML = state.trash.map(t=>`<tr><td>${escapeHtml(fmtDateTime(t.deletedAt))}</td><td>${t.committees.length}</td><td>${escapeHtml(t.committees.map(c=>c.name).join(', '))}</td><td class="no-print"><div class="toolbar"><button class="btn small" data-restore="${t.id}">복원</button><button class="btn small danger" data-purge="${t.id}">완전삭제</button></div></td></tr>`).join('') || '<tr><td colspan="4">삭제 보관함이 비어 있습니다.</td></tr>';
  tbody.querySelectorAll('[data-restore]').forEach(btn=>btn.addEventListener('click',()=>restoreTrash(btn.dataset.restore)));
  tbody.querySelectorAll('[data-purge]').forEach(btn=>btn.addEventListener('click',()=>purgeTrash(btn.dataset.purge)));
}
function restoreTrash(id){
  if (!requireUnlocked()) return;
  const idx = state.trash.findIndex(x=>x.id===id); if(idx<0) return;
  const item = state.trash[idx];
  const mergeById = (target, incoming) => { const set = new Set(target.map(x=>x.id)); incoming.forEach(x=>{ if(!set.has(x.id)) target.push(x); }); };
  mergeById(state.committees, item.committees); mergeById(state.memberships, item.memberships); mergeById(state.actions, item.actions); mergeById(state.meetings, item.meetings); mergeById(state.expenses, item.expenses);
  state.trash.splice(idx,1);
  saveSlices('trash','committees','memberships','actions','meetings','expenses'); refreshAll();
}
function purgeTrash(id){ if(!requireUnlocked()) return; if(!confirm('삭제 보관함 항목을 완전히 삭제할까요?')) return; state.trash = state.trash.filter(x=>x.id!==id); saveSlices('trash'); renderTrash(); }
function printHtml(innerHtml){
  if (!requireUnlocked()) return;
  const w = window.open('', '_blank');
  if (!w) return alert('팝업이 차단되었습니다. 팝업 차단을 해제한 뒤 다시 시도하세요.');
  const base = new URL('.', document.baseURI).href;
  w.document.open();
  w.document.write(`<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>${APP_TITLE}</title><link rel="stylesheet" href="${base}css/app.css"><link rel="stylesheet" href="${base}css/print.css"></head><body><div class="print-target">${innerHtml}</div></body></html>`);
  w.document.close();
  w.onload = () => { setTimeout(() => { w.focus(); w.print(); }, 250); };
}
function htmlToPlainText(html){
  const div = document.createElement('div'); div.innerHTML = html; return div.innerText || div.textContent || '';
}
function downloadDoc(baseName, html){
  if (!requireUnlocked()) return;
  const docCss = `.doc-sheet{width:210mm;min-height:297mm;margin:0 auto;padding:18mm 16mm;font-family:'Malgun Gothic',sans-serif;color:#000}.doc-title{text-align:center;margin-bottom:18px}.doc-meta,.sign-table{width:100%;border-collapse:collapse}.doc-meta th,.doc-meta td,.sign-table th,.sign-table td{border:1px solid #000;padding:7px 8px;font-size:11pt}.doc-meta th,.sign-table th{background:#f2f5fa}.doc-p{font-size:11pt;line-height:1.75;white-space:pre-wrap}.doc-footer{text-align:right;color:#555;font-size:9pt;margin-top:24px}`;
  const docHtml = `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>${escapeHtml(baseName)}</title><style>${docCss}</style></head><body>${html}</body></html>`;
  const blob = new Blob([docHtml], {type:'application/msword;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${baseName}_${today()}.doc`;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
function downloadRtf(baseName, html){
  if (!requireUnlocked()) return;
  const text = htmlToPlainText(html);
  const rtf = `{\\rtf1\\ansi\\deff0\n${text.replace(/\\/g,'\\\\').replace(/\{/g,'\\{').replace(/\}/g,'\\}').replace(/\n/g,'\\par\n')}}`;
  const blob = new Blob([rtf], {type:'application/rtf'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${baseName}_${today()}.rtf`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
async function importCommitteeWorkbookFromInput(e){
  if (!requireUnlocked()) return;
  const file = e.target.files[0]; if (!file) return;
  try { await importCommitteeWorkbook(file); }
  catch(err){ console.error(err); alert(`엑셀 업로드 중 오류가 발생했습니다.\n${err.message || err}`); }
  finally { e.target.value = ''; }
}

function compactHeaderText(v){ return safeText(v).replace(/\s+/g,''); }
function compactHeaderForMap(v){ return compactHeaderText(v).replace(/[()（）·ㆍ.]/g,''); }
function expandMergedSheet(sheet){
  const ref = sheet['!ref']; if (!ref) return [];
  const range = XLSX.utils.decode_range(ref);
  const matrix = [];
  for (let r=range.s.r; r<=range.e.r; r++) {
    const row=[];
    for (let c=range.s.c; c<=range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({r,c})];
      row.push(cell ? (cell.w ?? cell.v ?? '') : '');
    }
    matrix.push(row);
  }
  (sheet['!merges'] || []).forEach(m => {
    const value = matrix[m.s.r-range.s.r]?.[m.s.c-range.s.c] ?? '';
    for (let r=m.s.r; r<=m.e.r; r++) {
      for (let c=m.s.c; c<=m.e.c; c++) {
        if (matrix[r-range.s.r]) matrix[r-range.s.r][c-range.s.c] = value;
      }
    }
  });
  return matrix;
}
function rowCompact(row){ return (row || []).map(compactHeaderText).join('|'); }
function sheetScore(matrix){
  const sample = matrix.slice(0, 18).flat().map(compactHeaderText).join('|');
  let score = 0;
  ['위원회명','성명','임명','위촉','기간','설치근거','성별'].forEach(k => { if(sample.includes(k)) score += 2; });
  if (sample.includes('위원회명(구성시기)')) score += 5;
  if (sample.includes('라.위원회명단') || sample.includes('위원회명단')) score += 3;
  return score;
}
function findRosterSheet(workbook){
  let best = null;
  for (const name of workbook.SheetNames) {
    const matrix = expandMergedSheet(workbook.Sheets[name]);
    const score = sheetScore(matrix) + (name.includes('위원회명단') || name.includes('명단') ? 4 : 0);
    if (!best || score > best.score) best = { name, matrix, score };
  }
  if (!best || best.score < 6) throw new Error('위원회명단 시트를 찾지 못했습니다. 시트명 또는 헤더에 위원회명/성명/임명(위촉)기간이 있는지 확인하세요.');
  return best;
}
function getHeaderMap(matrix){
  const maxRows = Math.min(18, matrix.length);
  const maxCols = Math.max(...matrix.slice(0, maxRows).map(r=>r.length), 0);
  let best = { score: -1, headerStart: 0, headerEnd: 0, map: {} };
  const candidates = [
    ['dept', /부서|소관/],
    ['standing', /상설/],
    ['committee', /위원회명/],
    ['basis', /설치근거|근거/],
    ['seq', /순번/],
    ['role', /^직$|직위|역할/],
    ['personName', /성명/],
    ['org', /직업|소속기관|소속/],
    ['gender', /성별/],
    ['term', /임명.*위촉.*기간|위촉기간|임기|기간/],
    ['renewNew', /신규위촉|신규/],
    ['renew1', /1회차.*재위촉|1회.*재위촉|1회차/],
    ['renew2', /2회차.*재위촉|2회.*재위촉|2회차/],
    ['officer', /공무원위원|교육감소속공무원|공무원/],
    ['commissioned', /위촉위원/]
  ];
  for (let s=0; s<maxRows; s++) {
    for (let e=s; e<Math.min(maxRows, s+4); e++) {
      const map = {};
      for (let c=0; c<maxCols; c++) {
        const joined = [];
        for (let r=s; r<=e; r++) joined.push(matrix[r]?.[c] ?? '');
        const h = compactHeaderForMap(joined.join(' '));
        if (!h) continue;
        for (const [key, re] of candidates) {
          if (map[key] == null && re.test(h)) map[key] = c;
        }
      }
      let score = 0;
      ['committee','personName','term','role','org','gender'].forEach(k => { if(map[k] != null) score += 4; });
      ['dept','standing','basis','renewNew','renew1','renew2','officer','commissioned'].forEach(k => { if(map[k] != null) score += 1; });
      if (score > best.score) best = { score, headerStart:s, headerEnd:e, map };
    }
  }
  if (best.score < 12) {
    // 원본 제출 서식의 대표 위치에 대한 최후 fallback
    best = { score: 12, headerStart: 3, headerEnd: 5, map: { dept:1, standing:2, committee:3, basis:4, seq:5, role:6, personName:7, org:8, gender:9, term:10, renewNew:11, renew1:12, renew2:13, officer:14, commissioned:15 } };
  }
  return best;
}
function findDataStart(matrix, headerInfo){
  const start = Math.min(matrix.length, (headerInfo.headerEnd ?? 5) + 1);
  for (let i=start; i<Math.min(matrix.length, start+8); i++) {
    const row = rowCompact(matrix[i]);
    if (row && !/(번호|위원회명|성명|임명|위촉기간)/.test(row)) return i;
  }
  return start;
}
function cell(row, col){ return col == null ? '' : safeText(row[col]); }
function isSubtotalRow(row){
  const joined = row.map(safeText).join(' ');
  const first = safeText(row[0]);
  return /^○/.test(first) || /^계$|^소계$/.test(first) || /법정위원회|비법정위원회|합계|소계/.test(joined);
}
function cleanCommitteeName(v){
  return safeText(v).replace(/\([^)]*구성시기[^)]*\)/g,'').replace(/\s*구성시기\s*[:：]?\s*.*/,'').trim();
}
function findCommitteeByName(name){ const key=normalizeText(name); return state.committees.find(c=>normalizeText(c.name)===key); }
function findPersonByIdentity(name, org){
  const k1=normalizeText(name), k2=normalizeText(org);
  return state.people.find(p=>normalizeText(p.name)===k1 && (k2 ? normalizeText(p.org)===k2 : true));
}
function inferMemberKind(row, map, org){
  const officerCell = cell(row, map.officer);
  const commissionedCell = cell(row, map.commissioned);
  const orgText = safeText(org);
  if (officerCell && !commissionedCell) return '당연직';
  if (commissionedCell) return '위촉직';
  if (/교육청|교육지원청|공무원|장학|주무관|교육장/.test(orgText)) return '당연직';
  return '위촉직';
}
function analyzeCommitteeWorkbook(fileOrWorkbook, maybeWorkbook){
  const workbook = maybeWorkbook || fileOrWorkbook;
  const sheetInfo = findRosterSheet(workbook);
  const { name, matrix } = sheetInfo;
  const headerInfo = getHeaderMap(matrix);
  const start = findDataStart(matrix, headerInfo);
  const map = headerInfo.map;
  let last = {};
  const rows = [];
  const warnings = [];
  for (let i=start; i<matrix.length; i++) {
    const row = (matrix[i] || []).map(v=>safeText(v));
    if (!row.some(Boolean)) continue;
    if (isSubtotalRow(row)) continue;
    const committeeRaw = cell(row, map.committee) || last.committeeName;
    const committeeName = cleanCommitteeName(committeeRaw);
    const personName = cell(row, map.personName);
    if (cell(row, map.dept)) last.dept = cell(row, map.dept);
    if (cell(row, map.standing)) last.standing = cell(row, map.standing);
    if (committeeName) last.committeeName = committeeName;
    if (cell(row, map.basis)) last.basis = cell(row, map.basis);
    if (!committeeName && personName) warnings.push(`${i+1}행: 위원회명을 찾지 못해 제외`);
    if (committeeName && !personName) continue;
    if (!committeeName || !personName) continue;
    rows.push({
      rowNo: i+1,
      dept: cell(row, map.dept) || last.dept || '',
      standing: cell(row, map.standing) || last.standing || '상설',
      committeeName,
      basis: cell(row, map.basis) || last.basis || '',
      role: cell(row, map.role),
      personName,
      org: cell(row, map.org),
      gender: cell(row, map.gender),
      term: cell(row, map.term),
      renewalStage: cell(row, map.renew2) ? '2회차 재위촉' : cell(row, map.renew1) ? '1회차 재위촉' : cell(row, map.renewNew) ? '신규위촉' : '',
      memberKind: inferMemberKind(row, map, cell(row, map.org))
    });
  }
  const committeeCount = new Set(rows.map(r=>normalizeText(r.committeeName))).size;
  const personCount = rows.length;
  if (!rows.length) warnings.push('실제 위원 행을 찾지 못했습니다. 헤더/시트 구조를 확인하세요.');
  return { sheetName:name, headerInfo, startRow:start+1, map, rows, committeeCount, personCount, warnings, matrixRows:matrix.length };
}
async function readWorkbookFromFile(file){
  const name = safeText(file?.name || '').toLowerCase();
  if (/\.xls$/.test(name) && !/\.xlsx$/.test(name)) {
    throw new Error('구형 .xls 파일은 오프라인 PWA에서 직접 읽을 수 없습니다. 엑셀에서 .xlsx로 다시 저장한 뒤 업로드하세요.');
  }
  if (typeof XLSX === 'undefined') {
    throw new Error('엑셀 모듈을 불러오지 못했습니다. vendor/xlsx-local.js 파일과 서비스워커 캐시를 확인하세요.');
  }
  const buf = await file.arrayBuffer();
  if (typeof XLSX.readAsync === 'function') return await XLSX.readAsync(buf, { type:'array', cellDates:false });
  if (typeof XLSX.read === 'function') return XLSX.read(buf, { type:'array', cellDates:false });
  throw new Error('현재 엑셀 모듈은 업로드 읽기를 지원하지 않습니다.');
}
function renderImportDiagnosis(analysis){
  const mapRows = Object.entries(analysis.map).map(([k,v])=>`<tr><td>${escapeHtml(k)}</td><td>${v+1}</td></tr>`).join('');
  const sampleRows = analysis.rows.slice(0,8).map(r=>`<tr><td>${r.rowNo}</td><td>${escapeHtml(r.committeeName)}</td><td>${escapeHtml(r.personName)}</td><td>${escapeHtml(r.role)}</td><td>${escapeHtml(r.term)}</td></tr>`).join('');
  document.getElementById('importDiagnosisResult').innerHTML = `
    <div class="notice ok">진단 완료: ${escapeHtml(analysis.sheetName)} / 위원회 ${analysis.committeeCount}개 / 위원 행 ${analysis.personCount}건</div>
    ${analysis.warnings.length ? `<div class="notice warn">${analysis.warnings.map(escapeHtml).join('<br>')}</div>` : ''}
    <h4>인식된 열</h4><table><tbody>${mapRows}</tbody></table>
    <h4>샘플 행</h4><table><thead><tr><th>행</th><th>위원회</th><th>성명</th><th>직</th><th>기간</th></tr></thead><tbody>${sampleRows || '<tr><td colspan="5">샘플 없음</td></tr>'}</tbody></table>
  `;
}
async function diagnoseCommitteeWorkbookFromInput(e){
  if (!requireUnlocked()) return;
  const file = e.target.files[0];
  if (!file) return;
  try {
    const workbook = await readWorkbookFromFile(file);
    const analysis = analyzeCommitteeWorkbook(workbook);
    renderImportDiagnosis(analysis);
    goTab('maintenanceTab');
  } catch(err) {
    console.error(err);
    const box = document.getElementById('importDiagnosisResult');
    if (box) {
      box.innerHTML = `<div class="notice bad">사전진단 실패: ${escapeHtml(err.message || err)}</div>`;
    }
    goTab('maintenanceTab');
  } finally {
    e.target.value = '';
  }
}

async function importCommitteeWorkbook(file){
  const workbook = await readWorkbookFromFile(file);
  const analysis = analyzeCommitteeWorkbook(workbook);
  let importedCommittees = 0, importedPeople = 0, importedMemberships = 0, updatedMemberships = 0;
  analysis.rows.forEach(r => {
    let committee = findCommitteeByName(r.committeeName);
    if (!committee) {
      committee = { id: uid('committee'), name: r.committeeName, dept: r.dept, manager:'', standing: r.standing || '상설', type:'법정', basis: r.basis, note:'' };
      state.committees.push(committee); importedCommittees++;
    } else {
      committee.dept = r.dept || committee.dept || '';
      committee.standing = r.standing || committee.standing || '상설';
      committee.basis = r.basis || committee.basis || '';
      committee.updatedAt = nowIso();
    }
    let person = findPersonByIdentity(r.personName, r.org);
    if (!person) {
      person = { id: uid('person'), name: r.personName, gender: r.gender, phone:'', org: r.org };
      state.people.push(person); importedPeople++;
    } else {
      person.name = r.personName || person.name;
      person.gender = r.gender || person.gender;
      person.org = r.org || person.org;
      person.updatedAt = nowIso();
    }
    const { startDate, endDate } = parseTermRange(r.term);
    let membership = activeMembershipFor(committee.id, person.id);
    if (!membership) {
      membership = { id: uid('membership'), committeeId: committee.id, personId: person.id, role: r.role, memberKind: r.memberKind, startDate, endDate, renewalStage: r.renewalStage, active:true, createdAt: nowIso(), updatedAt: nowIso() };
      state.memberships.push(membership); importedMemberships++;
    } else {
      membership.role = r.role || membership.role;
      membership.memberKind = r.memberKind || membership.memberKind;
      membership.startDate = startDate || membership.startDate;
      membership.endDate = endDate || membership.endDate;
      membership.renewalStage = r.renewalStage || membership.renewalStage;
      membership.active = true;
      membership.updatedAt = nowIso();
      updatedMemberships++;
    }
  });
  saveSlices('committees','people','memberships');
  refreshAll();
  const warn = analysis.warnings.length ? `\n\n주의:\n${analysis.warnings.slice(0,6).join('\n')}` : '';
  alert(`명단 업로드 완료\n시트: ${analysis.sheetName}\n위원회 ${importedCommittees}건 신규\n위원 ${importedPeople}건 신규\n현재 명단 ${importedMemberships}건 신규 / ${updatedMemberships}건 갱신${warn}`);
  renderImportDiagnosis(analysis);
}
function downloadBackup(){
  if (!requireUnlocked()) return;
  const payload = { exportedAt: nowIso(), state };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `교육지원청용회의위원회관리프로그램_백업_${today()}.json`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
function restoreBackupFromFile(file){
  if (!requireUnlocked()) return;
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const parsed = JSON.parse(e.target.result);
      state = parsed.state ? Object.assign(structuredClone(EMPTY_STATE), parsed.state) : Object.assign(structuredClone(EMPTY_STATE), parsed);
      ensureState();
      Object.keys(EMPTY_STATE).forEach(k => localStorage.setItem(DB_KEYS[k], JSON.stringify(state[k])));
      refreshAll(); updateSecurityUI();
      alert('백업 복원 완료');
    } catch(err){
      console.error(err); alert('백업 복원 중 오류가 발생했습니다.');
    }
  };
  reader.readAsText(file, 'utf-8');
}

function calcStorageBytes(){
  return Object.values(DB_KEYS).reduce((sum,key)=>sum + (localStorage.getItem(key)?.length || 0), 0);
}
function validateState(){
  const issues = [];
  const committeeIds = new Set(state.committees.map(c=>c.id));
  const personIds = new Set(state.people.map(p=>p.id));
  const membershipIds = new Set(state.memberships.map(m=>m.id));
  state.committees.forEach(c => {
    if (!c.id) issues.push({level:'bad', text:`위원회 ID 없음: ${c.name || '(이름 없음)'}`});
    if (!safeText(c.name)) issues.push({level:'bad', text:`위원회명 공백: ${c.id || '(ID 없음)'}`});
  });
  state.people.forEach(p => {
    if (!p.id) issues.push({level:'bad', text:`위원 ID 없음: ${p.name || '(이름 없음)'}`});
    if (!safeText(p.name)) issues.push({level:'bad', text:`위원 성명 공백: ${p.id || '(ID 없음)'}`});
  });
  state.memberships.forEach(m => {
    if (!committeeIds.has(m.committeeId)) issues.push({level:'bad', text:`명단 연결 오류: 삭제/없는 위원회 참조(${m.id})`});
    if (!personIds.has(m.personId)) issues.push({level:'bad', text:`명단 연결 오류: 삭제/없는 위원 참조(${m.id})`});
    if (m.active && m.endDate && new Date(m.endDate) < new Date(today())) issues.push({level:'warn', text:`임기 종료 후 활동 중: ${getCommittee(m.committeeId)?.name || ''} / ${getPerson(m.personId)?.name || ''} / ${m.endDate}`});
  });
  state.meetings.forEach(m => {
    if (!committeeIds.has(m.committeeId)) issues.push({level:'bad', text:`회의 연결 오류: 삭제/없는 위원회 참조(${m.title || m.id})`});
    (m.attendees || []).forEach(a => {
      if (a.personId && !personIds.has(a.personId)) issues.push({level:'warn', text:`회의 참석자 연결 오류: 없는 위원(${m.title || m.id})`});
      if (a.membershipId && !membershipIds.has(a.membershipId)) issues.push({level:'warn', text:`회의 참석명단 연결 오류: 없는 명단ID(${m.title || m.id})`});
    });
  });
  state.expenses.forEach(e => {
    if (!committeeIds.has(e.committeeId)) issues.push({level:'bad', text:`지출 연결 오류: 삭제/없는 위원회 참조(${e.id})`});
  });
  const seenPeople = new Map();
  state.people.forEach(p => {
    const key = normalizeText(p.name) + '|' + normalizeText(p.org);
    if (key !== '|' && seenPeople.has(key)) issues.push({level:'warn', text:`중복 가능 위원: ${p.name} / ${p.org || ''}`});
    seenPeople.set(key, p.id);
  });
  const seenMembership = new Set();
  state.memberships.filter(m=>m.active).forEach(m => {
    const key = `${m.committeeId}|${m.personId}`;
    if (seenMembership.has(key)) issues.push({level:'warn', text:`동일 위원의 활성 명단 중복: ${getCommittee(m.committeeId)?.name || ''} / ${getPerson(m.personId)?.name || ''}`});
    seenMembership.add(key);
  });
  return issues;
}
function renderValidationResult(){
  const issues = validateState();
  const summary = issues.reduce((acc,x)=>{ acc[x.level]=(acc[x.level]||0)+1; return acc; }, {});
  const rows = issues.map((x,i)=>`<tr><td>${i+1}</td><td>${x.level==='bad'?'오류':'주의'}</td><td>${escapeHtml(x.text)}</td></tr>`).join('');
  document.getElementById('validationResult').innerHTML = `
    <div class="notice ${issues.some(x=>x.level==='bad')?'bad':issues.length?'warn':'ok'}">
      점검 결과: 오류 ${summary.bad || 0}건, 주의 ${summary.warn || 0}건
    </div>
    <table><thead><tr><th>No</th><th>구분</th><th>내용</th></tr></thead><tbody>${rows || '<tr><td colspan="3">발견된 오류가 없습니다.</td></tr>'}</tbody></table>
  `;
}
function autoRepairState(){
  if (!requireUnlocked()) return;
  if (!confirm('자동 정비를 실행할까요? 실행 전 백업을 권장합니다.')) return;
  const before = {
    memberships: state.memberships.length,
    meetings: state.meetings.length,
    expenses: state.expenses.length
  };
  // ID 보강과 문자열 정리는 참조 ID 집합 생성 전에 수행해야 한다.
  state.committees.forEach(c => {
    c.id = c.id || uid('committee');
    c.name = safeText(c.name);
    c.dept = safeText(c.dept);
    c.manager = safeText(c.manager);
    c.basis = safeText(c.basis);
  });
  state.people.forEach(p => {
    p.id = p.id || uid('person');
    p.name = safeText(p.name);
    p.org = safeText(p.org);
    p.gender = safeText(p.gender);
    p.phone = safeText(p.phone);
  });
  const committeeIds = new Set(state.committees.map(c=>c.id));
  const personIds = new Set(state.people.map(p=>p.id));

  state.memberships = state.memberships.filter(m => committeeIds.has(m.committeeId) && personIds.has(m.personId));
  const activeSeen = new Set();
  state.memberships.forEach(m => {
    m.id = m.id || uid('membership');
    const key = `${m.committeeId}|${m.personId}`;
    if (m.active && activeSeen.has(key)) m.active = false;
    if (m.active) activeSeen.add(key);
  });
  const membershipIds = new Set(state.memberships.map(m=>m.id));

  state.meetings = state.meetings.filter(m => committeeIds.has(m.committeeId));
  state.meetings.forEach(m => {
    m.id = m.id || uid('meeting');
    const parsed = parseDateTimeLocal(m.localInput || m.timeLocal || m.timeIso || m.dateTime || '');
    if (!m.timeIso && parsed.iso) m.timeIso = parsed.iso;
    if (m.timeMs == null && parsed.timeMs != null) m.timeMs = parsed.timeMs;
    m.attendees = (m.attendees || []).filter(a => {
      if (a.personId && !personIds.has(a.personId)) return false;
      if (a.membershipId && !membershipIds.has(a.membershipId)) a.membershipId = '';
      return true;
    });
  });
  state.expenses = state.expenses.filter(e => committeeIds.has(e.committeeId));
  state.expenses.forEach(e => { e.id = e.id || uid('expense'); e.amount = Number(e.amount || 0); });
  saveSlices('committees','people','memberships','meetings','expenses');
  refreshAll();
  renderValidationResult();
  const after = { memberships: state.memberships.length, meetings: state.meetings.length, expenses: state.expenses.length };
  alert(`자동 정비 완료\n명단: ${before.memberships} → ${after.memberships}\n회의: ${before.meetings} → ${after.meetings}\n지출: ${before.expenses} → ${after.expenses}`);
}
function renderMaintenanceStatus(){
  const panel = document.getElementById('maintenanceStatus');
  if (!panel) return;
  const bytes = calcStorageBytes();
  let xlsxState = '로드 실패/차단';
  if (typeof XLSX !== 'undefined') {
    if (XLSX.__localReader && typeof XLSX.readAsync === 'function') xlsxState = '로컬 XLSX 업로드·출력 모듈 로드됨';
    else if (typeof XLSX.read === 'function') xlsxState = '전체 모듈 로드됨';
    else if (XLSX.__lite) xlsxState = '간이 출력 모듈 로드됨';
    else xlsxState = '제한 모듈 로드됨';
  }
  const issueCount = validateState().length;
  panel.innerHTML = [
    ['저장 데이터', `${(bytes/1024).toFixed(1)} KB`],
    ['엑셀 모듈', xlsxState],
    ['점검 필요 항목', `${issueCount}건`],
    ['저장 구조', '분리 저장']
  ].map(([k,v])=>`<div class="metric"><div class="k">${escapeHtml(k)}</div><div class="v">${escapeHtml(v)}</div></div>`).join('');
}

function runSystemSelfTest(){
  if (!requireUnlocked()) return;
  const checks = [];
  const add = (name, ok, detail='') => checks.push({name, ok: !!ok, detail});
  try {
    localStorage.setItem('__edu_committee_selftest__', 'ok');
    add('localStorage 저장/삭제', localStorage.getItem('__edu_committee_selftest__') === 'ok', '브라우저 저장소 접근 확인');
    localStorage.removeItem('__edu_committee_selftest__');
  } catch(err) { add('localStorage 저장/삭제', false, err.message || String(err)); }
  add('암호 해시 모듈', !!(window.crypto && crypto.subtle && TextEncoder), '로그인 암호 해시 사용 가능 여부');
  add('PWA 서비스워커 API', 'serviceWorker' in navigator, 'GitHub Pages HTTPS 배포 시 등록 가능');
  add('Cache API', 'caches' in window, '오프라인 캐시 사용 가능 여부');
  add('엑셀 로컬 모듈', typeof XLSX !== 'undefined' && !!XLSX.utils && typeof XLSX.writeFile === 'function', '보고자료 엑셀 출력 모듈');
  add('엑셀 업로드 리더', typeof XLSX !== 'undefined' && typeof XLSX.readAsync === 'function', 'xlsx 명단 업로드 읽기 모듈');
  add('날짜 파싱: 하이픈', parseDateFlexible('2026-01-02') === '2026-01-02', parseDateFlexible('2026-01-02'));
  const term = parseTermRange('2026-01-01 ~ 2027-12-31');
  add('임기 범위 파싱', term.startDate === '2026-01-01' && term.endDate === '2027-12-31', `${term.startDate} ~ ${term.endDate}`);
  const requiredIds = ['loginOverlay','tabButtons','committeeTable','peopleTable','membershipTable','meetingDocPreview','reportPreview','validationResult','maintenanceStatus'];
  const missing = requiredIds.filter(id => !document.getElementById(id));
  add('핵심 화면 요소', missing.length === 0, missing.length ? missing.join(', ') : '필수 DOM 요소 확인');
  const badCount = checks.filter(x=>!x.ok).length;
  const rows = checks.map((x,i)=>`<tr><td>${i+1}</td><td>${escapeHtml(x.name)}</td><td>${x.ok ? '정상' : '점검필요'}</td><td>${escapeHtml(x.detail)}</td></tr>`).join('');
  document.getElementById('validationResult').innerHTML = `
    <div class="notice ${badCount ? 'warn' : 'ok'}">시스템 자가점검 결과: ${checks.length - badCount}개 정상 / ${badCount}개 점검 필요</div>
    <table><thead><tr><th>No</th><th>항목</th><th>결과</th><th>비고</th></tr></thead><tbody>${rows}</tbody></table>
  `;
}

function bindMaintenanceEvents(){
  const run = document.getElementById('runValidationBtn');
  if (!run) return;
  run.addEventListener('click', renderValidationResult);
  const selfTestBtn = document.getElementById('runSelfTestBtn');
  if (selfTestBtn) selfTestBtn.addEventListener('click', runSystemSelfTest);
  const autoRepairBtn = document.getElementById('autoRepairBtn');
  if (autoRepairBtn) autoRepairBtn.addEventListener('click', autoRepairState);
  const refreshMaintenanceBtn = document.getElementById('refreshMaintenanceBtn');
  if (refreshMaintenanceBtn) refreshMaintenanceBtn.addEventListener('click', ()=>{ renderMaintenanceStatus(); renderValidationResult(); });
  const diagnoseImportBtn = document.getElementById('diagnoseImportBtn');
  if (diagnoseImportBtn) diagnoseImportBtn.addEventListener('click', ()=>{ if(!requireUnlocked()) return; document.getElementById('diagnoseImportInput').click(); });
  const diagnoseImportInput = document.getElementById('diagnoseImportInput');
  if (diagnoseImportInput) diagnoseImportInput.addEventListener('change', diagnoseCommitteeWorkbookFromInput);
}

function refreshAll(){
  updateSecurityUI();
  if (!isUnlocked && state.settings.initialized) return;
  populateSelectors();
  renderDashboard(); renderCommittees(); renderPeople(); renderMembershipsAndActions(); renderMeetings(); renderExpenses(); renderReportViewer(); renderTrash(); renderMaintenanceStatus(); updateSecurityUI();
}
function bindCommonEvents(){
  document.getElementById('backupBtn').addEventListener('click', downloadBackup);
  document.getElementById('restoreBtn').addEventListener('click', ()=>{ if(!requireUnlocked()) return; document.getElementById('restoreInput').click(); });
  document.getElementById('restoreInput').addEventListener('change', e=>{ const f=e.target.files[0]; if(f) restoreBackupFromFile(f); e.target.value=''; });
  document.getElementById('resetBtn').addEventListener('click', ()=>{ if(!requireUnlocked()) return; if(confirm('모든 데이터를 초기화할까요?')) { getAllAppStorageKeys().forEach(k=>localStorage.removeItem(k)); location.reload(); } });
}
function init(){
  buildTabs();
  loadAllState();
  ensureDefaultLoginSettings();
  bindSecurity(); bindCommonEvents(); bindCommitteeEvents(); bindPeopleEvents(); bindActionEvents(); bindMeetingEvents(); bindExpenseEvents(); bindReportEvents(); bindMaintenanceEvents();
  clearActionForm(); clearExpenseForm(); clearMeetingForm();
  document.getElementById('committeeSearch').value=''; document.getElementById('personSearch').value=''; document.getElementById('actionSearch').value=''; document.getElementById('meetingSearch').value=''; document.getElementById('expenseSearch').value='';
  updateSecurityUI();
  refreshAll();
  if (!state.settings.initialized) openLoginOverlay('setup'); else openLoginOverlay('login');
}
function showFatalError(err){
  console.error(err);
  const message = escapeHtml(err && (err.message || String(err)) || '알 수 없는 오류');
  const target = document.querySelector('.app') || document.body;
  target.insertAdjacentHTML('afterbegin', `<div class="card"><h3>초기 실행 오류</h3><p class="danger-text">앱을 시작하는 중 오류가 발생했습니다.</p><p class="help">${message}</p><p class="help">브라우저 캐시/서비스워커를 삭제하거나, 최신 v13.5 파일이 모두 업로드되었는지 확인하세요. 기존 GitHub Pages 캐시가 남아 있으면 강력 새로고침(Ctrl+F5) 후 다시 접속하세요.</p></div>`);
}
window.addEventListener('error', event => showFatalError(event.error || event.message));
window.addEventListener('unhandledrejection', event => showFatalError(event.reason || event));
window.addEventListener('load', () => { try { init(); } catch(err) { showFatalError(err); } });
