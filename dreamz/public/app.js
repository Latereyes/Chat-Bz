// Dreamz: interfaccia (una pagina sola, viste scelte dall'indirizzo dopo #)
const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LEVELS = { soft: 'Romantica', hot: 'Sensuale', explicit: 'Esplicita' };
const ORDER = ['soft', 'hot', 'explicit'];
const PHOTO_LV = { neutral: 'Normale', sensual: 'Sensuale', explicit: 'Esplicita' };
const RELATIONS = { sconosciuti: 'Sconosciuti', conoscenti: 'Conoscenti', amici: 'Amici', coppia: 'Coppia' };
let me = null;
let meta = null;

// ---- Chiamate al server ----
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'auth_required') { me = null; showLogin(); throw new Error('Accesso richiesto'); }
  if (!res.ok) throw new Error(data.error || `Errore ${res.status}`);
  return data;
}

/** Risposta a righe JSON (testo che arriva man mano). Restituisce una funzione per fermarla. */
function stream(path, body, onEvent) {
  const ctrl = new AbortController();
  const done = (async () => {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: ctrl.signal });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `Errore ${res.status}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) onEvent(JSON.parse(line));
      }
    }
  })();
  return { stop: () => ctrl.abort(), done: done.catch((e) => { if (e.name !== 'AbortError') throw e; }) };
}

function toast(text, { error = false } = {}) {
  const t = $('#toast');
  t.textContent = text;
  t.className = `toast${error ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, error ? 5000 : 2800);
}
const fail = (e) => toast(e.message, { error: true });

const md = (text) => DOMPurify.sanitize(marked.parse(String(text || ''), { breaks: true }));

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'ora';
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h fa`;
  const d = Math.round(h / 24);
  return d === 1 ? 'ieri' : `${d} giorni fa`;
}

// Foto del personaggio, o un segnaposto con l'iniziale (Dreamz per ora non genera immagini)
const GRADS = [['#5b2a86', '#ff5c9a'], ['#1f3b73', '#9b5cff'], ['#6b2140', '#f0884a'], ['#123c4a', '#3fb6a8'], ['#3d1f5c', '#e26da6']];
function pic(c) {
  if (c?.avatarUrl) return `<img src="${esc(c.avatarUrl)}" alt="" loading="lazy">`;
  const n = [...String(c?.name || '?')].reduce((a, ch) => a + ch.charCodeAt(0), 0);
  const [a, b] = GRADS[n % GRADS.length];
  return `<div class="ph" style="background:linear-gradient(135deg,${a},${b})">${esc([...String(c?.name || '?')][0])}</div>`;
}
const coverStyle = (s) => `background:linear-gradient(135deg,${s.cover?.colors?.[0] || '#3a1f4d'},${s.cover?.colors?.[1] || '#d05a8c'})`;
const levelBadge = (l) => `<span class="badge ${l}">${LEVELS[l] || l}</span>`;

function setTab(tab) {
  document.querySelectorAll('.tabs a, .bottom-nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  document.body.classList.toggle('in-story', tab === 'story');
}

function openModal(html) {
  const m = $('#modal');
  m.innerHTML = `<div class="dialog">${html}</div>`;
  m.hidden = false;
  m.onclick = (e) => { if (e.target === m || e.target.closest('[data-close]')) closeModal(); };
  return m.firstElementChild;
}
function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

// ---- Accesso ----
function showLogin() {
  $('#top').hidden = true;
  $('#bottom').hidden = true;
  setTab('');
  view.innerHTML = `
    <form class="login" id="login">
      <span class="logo">🌙 Dreamz</span>
      <p>Entra con il tuo account di ChatBz</p>
      <label class="field"><span>Nome utente</span><input type="text" name="username" autocomplete="username" required autofocus></label>
      <label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
      <button class="btn primary">Entra</button>
      <div class="err" id="login-err"></div>
    </form>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('/api/auth/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
      me = r.user;
      start();
    } catch (err) { $('#login-err').textContent = err.message; }
  };
}

// ---- Esplora: galleria dei personaggi ----
const skeleton = (n, cls) => Array.from({ length: n }, () => `<div class="${cls} skel"></div>`).join('');

async function explore() {
  setTab('explore');
  const hello = me?.profile?.name ? `Ciao ${esc(me.profile.name)}` : 'Ciao';
  view.innerHTML = `<header class="page-head"><h1>${hello}, con chi vuoi sognare stanotte?</h1><p class="sub">Scegli un personaggio, poi lo scenario in cui vivere la storia.</p></header>
    <section id="resume"></section>
    <div class="toolbar"><input type="search" id="q" placeholder="🔍  Cerca un nome…"><div class="chips scroll" id="filters"></div></div>
    <div class="grid" id="grid">${skeleton(8, 'card')}</div>`;
  const [list, stories] = await Promise.all([api('/api/characters'), api('/api/stories').catch(() => [])]);
  if (stories.length) {
    $('#resume').innerHTML = `<h2>Riprendi una storia</h2><div class="strip">${stories.slice(0, 8).map((s) => `
      <a class="resume" href="#/s/${esc(s.id)}">
        <div class="av">${pic(s.character)}<span class="emo">${esc(s.scenario.cover?.emoji || '✨')}</span></div>
        <div class="txt"><b>${esc(s.character.name)}</b><span>${esc(s.scenario.title)}</span></div>
      </a>`).join('')}</div><h2>I tuoi personaggi</h2>`;
  }
  const filters = { all: 'Tutti', donna: 'Donne', uomo: 'Uomini', altro: 'Altro' };
  let filter = 'all';
  const draw = () => {
    const q = $('#q').value.trim().toLowerCase();
    const shown = list.filter((c) => (filter === 'all' || c.gender === filter) && (!q || c.name.toLowerCase().includes(q)));
    $('#filters').innerHTML = Object.entries(filters).map(([k, v]) => `<button class="chip${k === filter ? ' on' : ''}" data-f="${k}">${v}</button>`).join('');
    $('#grid').innerHTML = shown.length ? shown.map((c) => `
      <a class="card" href="#/c/${esc(c.id)}">
        ${pic(c)}
        ${c.stories ? `<span class="corner badge">💬 ${c.stories}</span>` : ''}
        <div class="info"><div class="name">${esc(c.name)} <small>${c.age}</small></div><div class="tag">${esc(c.tagline)}</div><span class="go">Scegli lo scenario →</span></div>
      </a>`).join('') : `<div class="empty" style="grid-column:1/-1">${list.length ? 'Nessun personaggio con questo filtro.' : 'Non hai ancora personaggi: creali in ChatBz (http://localhost:3100) e compariranno qui.'}</div>`;
  };
  $('#filters').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; draw(); } };
  $('#q').oninput = draw;
  draw();
}

// ---- Pagina del personaggio: scenari e storie ----
async function characterPage(id) {
  setTab('explore');
  view.innerHTML = `<div class="hero"><div class="pic skel"></div><div></div></div>`;
  const [{ character: c, scenarios, stories }, gallery, mediaInfo] = await Promise.all([
    api(`/api/characters/${encodeURIComponent(id)}`),
    api(`/api/characters/${encodeURIComponent(id)}/media`).catch(() => []),
    api('/api/meta').then((m) => m.media).catch(() => ({})),
  ]);
  const cats = ['Tutti', ...new Set(scenarios.map((s) => s.category))];
  let cat = 'Tutti';
  let inventing = false;
  const bio = [c.personality || c.tagline, c.life].filter(Boolean).join('\n\n');
  view.innerHTML = `
    <a class="back" href="#/">← Tutti i personaggi</a>
    <section class="hero">
      <div class="pic">${pic(c)}
        <div class="pic-info"><h1>${esc(c.name)} <small>${c.age}</small></h1>
</div></div>
      <div class="hero-text">
        <div class="bio clamp" id="bio">${esc(bio)}</div>
        ${bio.length > 260 ? '<button class="link" id="more">Leggi tutto</button>' : ''}
        ${stories.length ? `<h3 class="mini">Le vostre storie</h3><div class="list">${stories.slice(0, 4).map(storyRow).join('')}</div>` : ''}
        <a class="btn primary jump" href="#scenari">Scegli uno scenario ↓</a>
      </div>
    </section>
    ${gallery.length ? `<h2>📷 Foto e video <small class="count">${gallery.length}</small></h2><div class="gallery" id="gal">${gallery.slice(0, 12).map(galleryItem).join('')}</div>
      ${gallery.length > 12 ? '<button class="link" id="gal-all">Vedi tutte</button>' : ''}` : ''}
    <div class="h2-row"><h2 id="scenari">Scegli uno scenario</h2>
      ${mediaInfo.photo ? `<button class="btn small" id="covers" title="Una foto di ${esc(c.name)} dentro ogni scenario, al posto dell'emoji">🎨 Crea le copertine</button>` : ''}</div>
    <div class="chips scroll" id="cats"></div>
    <div class="scenarios" id="scns"></div>`;
  const galEl = $('#gal');
  if (galEl) galEl.onclick = (e) => { const t = e.target.closest('[data-g]'); if (t) showMedia(gallery[Number(t.dataset.g)]); };
  const galAll = $('#gal-all');
  if (galAll) galAll.onclick = () => { galEl.innerHTML = gallery.map(galleryItem).join(''); galAll.remove(); };
  // copertine in preparazione: si ricontrolla finché non sono pronte
  let coverT = null;
  const pendingCover = () => scenarios.some((s) => ['engineering', 'queued', 'running'].includes(s.cover?.image?.status));
  const pollCovers = () => {
    clearTimeout(coverT);
    if (!pendingCover()) return;
    coverT = setTimeout(async () => {
      if (!document.body.contains($('#scns'))) return;
      try {
        const covers = await api(`/api/characters/${encodeURIComponent(c.id)}/covers`);
        for (const s of scenarios) if (covers[s.id]) s.cover = { ...s.cover, image: covers[s.id] };
        draw();
      } catch {}
      pollCovers();
    }, 3000);
  };
  const coversBtn = $('#covers');
  if (coversBtn) coversBtn.onclick = async () => {
    coversBtn.disabled = true;
    try {
      const r = await api(`/api/characters/${encodeURIComponent(c.id)}/covers`, { method: 'POST' });
      for (const s of scenarios) if (r.covers[s.id]) s.cover = { ...s.cover, image: r.covers[s.id] };
      toast(r.started ? `${r.started} copertine in fila: arrivano una alla volta` : 'Tutti gli scenari hanno già la copertina');
      draw();
      pollCovers();
    } catch (err) { fail(err); }
    coversBtn.disabled = false;
  };
  const more = $('#more');
  if (more) more.onclick = () => { $('#bio').classList.toggle('clamp'); more.textContent = $('#bio').classList.contains('clamp') ? 'Leggi tutto' : 'Mostra meno'; };
  $('.jump').onclick = (e) => { e.preventDefault(); $('#scenari').scrollIntoView({ behavior: 'smooth' }); };
  const draw = () => {
    $('#cats').innerHTML = cats.map((k) => `<button class="chip${k === cat ? ' on' : ''}" data-c="${esc(k)}">${esc(k)}</button>`).join('');
    const actions = cat === 'Tutti' ? `
      <button class="scn action" data-act="invent" ${inventing ? 'disabled' : ''}>
        <div class="cover">${inventing ? '<span class="spinner big"></span>' : '✨'}</div>
        <div class="body"><div class="title">${inventing ? 'Ci sto pensando…' : 'Inventa scenari su misura'}</div><div class="tl">${inventing ? 'Può volerci un minuto.' : `Tre idee pensate apposta per ${esc(c.name)}.`}</div></div>
      </button>
      <button class="scn action" data-act="write">
        <div class="cover">✍️</div>
        <div class="body"><div class="title">Scrivi il tuo scenario</div><div class="tl">Racconta la situazione come vuoi tu.</div></div>
      </button>` : '';
    $('#scns').innerHTML = actions + scenarios.filter((s) => cat === 'Tutti' || s.category === cat).map((s) => `
      <button class="scn${s.cover?.image?.url ? ' has-img' : ''}" data-i="${scenarios.indexOf(s)}">
        <div class="cover" style="${coverStyle(s)}">${coverInner(s)}
          <div class="badges">${levelBadge(s.level)}${s.source === 'custom' ? '<span class="badge mine">Tuo</span>' : s.source === 'suggested' ? '<span class="badge mine">Su misura</span>' : ''}</div></div>
        <div class="body"><div class="title">${esc(s.title)}</div><div class="tl">${esc(s.tagline)}</div></div>
      </button>`).join('');
  };
  $('#cats').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { cat = b.dataset.c; draw(); } };
  $('#scns').onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'write') return writeScenario(c, () => characterPage(id));
    if (act === 'invent' && !inventing) {
      inventing = true;
      draw();
      try {
        const made = await api(`/api/characters/${encodeURIComponent(c.id)}/scenarios/invent`, { method: 'POST' });
        scenarios.unshift(...made);
        for (const s of made) if (!cats.includes(s.category)) cats.push(s.category);
        cat = 'Tutti';
        toast(`${made.length} scenari nuovi per ${c.name}`);
      } catch (err) { fail(err); }
      inventing = false;
      draw();
      pollCovers();
      return;
    }
    const b = e.target.closest('[data-i]');
    if (b) scenarioDialog(c, scenarios[Number(b.dataset.i)], () => characterPage(id));
  };
  view.querySelectorAll('[data-story]').forEach((r) => { r.onclick = () => { location.hash = `#/s/${r.dataset.story}`; }; });
  draw();
  pollCovers();
}

/** Copertina di uno scenario: la foto se c'è, altrimenti l'emoji (con la rotella se la foto è in preparazione). */
function coverInner(s) {
  const img = s.cover?.image;
  if (img?.url) return `<img src="${esc(img.url)}" alt="" loading="lazy">${['engineering', 'queued', 'running'].includes(img.status) ? '<span class="cover-wait"><span class="spinner"></span></span>' : ''}`;
  return `<span class="emo">${esc(s.cover?.emoji || '✨')}</span>${['engineering', 'queued', 'running'].includes(img?.status) ? '<span class="cover-wait"><span class="spinner"></span></span>' : ''}`;
}

/** Una foto o un video della galleria (anteprima quadrata). */
function galleryItem(x, i) {
  return `<button class="g-item" data-g="${i}" title="${esc(x.storyTitle || '')}">${x.type === 'video'
    ? `<video src="${esc(x.url)}#t=0.5" muted playsinline preload="metadata"></video><span class="play">▶ ${x.seconds || ''}s</span>`
    : `<img src="${esc(x.url)}" alt="" loading="lazy">`}</button>`;
}

/** Foto o video a schermo intero. */
function showMedia(x) {
  const el = openModal(`<div class="viewer">${x.type === 'video' ? `<video src="${esc(x.url)}" controls autoplay loop playsinline></video>` : `<img src="${esc(x.url)}" alt="">`}
    <div class="viewer-bar">${x.storyTitle ? `<span class="viewer-t">${esc(x.storyTitle)}</span>` : ''}<a class="btn" href="${esc(x.url)}" download>⬇ Scarica</a><button class="btn" data-close>Chiudi</button></div></div>`);
  el.classList.add('wide');
}

function storyRow(s) {
  return `<div class="row" data-story="${esc(s.id)}" role="link" tabindex="0">
    <div class="av">${pic(s.character)}<span class="emo">${esc(s.scenario.cover?.emoji || '✨')}</span></div>
    <div class="txt">
      <div class="t1"><b>${esc(s.character.name)}</b><span class="when">${ago(s.updatedAt)}</span></div>
      <div class="t3">${esc(s.scenario.title)} ${levelBadge(s.level)}${s.ending === 'win' ? '<span class="badge win">🏆 Conquistata</span>' : s.ending === 'lose' ? '<span class="badge lose">💔 Finita male</span>' : s.ending === 'playing' ? '<span class="badge">🎯 Sfida</span>' : ''}</div>
      <div class="t2">${s.last ? `${s.last.role === 'user' ? 'Tu: ' : ''}${esc(s.last.text)}` : 'Non ancora iniziata'}</div>
    </div>
  </div>`;
}

/** Livelli dell'intensità (capOf nel server decide se qualcuno è spento: per ora nessuno). */
const LEVEL_HINT = { soft: 'Flirt, baci, tensione', hot: 'Sensuale, può accendersi', explicit: 'Senza filtri' };
const LEVEL_ICON = { soft: '💗', hot: '🔥', explicit: '🌶️' };
function levelPicker(cap, current) {
  return `<div class="levels">${ORDER.map((l) => `<button type="button" data-l="${l}" class="${l === current ? 'on' : ''}" ${ORDER.indexOf(l) > ORDER.indexOf(cap) ? 'disabled title="Il limite di intimità del personaggio (scheda di ChatBz) non lo permette"' : ''}><span class="ico">${LEVEL_ICON[l]}</span><b>${LEVELS[l]}</b><small>${LEVEL_HINT[l]}</small></button>`).join('')}</div>`;
}
function bindLevels(el, onPick) {
  el.querySelector('.levels').onclick = (e) => {
    const b = e.target.closest('[data-l]');
    if (!b || b.disabled) return;
    el.querySelectorAll('.levels button').forEach((x) => x.classList.toggle('on', x === b));
    onPick(b.dataset.l);
  };
}

/** Modalità sfida: difficoltà (le soglie vere stanno nel server, src/challenge.js). */
const DIFF = { facile: { label: '😊 Facile', hint: 'Si lascia conquistare in fretta' }, normale: { label: '😏 Normale', hint: 'Devi meritartela' }, difficile: { label: '😈 Difficile', hint: 'Ogni passo falso pesa' } };
const MODE_NOTE = {
  '': 'Il personaggio ti segue dove vuoi portare la storia.',
  sfida: 'Il personaggio non dice sempre di sì: il suo interesse sale e scende con quello che scrivi, ogni capitolo ha un obiettivo da conquistare e, se l\'interesse arriva a zero, l\'incontro finisce.',
};

function scenarioDialog(c, s, refresh) {
  let level = s.level;
  const el = openModal(`
    <div class="cover${s.cover?.image?.url ? ' has-img' : ''}" style="${coverStyle(s)}">${s.cover?.image?.url ? `<img src="${esc(s.cover.image.url)}" alt="">` : esc(s.cover?.emoji || '✨')}<button class="icon-btn close" data-close>✕</button>
      ${meta?.media?.photo && s.id ? `<button class="cover-redo" id="redo" title="${s.cover?.image?.url ? 'Rifai la copertina' : 'Crea la copertina'}">🎨</button>` : ''}</div>
    <div class="inner">
      <div class="dlg-who"><span class="av">${pic(c)}</span>Con <b>${esc(c.name)}</b></div>
      <h3>${esc(s.title)}</h3>
      <p class="sub">${esc(s.tagline)}</p>
      <div class="facts">
        ${s.place ? `<div>📍 ${esc(s.place)}</div>` : ''}
        <div>🫂 Tra voi: <b>${RELATIONS[s.relation] || s.relation}</b></div>
        <div>🏷️ ${esc(s.category)}</div>
        ${s.chapters?.length ? `<div>📖 Capitoli: ${s.chapters.map((t, i) => `<b>${i + 1}.</b> ${esc(t)}`).join(' · ')}</div>` : ''}
      </div>
      <div class="field"><span class="label">Intensità della storia</span>${levelPicker(c.cap, level)}</div>
      <div class="field"><span class="label">Come giocare</span>
        <div class="chips" id="mode"><button type="button" class="chip on" data-m="">📖 Storia libera</button><button type="button" class="chip" data-m="sfida">🎯 Sfida</button></div>
        <div class="chips" id="diff" hidden>${Object.entries(DIFF).map(([k, d]) => `<button type="button" class="chip${k === 'normale' ? ' on' : ''}" data-d="${k}" title="${esc(d.hint)}">${d.label}</button>`).join('')}</div>
        <p class="note" id="mode-note">${MODE_NOTE['']}</p></div>
      <details class="more"><summary>Cosa legge ${esc(c.name)} (in inglese, per il modello)</summary>
        <p>${esc(s.setting)}</p>${s.charRole ? `<p><b>Ruolo:</b> ${esc(s.charRole)}</p>` : ''}${s.userRole ? `<p><b>Tu:</b> ${esc(s.userRole)}</p>` : ''}</details>
      <div class="foot">
        ${s.source !== 'builtin' ? '<button class="btn danger" id="del">Elimina scenario</button>' : ''}
        <button class="btn primary" id="go">Inizia la storia →</button>
      </div>
    </div>`);
  bindLevels(el, (l) => { level = l; });
  let mode = '';
  let diff = 'normale';
  el.querySelector('#mode').onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    mode = b.dataset.m;
    el.querySelectorAll('#mode .chip').forEach((x) => x.classList.toggle('on', x === b));
    el.querySelector('#diff').hidden = !mode;
    el.querySelector('#mode-note').textContent = mode ? `${MODE_NOTE.sfida} ${DIFF[diff].hint}.` : MODE_NOTE[''];
  };
  el.querySelector('#diff').onclick = (e) => {
    const b = e.target.closest('[data-d]');
    if (!b) return;
    diff = b.dataset.d;
    el.querySelectorAll('#diff .chip').forEach((x) => x.classList.toggle('on', x === b));
    el.querySelector('#mode-note').textContent = `${MODE_NOTE.sfida} ${DIFF[diff].hint}.`;
  };
  el.querySelector('#go').onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const story = await api('/api/stories', { method: 'POST', body: { characterId: c.id, scenarioId: s.id, level, challenge: mode ? diff : null } });
      closeModal();
      location.hash = `#/s/${story.id}`;
    } catch (err) { fail(err); e.currentTarget.disabled = false; }
  };
  const redo = el.querySelector('#redo');
  if (redo) redo.onclick = async () => {
    redo.disabled = true;
    try { await api(`/api/characters/${encodeURIComponent(c.id)}/scenarios/${encodeURIComponent(s.id)}/cover`, { method: 'POST' }); toast('Copertina in preparazione: arriva tra poco'); closeModal(); refresh(); } catch (err) { fail(err); redo.disabled = false; }
  };
  const del = el.querySelector('#del');
  if (del) del.onclick = async () => {
    if (!confirm(`Eliminare lo scenario «${s.title}»? Le storie già iniziate restano.`)) return;
    try { await api(`/api/scenarios/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); closeModal(); refresh(); } catch (err) { fail(err); }
  };
}

function writeScenario(c, refresh) {
  let level = c.cap === 'soft' ? 'soft' : 'hot';
  const el = openModal(`
    <div class="inner">
      <h3>Il tuo scenario</h3>
      <div class="idea">
        <label class="field"><span>💡 La tua idea, anche in una riga</span><textarea id="idea" maxlength="600" rows="2" placeholder="Es. bloccati in ascensore con la mia capa la vigilia di Natale"></textarea></label>
        <button type="button" class="btn primary" id="gen">✨ Crea con Gemma</button>
        <p class="note">Gemma scrive tutto lo scenario, con i 3 capitoli e i loro obiettivi: poi lo rileggi e lo correggi qui sotto prima di salvarlo.</p>
      </div>
      <p class="sub">Oppure scrivi tu la situazione, come la racconteresti a un amico: ${esc(c.name)} la interpreta restando sé.</p>
      <form id="f">
        <label class="field"><span>Titolo</span><input type="text" name="title" maxlength="80" placeholder="Es. Lezione di guida" required></label>
        <label class="field"><span>Dove inizia</span><input type="text" name="place" maxlength="160" placeholder="Es. un parcheggio vuoto, di domenica mattina"></label>
        <label class="field"><span>La situazione</span><textarea name="setting" maxlength="2000" required placeholder="Cosa sta succedendo all'inizio, chi siete l'uno per l'altra, cosa c'è in ballo…"></textarea></label>
        <label class="field"><span>Il ruolo di ${esc(c.name)} (facoltativo)</span><input type="text" name="charRole" maxlength="800" placeholder="Es. È l'istruttrice di guida, severa ma divertita"></label>
        <label class="field"><span>Il tuo ruolo (facoltativo)</span><input type="text" name="userRole" maxlength="800" placeholder="Es. Sei l'allievo più disastroso che abbia mai avuto"></label>
        <label class="field"><span>Tra voi</span><select name="relation">${Object.entries(RELATIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <div class="field"><span class="label">Intensità</span>${levelPicker(c.cap, level)}</div>
        <div class="field" id="chaps" hidden><span class="label">Capitoli e obiettivi della sfida</span><div id="chap-list"></div></div>
        <label class="check"><input type="checkbox" name="all"> Valido per tutti i personaggi, non solo ${esc(c.name)}</label>
        <div class="foot"><button type="button" class="btn" data-close>Annulla</button><button class="btn" name="save" value="save">Salva</button><button class="btn primary" name="save" value="play">Salva e gioca</button></div>
      </form>
    </div>`);
  bindLevels(el, (l) => { level = l; });
  // bozza di Gemma: riempie il modulo; capitoli, categoria e copertina restano da parte
  let draft = null;
  const form = el.querySelector('#f');
  el.querySelector('#gen').onclick = async (e) => {
    const b = e.currentTarget;
    const idea = el.querySelector('#idea').value.trim();
    if (!idea) return el.querySelector('#idea').focus();
    b.disabled = true;
    b.innerHTML = '<span class="spinner"></span> Ci sto pensando…';
    try {
      draft = await api(`/api/characters/${encodeURIComponent(c.id)}/scenarios/draft`, { method: 'POST', body: { idea } });
      for (const k of ['title', 'place', 'setting', 'charRole', 'userRole', 'relation']) if (form.elements[k] && draft[k]) form.elements[k].value = draft[k];
      level = ORDER.indexOf(draft.level) > ORDER.indexOf(c.cap) ? c.cap : draft.level;
      el.querySelectorAll('.levels button').forEach((x) => x.classList.toggle('on', x.dataset.l === level));
      el.querySelector('#chap-list').innerHTML = (draft.chapters || []).map((ch, i) => `<div class="chap-row"><b>${i + 1}.</b>
        <input type="text" data-c="${i}" data-k="title" maxlength="40" value="${esc(ch.title)}" placeholder="Titolo">
        <input type="text" data-c="${i}" data-k="objective" maxlength="160" value="${esc(ch.objective || '')}" placeholder="🎯 Obiettivo per la sfida"></div>`).join('');
      el.querySelector('#chaps').hidden = !draft.chapters?.length;
      toast('Ecco la bozza: rileggila e salva');
      form.elements.title.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { fail(err); }
    b.disabled = false;
    b.textContent = '✨ Rifai con Gemma';
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = Object.fromEntries(['title', 'place', 'setting', 'charRole', 'userRole', 'relation'].map((k) => [k, f.get(k)]));
    const chapters = (draft?.chapters || []).map((ch, i) => ({ ...ch, ...Object.fromEntries([...el.querySelectorAll(`[data-c="${i}"]`)].map((x) => [x.dataset.k, x.value.trim()])) }));
    try {
      const s = await api('/api/scenarios', { method: 'POST', body: { ...body, level, characterId: f.get('all') ? null : c.id, cover: draft?.cover || { emoji: '✍️' }, category: draft?.category, tagline: draft?.tagline, chapters } });
      if (e.submitter?.value === 'play') {
        const story = await api('/api/stories', { method: 'POST', body: { characterId: c.id, scenarioId: s.id, level } });
        closeModal();
        location.hash = `#/s/${story.id}`;
      } else { closeModal(); toast('Scenario salvato'); refresh(); }
    } catch (err) { fail(err); }
  };
}

// ---- Le mie storie ----
async function storiesPage() {
  setTab('stories');
  const list = await api('/api/stories');
  view.innerHTML = `<header class="page-head"><h1>Le mie storie</h1><p class="sub">Ogni storia è un personaggio dentro uno scenario. Puoi averne quante vuoi, anche con lo stesso personaggio.</p></header>
    ${list.length ? `<div class="list">${list.map(storyRow).join('')}</div>` : '<div class="empty">Nessuna storia ancora. Vai su <a class="link" href="#/">Esplora</a>, scegli un personaggio e uno scenario.</div>'}`;
  view.querySelectorAll('[data-story]').forEach((r) => { r.onclick = () => { location.hash = `#/s/${r.dataset.story}`; }; });
}

// ---- Chat della storia ----
let current = null;   // { story, stop }

async function storyPage(id) {
  setTab('story');
  const [story, mediaInfo] = await Promise.all([api(`/api/stories/${encodeURIComponent(id)}`), api('/api/meta').then((m) => m.media).catch(() => meta?.media || {})]);
  const c = story.character || { name: 'Personaggio eliminato' };
  const sid = encodeURIComponent(id);
  story.media = story.media || [];
  story.options = story.options || {};
  const chapters = story.scenario.chapters || [];
  current = { story, stop: null };
  view.innerHTML = `
    <div class="story">
      <div class="story-head">
        <a class="icon-btn" href="#/storie" title="Le mie storie">←</a>
        <div class="av">${pic(c)}</div>
        <div class="who"><b>${esc(c.name)}</b><span>${esc(story.scenario.cover?.emoji || '')} ${esc(story.scenario.title)} · <em id="lvl">${LEVELS[story.level]}</em><span id="chap"></span></span></div>
        <button class="icon-btn" id="menu-btn" title="Altro">⋯</button>
      </div>
      <div class="chal" id="chal" hidden></div>
      <div class="msgs" id="msgs"><div class="msgs-inner" id="list"></div></div>
      <div class="composer">
        <div class="composer-inner">
          <div class="lost" id="lost" hidden><span>💔 <b>L'incontro è finito:</b> ${esc(c.name)} ne ha avuto abbastanza.</span><button class="btn primary" id="retry">⤺ Riprova dal tuo ultimo messaggio</button></div>
          <div class="suggestions" id="sugg" hidden></div>
          <div class="quick">
            <button id="cont" title="Il personaggio va avanti senza aspettarti">▶ Continua</button>
            <button id="next" hidden></button>
            <button id="sug" title="Tre idee per la tua prossima mossa">💡 Suggerisci</button>
            <button id="photo" ${mediaInfo.photo ? 'title="Una foto di questo momento"' : `disabled title="${esc(mediaInfo.reason || 'Foto non disponibili')}"`}>📷 Foto</button>
            <button id="video" ${mediaInfo.video ? 'title="Un video di questo momento"' : `disabled title="${esc(mediaInfo.reason || 'Video non disponibili')}"`}>🎬 Video</button>
          </div>
          <div class="send-row">
            <textarea id="input" rows="1" placeholder="Scrivi… (*azioni* tra asterischi)" title="*tra asterischi* le azioni, ((tra doppie parentesi)) le indicazioni fuori storia"></textarea>
            <button class="send" id="send" title="Invia" aria-label="Invia">➤</button>
          </div>
        </div>
      </div>
    </div>`;
  const list = $('#list');
  const input = $('#input');
  const scrollDown = () => { const m = $('#msgs'); m.scrollTop = m.scrollHeight; };

  const banner = `<div class="banner"><div class="cover" style="${coverStyle(story.scenario)}">${esc(story.scenario.cover?.emoji || '✨')}</div>
    <div class="inner"><div class="title">${esc(story.scenario.title)}</div><div class="tl">${esc(story.scenario.tagline)}${story.scenario.place ? ` · 📍 ${esc(story.scenario.place)}` : ''}</div></div></div>`;

  // ---- Foto e video: schede sotto il messaggio del personaggio, aggiornate finché sono in corso ----
  const pending = (x) => ['engineering', 'queued', 'running'].includes(x.status);
  const sig = (x) => [x.status, x.progress?.value, x.wait, x.phase, x.url].join('|');
  function mediaCard(x) {
    const vid = x.type === 'video';
    const done = !pending(x);
    let inner;
    if (x.status === 'done' && x.url) inner = vid ? `<video src="${esc(x.url)}" playsinline loop muted autoplay preload="metadata"></video><span class="play">▶</span>` : `<img src="${esc(x.url)}" alt="" loading="lazy">`;
    else if (done) inner = `<div class="mstate err">${x.status === 'cancelled' ? 'Annullato' : `⚠ ${esc(x.error || 'Non riuscito')}`}</div>`;
    else {
      const pct = x.progress?.max ? Math.round((100 * x.progress.value) / x.progress.max) : null;
      const label = x.status === 'engineering' ? (vid ? 'Immagino il video…' : 'Immagino la foto…')
        : x.status === 'queued' ? (x.wait || 'In fila per la GPU…') : pct != null ? `${vid ? 'Video' : 'Foto'} al ${pct}%` : (x.phase || 'Preparo…');
      inner = `<div class="mstate"><span class="spinner"></span><span>${esc(label)}</span>${pct != null ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}</div>`;
    }
    return `<figure class="mcard ${esc(x.status)}${vid ? ' vid' : ''}" data-media="${esc(x.id)}" data-sig="${esc(sig(x))}" style="aspect-ratio:${x.width || 3} / ${x.height || 4}">${inner}
      <figcaption><span title="${x.auto ? esc(`Foto automatica${x.autoWhy ? `: ${x.autoWhy}` : ''}`) : ''}">${x.auto ? '✨' : ''}${vid ? `🎬 ${x.seconds || ''}s` : '📷'}${x.level ? ` · ${PHOTO_LV[x.level]}` : ''}</span><span class="mtools">
        ${x.status === 'done' && !vid && mediaInfo.video ? '<button data-mact="animate" title="Fanne un video">🎬</button>' : ''}
        ${x.status === 'done' && vid && mediaInfo.video ? '<button data-mact="extend" title="Continua il video">⏩</button>' : ''}
        <button data-mact="info" title="Dettagli">ⓘ</button>
        <button data-mact="del" title="${done ? 'Elimina' : 'Ferma'}">${done ? '🗑' : '■'}</button></span></figcaption></figure>`;
  }
  function mediaHtml(mid) {
    const l = current.story.media.filter((x) => x.messageId === mid);
    return l.length ? `<div class="media">${l.map(mediaCard).join('')}</div>` : '';
  }
  /** Aggiorna solo le schede cambiate (un video già partito non ricomincia). */
  function refreshMedia() {
    let added = false;
    for (const slot of list.querySelectorAll('.media-slot')) {
      const l = current.story.media.filter((x) => x.messageId === slot.dataset.for);
      const cards = slot.querySelectorAll('.mcard');
      if (cards.length !== l.length || l.some((x, i) => cards[i]?.dataset.media !== x.id)) { added ||= l.length > cards.length; slot.innerHTML = mediaHtml(slot.dataset.for); continue; }
      l.forEach((x, i) => { if (cards[i].dataset.sig !== sig(x)) cards[i].outerHTML = mediaCard(x); });
    }
    if (added) scrollDown();
  }
  let pollT = null;
  function pollMedia() {
    clearTimeout(pollT);
    if (!current.story.media.some(pending)) return;
    pollT = setTimeout(async () => {
      if (current?.story !== story || !document.body.contains(list)) return;   // pagina cambiata
      try { current.story.media = await api(`/api/stories/${sid}/media`); refreshMedia(); } catch {}
      pollMedia();
    }, 1500);
  }
  const addMedia = (items) => { current.story.media.push(...items); refreshMedia(); pollMedia(); };

  const SHOT_LABEL = { pov: '👀 Il tuo sguardo', selfie: '🤳 Selfie', candid: '🚶 Da qualche passo', wide: '🏞️ Da lontano', angle: '📐 Angolo insolito' };
  const ALLOWED = { soft: ['neutral'], hot: ['neutral', 'sensual'], explicit: ['neutral', 'sensual', 'explicit'] };
  function photoDialog() {
    let level = '';
    const allowed = ALLOWED[current.story.level] || ['neutral'];
    const el = openModal(`<div class="inner"><h3>📷 Una foto di ${esc(c.name)}</h3>
      <p class="sub">Il momento della storia, come lo vedi adesso. Se vuoi, scrivi cosa vuoi vedere (anche in italiano).</p>
      <textarea id="hint" maxlength="600" rows="3" placeholder="Es. un selfie allo specchio, sorride, primo piano (facoltativo)"></textarea>
      <div class="field-label">Filtro</div>
      <div class="chips" id="plv"><button class="chip on" data-v="">✨ Automatico</button>${allowed.map((l) => `<button class="chip" data-v="${l}">${PHOTO_LV[l]}</button>`).join('')}</div>
      <p class="note">Automatico: lo decide la scena, mai oltre l'intensità della storia (${LEVELS[current.story.level]}).</p>
      <div class="field-label">Inquadratura</div>
      <div class="chips" id="shot"><button class="chip on" data-s="">🎲 Varia</button>${Object.entries(SHOT_LABEL).map(([k, v]) => `<button class="chip" data-s="${k}">${v}</button>`).join('')}</div>
      <p class="note">Ci sei solo tu a guardare: in foto c'è solo ${esc(c.name)}. «Varia» cambia inquadratura a ogni foto.</p>
      <div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">📷 Scatta</button></div></div>`);
    el.querySelector('#plv').onclick = (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      level = b.dataset.v;
      el.querySelectorAll('#plv .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
    let shot = '';
    el.querySelector('#shot').onclick = (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      shot = b.dataset.s;
      el.querySelectorAll('#shot .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
    el.querySelector('#ok').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { addMedia([await api(`/api/stories/${sid}/photo`, { method: 'POST', body: { hint: el.querySelector('#hint').value, level, shot } })]); closeModal(); } catch (err) { fail(err); e.target.disabled = false; }
    };
  }
  function videoDialog(sourceId) {
    let seconds = 5;
    const src = sourceId ? current.story.media.find((x) => x.id === sourceId) : current.story.media.findLast((x) => x.type === 'image' && x.status === 'done');
    const el = openModal(`<div class="inner"><h3>🎬 Un video di ${esc(c.name)}</h3>
      ${src ? `<div class="vsrc"><img src="${esc(src.url)}" alt=""><span>Parte da questa foto${sourceId ? '' : ' (l\'ultima della storia)'}.</span></div>`
        : '<p class="sub">Non c\'è ancora una foto: prima ne scatto una della scena, poi la animo.</p>'}
      <textarea id="hint" maxlength="600" rows="3" placeholder="Cosa succede? Es. si gira verso di te e ride (facoltativo)"></textarea>
      <div class="field-label">Durata</div>
      <div class="chips" id="dur"><button class="chip on" data-s="5">5 secondi</button><button class="chip" data-s="10">10 secondi</button></div>
      <p class="note">Un video richiede qualche minuto: puoi continuare la storia intanto.</p>
      <div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">🎬 Crea il video</button></div></div>`);
    el.querySelector('#dur').onclick = (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      seconds = Number(b.dataset.s);
      el.querySelectorAll('#dur .chip').forEach((x) => x.classList.toggle('on', x === b));
    };
    el.querySelector('#ok').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { addMedia(await api(`/api/stories/${sid}/video`, { method: 'POST', body: { hint: el.querySelector('#hint').value, seconds, sourceId: src?.id } })); closeModal(); } catch (err) { fail(err); e.target.disabled = false; }
    };
  }
  function extendDialog(x) {
    let seconds = 5;
    const el = openModal(`<div class="inner"><h3>⏩ Continua il video</h3>
      <p class="sub">Un pezzo nuovo che parte da come finisce questo (ora dura ${x.seconds || '?'} secondi). Il video di prima resta.</p>
      <textarea id="hint" maxlength="600" rows="3" placeholder="Cosa succede dopo? (facoltativo)"></textarea>
      <div class="field-label">Quanto in più</div>
      <div class="chips" id="dur"><button class="chip on" data-s="5">+5 secondi</button><button class="chip" data-s="10">+10 secondi</button></div>
      <div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">⏩ Continua</button></div></div>`);
    el.querySelector('#dur').onclick = (e) => {
      const b = e.target.closest('[data-s]');
      if (!b) return;
      seconds = Number(b.dataset.s);
      el.querySelectorAll('#dur .chip').forEach((y) => y.classList.toggle('on', y === b));
    };
    el.querySelector('#ok').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { addMedia([await api(`/api/stories/${sid}/media/${x.id}/continue`, { method: 'POST', body: { hint: el.querySelector('#hint').value, seconds } })]); closeModal(); } catch (err) { fail(err); e.target.disabled = false; }
    };
  }
  function storyGallery() {
    const done = current.story.media.filter((x) => x.status === 'done' && x.url);
    const el = openModal(`<div class="inner"><h3>🖼 Galleria della storia</h3>
      ${done.length ? `<div class="gallery">${done.map(galleryItem).join('')}</div>` : '<p class="sub">Ancora niente: usa 📷 Foto o 🎬 Video.</p>'}
      <div class="foot"><button class="btn" data-close>Chiudi</button></div></div>`);
    el.querySelector('.gallery')?.addEventListener('click', (e) => { const t = e.target.closest('[data-g]'); if (t) showMedia(done[Number(t.dataset.g)]); });
  }
  /** Modalità sfida: interesse, obiettivo del capitolo, ultimo giudizio; a zero si può solo riprovare. */
  let flash = null;
  function drawChallenge() {
    const ch = current.story.options.challenge;
    const box = $('#chal');
    box.hidden = !ch;
    $('.composer').classList.toggle('ended', !!ch?.lost);
    $('#lost').hidden = !ch?.lost;
    if (!ch) return;
    const mood = ch.interest >= 70 ? '😍' : ch.interest >= 45 ? '🙂' : ch.interest > 20 ? '😐' : '🥶';
    box.innerHTML = `<div class="meter" title="Interesse di ${esc(c.name)}: ${ch.interest} su 100 (sfida ${esc(ch.label)}). La tacca è quanto serve per l'obiettivo.">
        <span class="mood">${mood}</span><div class="track${ch.warn ? ' warn' : ''}"><i style="width:${ch.interest}%"></i><b style="left:${ch.need}%"></b></div><span class="num">${ch.interest}</span>
        ${flash ? `<span class="delta ${flash.delta >= 0 ? 'up' : 'down'}">${flash.delta >= 0 ? '+' : ''}${flash.delta}${flash.why ? ` · ${esc(flash.why)}` : ''}</span>` : ''}</div>
      ${ch.won ? '<div class="obj ok">🏆 Finale conquistato! Puoi continuare la storia quanto vuoi.</div>'
        : ch.objective ? `<div class="obj${ch.met ? ' ok' : ''}">${ch.met ? '✅' : '🎯'} ${esc(ch.objective)}${ch.met ? ' <small>fatto: vai avanti con ⏭</small>' : flash?.near ? ' <small>ci sei quasi, ma serve più interesse</small>' : ''}</div>` : ''}
      ${ch.warn && !ch.lost ? `<div class="obj warn">⚠️ ${esc(c.name)} si sta stancando: ancora un passo falso e se ne va</div>` : ''}`;
  }
  /** Capitolo in corso nella testata e pulsante «Avanti» per il successivo (nella sfida, solo a obiettivo raggiunto). */
  function drawChapter() {
    const i = current.story.options.chapter || 0;
    $('#chap').textContent = chapters.length ? ` · Cap. ${i + 1}/${chapters.length}` : '';
    $('#chap').title = chapters[i] ? `${chapters[i].title}: ${chapters[i].goal}` : '';
    const ch = current.story.options.challenge;
    const next = ch && !ch.met ? null : chapters[i + 1];
    $('#next').hidden = !next;
    drawChallenge();
    if (next) { $('#next').textContent = `⏭ ${next.title}`; $('#next').title = `Avanti al capitolo ${i + 2}: ${next.title}`; }
  }
  function mediaDetails(x) {
    openModal(`<div class="inner"><h3>${x.type === 'video' ? '🎬 Video' : '📷 Foto'}</h3>
      ${x.levelText ? `<p class="sub">Filtro: ${esc(x.levelText)}${x.shotText ? ` · Inquadratura: ${esc(x.shotText)}` : ''}</p>` : ''}
      ${x.hint ? `<div class="field-label">Cosa avevi chiesto</div><p>${esc(x.hint)}</p>` : ''}
      <div class="field-label">Prompt</div><pre class="prompt">${esc(x.prompt || '(ancora da scrivere)')}</pre>
      <div class="foot"><button class="btn" data-close>Chiudi</button></div></div>`);
  }
  async function mediaAction(act, x) {
    if (act === 'animate') return videoDialog(x.id);
    if (act === 'extend') return extendDialog(x);
    if (act === 'info') return mediaDetails(x);
    if (act === 'del') {
      if (!pending(x) && !confirm(x.type === 'video' ? 'Eliminare questo video?' : 'Eliminare questa foto?')) return;
      await api(`/api/stories/${sid}/media/${x.id}`, { method: 'DELETE' });
      current.story.media = current.story.media.filter((m) => m.id !== x.id);
      refreshMedia();
    }
  }

  // Voce: «Ascolta» sulle risposte (Qwen3-TTS sul PC, ../src/voice.js). Si leggono solo le parole dette, non le *azioni*.
  const hasSpeech = (t) => /\p{L}/u.test(String(t || '').replace(/\*\*[^*\n]+?\*\*/g, ' ').replace(/\*[^*\n]*\*/g, ' '));
  const voice = { audio: null, playing: null, loading: new Set() };
  function voiceBtn(mid) {
    if (voice.loading.has(mid)) return `<button data-act="voice" class="voice on" title="La prima volta ci vuole di più">⏳ Preparo la voce…</button>`;
    if (voice.playing === mid) return `<button data-act="voice" class="voice on">■ Ferma</button>`;
    return `<button data-act="voice" title="Ascolta questa risposta">🔊 Ascolta</button>`;
  }
  function refreshVoice() {
    for (const b of list.querySelectorAll('[data-act="voice"]')) b.outerHTML = voiceBtn(b.closest('.msg').dataset.id);
    for (const m of list.querySelectorAll('.msg')) m.classList.toggle('voicing', voice.loading.has(m.dataset.id) || voice.playing === m.dataset.id);
  }
  function stopVoice() {
    voice.audio?.pause();
    voice.audio = null;
    voice.playing = null;
    refreshVoice();
  }
  async function playVoice(mid) {
    if (voice.loading.has(mid)) return;
    if (voice.playing === mid) return stopVoice();
    stopVoice();
    voice.loading.add(mid);
    refreshVoice();
    try {
      let r;
      do r = await api(`/api/stories/${encodeURIComponent(id)}/messages/${mid}/voice`, { method: 'POST', body: {} }); while (r.pending);
      voice.loading.delete(mid);
      const a = new Audio(r.url);
      voice.audio = a;
      voice.playing = mid;
      a.onended = () => { if (voice.audio === a) stopVoice(); };
      refreshVoice();
      await a.play();
    } catch (err) {
      voice.loading.delete(mid);
      stopVoice();
      throw err;
    }
  }

  function msgHtml(m, i, last) {
    const user = m.role === 'user';
    const n = m.variants?.length || 0;
    const at = n > 1 ? m.variants.indexOf(m.content) : -1;
    return `<div class="msg ${user ? 'user' : 'ai'}${last ? ' last' : ''}" data-id="${esc(m.id)}">
      ${user ? '' : `<div class="mav">${pic(c)}</div>`}
      <div class="col">
        <div class="bubble">${md(m.content)}</div>
        ${user ? '' : `<div class="media-slot" data-for="${esc(m.id)}">${mediaHtml(m.id)}</div>`}
        <div class="tools">
          ${n > 1 ? `<button data-act="prev" ${at <= 0 ? 'disabled' : ''}>‹</button><span>${at + 1}/${n}</span><button data-act="next" ${at >= n - 1 ? 'disabled' : ''}>›</button>` : ''}
          ${!user && last ? '<button data-act="regen" title="Un\'altra versione di questa risposta">↻ Rigenera</button>' : ''}
          ${!user && hasSpeech(m.content) ? voiceBtn(m.id) : ''}
          <button data-act="edit" title="Correggi il testo">✎</button>
          <button data-act="rewind" title="Togli questo messaggio e quelli dopo">⤺ Riavvolgi</button>
        </div>
      </div>
    </div>`;
  }
  function render() {
    const msgs = current.story.messages;
    list.innerHTML = banner + msgs.map((m, i) => msgHtml(m, i, i === msgs.length - 1)).join('');
    scrollDown();
  }

  const busy = (on) => {
    $('#send').textContent = on ? '■' : '➤';
    $('#send').title = on ? 'Ferma' : 'Invia';
    $('#send').classList.toggle('stop', on);
    $('#cont').disabled = on;
    $('#next').disabled = on;
    $('#sug').disabled = on;
    $('#photo').disabled = on || !mediaInfo.photo;
    $('#video').disabled = on || !mediaInfo.video;
  };

  /** Fa scrivere il personaggio: il testo compare man mano in una bolla nuova (o al posto della risposta rigenerata). */
  function run(path, body, { replaceLast = false } = {}) {
    $('#sugg').hidden = true;
    if (!replaceLast) flash = null;
    busy(true);
    let bubble = null;
    let text = '';
    const typing = '<span class="typing"><i></i><i></i><i></i></span>';
    const ensureBubble = () => {
      if (bubble) return;
      if (replaceLast) {
        const lastEl = list.lastElementChild;
        bubble = lastEl.querySelector('.bubble');
        bubble.innerHTML = typing;
        lastEl.querySelector('.tools').innerHTML = '';
      } else {
        list.insertAdjacentHTML('beforeend', `<div class="msg ai last"><div class="mav">${pic(c)}</div><div class="col"><div class="bubble">${typing}</div><div class="tools"></div></div></div>`);
        bubble = list.lastElementChild.querySelector('.bubble');
      }
      scrollDown();
    };
    const s = stream(path, body, (evt) => {
      if (evt.type === 'user') {
        current.story.messages.push(evt.message);
        list.querySelectorAll('.msg.last').forEach((x) => x.classList.remove('last'));
        ensureBubble();
        // il messaggio dell'utente va prima della bolla che sta scrivendo
        bubble.closest('.msg').insertAdjacentHTML('beforebegin', msgHtml(evt.message, 0, false));
        scrollDown();
      } else if (evt.type === 'wait') {
        ensureBubble();
        if (!text) bubble.innerHTML = `${typing}<div class="wait">${esc(evt.label)}…</div>`;
      } else if (evt.type === 'text') {
        ensureBubble();
        text += evt.text;
        bubble.innerHTML = md(text);
        (bubble.lastElementChild || bubble).insertAdjacentHTML('beforeend', '<span class="cursor"></span>');   // il cursore in fondo all'ultima riga
        const m = $('#msgs');
        if (m.scrollHeight - m.scrollTop - m.clientHeight < 160) scrollDown();
      } else if (evt.type === 'challenge') {
        const ch = current.story.options.challenge;
        flash = evt.verdict;
        if (ch) {
          Object.assign(ch, { interest: evt.verdict.interest, warn: evt.verdict.interest <= 20, met: ch.met || evt.verdict.met });
          drawChallenge();
          if (evt.verdict.met) toast(evt.verdict.end === 'win' ? '🏆 Finale conquistato!' : '✅ Obiettivo raggiunto!');
        }
      } else if (evt.type === 'done') {
        const msgs = current.story.messages;
        if (replaceLast) msgs[msgs.length - 1] = evt.message; else msgs.push(evt.message);
      } else if (evt.type === 'error') {
        fail(new Error(evt.error));
      }
    });
    ensureBubble();
    current.stop = s.stop;
    s.done.catch(fail).finally(async () => {
      current.stop = null;
      busy(false);
      // si ricarica dal server: se si è fermato a metà, lì c'è quello che è stato salvato
      try { Object.assign(current.story, (({ messages, media, options }) => ({ messages, media, options }))(await api(`/api/stories/${sid}`))); } catch {}
      render();
      drawChapter();
      pollMedia();
      // la foto spontanea parte appena dopo la risposta: un secondo giro la trova
      setTimeout(async () => {
        if (current?.story !== story || current.stop) return;
        try { const m = await api(`/api/stories/${sid}/media`); if (m.length !== current.story.media.length) { current.story.media = m; refreshMedia(); pollMedia(); } } catch {}
      }, 1500);
    });
  }

  function send() {
    if (current.stop) { current.stop(); return; }
    const content = input.value.trim();
    if (!content) return;
    input.value = '';
    input.style.height = '';
    run(`/api/stories/${encodeURIComponent(id)}/messages`, { content });
  }
  $('#send').onclick = send;
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); send(); } };
  input.oninput = () => { input.style.height = ''; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; };
  $('#cont').onclick = () => run(`/api/stories/${encodeURIComponent(id)}/continue`);
  $('#photo').onclick = photoDialog;
  $('#next').onclick = () => run(`/api/stories/${sid}/chapter`);
  $('#retry').onclick = async () => {
    const m = current.story.messages.findLast((x) => x.role === 'user');
    if (!m) return;
    try {
      await api(`/api/stories/${sid}/messages/${m.id}`, { method: 'DELETE' });
      flash = null;
      Object.assign(current.story, (({ messages, media, options }) => ({ messages, media, options }))(await api(`/api/stories/${sid}`)));
      input.value = m.content;
      render();
      drawChapter();
      input.focus();
      toast('Riscrivi la tua mossa: il suo interesse è tornato com\'era');
    } catch (err) { fail(err); }
  };
  $('#video').onclick = () => videoDialog();
  $('#sug').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.innerHTML = '<span class="spinner"></span> Idee…';
    try {
      const { replies } = await api(`/api/stories/${encodeURIComponent(id)}/suggest`, { method: 'POST' });
      const box = $('#sugg');
      box.innerHTML = replies.map((r) => `<button>${esc(r)}</button>`).join('');
      box.hidden = false;
      box.onclick = (ev) => { const x = ev.target.closest('button'); if (x) { input.value = x.textContent; box.hidden = true; input.focus(); input.oninput(); } };
    } catch (err) { fail(err); }
    b.disabled = false;
    b.textContent = '💡 Suggerisci';
  };

  list.onclick = async (e) => {
    const card = e.target.closest('.mcard');
    if (card) {
      const x = current.story.media.find((m) => m.id === card.dataset.media);
      const a = e.target.closest('[data-mact]');
      if (x && a) mediaAction(a.dataset.mact, x).catch(fail);
      else if (x?.url) showMedia(x);
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) {
      const msg = e.target.closest('.msg');
      if (msg && !e.target.closest('a')) list.querySelectorAll('.msg.open').forEach((x) => { if (x !== msg) x.classList.remove('open'); });
      msg?.classList.toggle('open');
      return;
    }
    if (b.dataset.act === 'voice') return playVoice(b.closest('.msg').dataset.id).catch(fail);
    if (current.stop) return;
    const mid = b.closest('.msg').dataset.id;
    const m = current.story.messages.find((x) => x.id === mid);
    const act = b.dataset.act;
    try {
      if (act === 'regen') run(`/api/stories/${encodeURIComponent(id)}/regenerate`, {}, { replaceLast: true });
      else if (act === 'prev' || act === 'next') {
        const at = m.variants.indexOf(m.content) + (act === 'prev' ? -1 : 1);
        Object.assign(m, await api(`/api/stories/${encodeURIComponent(id)}/messages/${mid}/variant`, { method: 'POST', body: { index: at } }));
        render();
      } else if (act === 'edit') {
        const el = openModal(`<div class="inner"><h3>Correggi il messaggio</h3><textarea id="ed" style="min-height:200px">${esc(m.content)}</textarea><div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">Salva</button></div></div>`);
        el.querySelector('#ok').onclick = async () => {
          try { Object.assign(m, await api(`/api/stories/${encodeURIComponent(id)}/messages/${mid}`, { method: 'PUT', body: { content: el.querySelector('#ed').value } })); closeModal(); render(); } catch (err) { fail(err); }
        };
      } else if (act === 'rewind') {
        const i = current.story.messages.indexOf(m);
        const n = current.story.messages.length - i;
        if (!confirm(n > 1 ? `Togliere questo messaggio e i ${n - 1} dopo?` : 'Togliere questo messaggio?')) return;
        await api(`/api/stories/${encodeURIComponent(id)}/messages/${mid}`, { method: 'DELETE' });
        current.story.messages = current.story.messages.slice(0, i);
        const gone = new Set(current.story.messages.map((x) => x.id));
        current.story.media = current.story.media.filter((x) => gone.has(x.messageId));
        if (m.role === 'user' && !input.value) input.value = m.content;
        try { current.story.options = (await api(`/api/stories/${sid}`)).options; } catch {}
        flash = null;
        render();
        drawChapter();
      }
    } catch (err) { fail(err); }
  };

  $('#menu-btn').onclick = (e) => {
    e.stopPropagation();
    const old = $('.menu');
    if (old) { old.remove(); return; }
    $('.story').insertAdjacentHTML('beforeend', `<div class="menu">
      <button data-m="notes">📝 Cose da ricordare</button>
      <button data-m="challenge">🎯 Sfida: ${current.story.options.challenge ? esc(current.story.options.challenge.label) : 'spenta'}</button>
      ${mediaInfo.photo ? `<button data-m="auto">${current.story.options.autoPhoto ? '✅' : '⬜'} Foto automatiche nei momenti chiave</button>` : ''}
      <button data-m="gallery">🖼 Galleria della storia</button>
      ${current.story.options.scene ? '<button data-m="scene">🧭 Dove siete adesso</button>' : ''}
      <button data-m="level">🔥 Intensità</button>
      ${story.character ? '<button data-m="char">👤 Altri scenari con questo personaggio</button>' : ''}
      <button data-m="del" style="color:var(--err)">🗑 Elimina la storia</button></div>`);
    const menu = $('.menu');
    const away = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', away); } };
    document.addEventListener('click', away);
    menu.onclick = async (ev) => {
      const k = ev.target.closest('[data-m]')?.dataset.m;
      if (!k) return;
      menu.remove();
      if (k === 'char') location.hash = `#/c/${c.id}`;
      else if (k === 'gallery') storyGallery();
      else if (k === 'challenge') {
        const now = current.story.options.challenge?.difficulty || '';
        const el = openModal(`<div class="inner"><h3>🎯 Modalità sfida</h3><p class="sub">${MODE_NOTE.sfida}</p>
          <div class="chips" id="cd"><button class="chip${now ? '' : ' on'}" data-d="">📖 Spenta</button>${Object.entries(DIFF).map(([k2, d]) => `<button class="chip${k2 === now ? ' on' : ''}" data-d="${k2}" title="${esc(d.hint)}">${d.label}</button>`).join('')}</div>
          <p class="note">Cambiarla fa ripartire l'interesse da capo.</p>
          <div class="foot"><button class="btn" data-close>Chiudi</button></div></div>`);
        el.querySelector('#cd').onclick = async (ev2) => {
          const b = ev2.target.closest('[data-d]');
          if (!b || b.dataset.d === now) return;
          try {
            const r = await api(`/api/stories/${sid}`, { method: 'PATCH', body: { challenge: b.dataset.d || null } });
            current.story.options = r.options;
            flash = null;
            closeModal();
            drawChapter();
            toast(b.dataset.d ? `Sfida ${DIFF[b.dataset.d].label}: conquistala!` : 'Sfida spenta: storia libera');
          } catch (err) { fail(err); }
        };
      }
      else if (k === 'auto') {
        try {
          const r = await api(`/api/stories/${sid}`, { method: 'PATCH', body: { autoPhoto: !current.story.options.autoPhoto } });
          current.story.options = r.options;
          toast(r.options.autoPhoto ? 'Foto automatiche accese: arrivano da sole nei momenti chiave della storia' : 'Foto automatiche spente: le chiedi tu con il pulsante');
        } catch (err) { fail(err); }
      } else if (k === 'scene') {
        const sc = current.story.options.scene;
        openModal(`<div class="inner"><h3>🧭 Dove siete adesso</h3><p class="sub">Quello che ${esc(c.name)} ricorda della scena (si aggiorna da solo ogni pochi messaggi, e lo usano anche le foto).</p>
          <div class="facts">${sc.place ? `<div>📍 ${esc(sc.place)}</div>` : ''}${sc.outfit ? `<div>👗 ${esc(sc.outfit)}</div>` : ''}${sc.activity ? `<div>🎬 ${esc(sc.activity)}</div>` : ''}</div>
          <div class="foot"><button class="btn" data-close>Chiudi</button></div></div>`);
      }
      else if (k === 'notes') {
        const el = openModal(`<div class="inner"><h3>Cose da ricordare</h3><p class="sub">${esc(c.name)} le tiene sempre presenti in questa storia: nomi, fatti, promesse, come vuoi che vada.</p><textarea id="nt" style="min-height:160px" maxlength="2000">${esc(current.story.notes)}</textarea><div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">Salva</button></div></div>`);
        el.querySelector('#ok').onclick = async () => {
          try { Object.assign(current.story, await api(`/api/stories/${encodeURIComponent(id)}`, { method: 'PATCH', body: { notes: el.querySelector('#nt').value } })); closeModal(); toast('Salvato'); } catch (err) { fail(err); }
        };
      } else if (k === 'level') {
        let level = current.story.level;
        const el = openModal(`<div class="inner"><h3>Intensità</h3><p class="sub">Vale dai prossimi messaggi.</p>${levelPicker(story.cap, level)}<div class="foot"><button class="btn" data-close>Annulla</button><button class="btn primary" id="ok">Salva</button></div></div>`);
        bindLevels(el, (l) => { level = l; });
        el.querySelector('#ok').onclick = async () => {
          try { Object.assign(current.story, await api(`/api/stories/${encodeURIComponent(id)}`, { method: 'PATCH', body: { level } })); $('#lvl').textContent = LEVELS[current.story.level]; closeModal(); } catch (err) { fail(err); }
        };
      } else if (k === 'del') {
        if (!confirm('Eliminare questa storia? Non si può tornare indietro.')) return;
        try { await api(`/api/stories/${encodeURIComponent(id)}`, { method: 'DELETE' }); location.hash = '#/storie'; } catch (err) { fail(err); }
      }
    };
  };

  render();
  drawChapter();
  pollMedia();
  // storia appena creata: il personaggio apre la scena
  if (!story.messages.length && story.character) run(`/api/stories/${encodeURIComponent(id)}/opening`);
  else input.focus();
}

// ---- Impostazioni ----
async function settingsPage() {
  setTab('settings');
  const [{ models, current: model, default: def }, status] = await Promise.all([api('/api/models'), api('/api/status')]);
  const p = me.profile || {};
  view.innerHTML = `<header class="page-head"><h1>Impostazioni</h1><p class="sub">Sei entrato come <b>${esc(me.displayName)}</b>.</p></header>
    <div class="panel"><h3>🧠 Modello di chat</h3><p>Il modello di Ollama che scrive le storie. ${status.ollama ? '' : '<b style="color:var(--err)">Ollama non risponde.</b>'}</p>
      <select id="model">${(models.length ? models : [{ name: model, label: model }]).map((m) => `<option value="${esc(m.name)}" ${m.name === model ? 'selected' : ''}>${esc(m.label)}${m.name === def ? ' (predefinito)' : ''}</option>`).join('')}</select></div>
    <div class="panel"><h3>🙂 Come ti chiamano</h3><p>${p.name ? `Nome: <b>${esc(p.name)}</b>` : 'Nessun nome nel profilo.'}${p.gender ? ` · ${esc(p.gender)}` : ''}</p><p>Il profilo si cambia in ChatBz (http://localhost:3100), e vale anche qui.</p></div>
    <div class="panel"><h3>📷 Foto e video</h3><p>${status.media.photo ? `Attivi su ComfyUI: foto${status.media.video ? ' e video' : ' (i video no: manca il workflow)'}, con le stesse regole delle foto di ChatBz. Il filtro non supera mai l'intensità della storia.` : esc(status.media.reason)}</p></div>
    <button class="btn danger" id="logout">Esci</button>`;
  $('#model').onchange = async (e) => { try { await api('/api/settings', { method: 'PUT', body: { model: e.target.value } }); toast('Modello cambiato'); } catch (err) { fail(err); } };
  $('#logout').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); me = null; showLogin(); };
}

// ---- Navigazione ----
async function route() {
  if (!me) return;
  if (current?.stop) current.stop();
  current = null;
  closeModal();
  const h = location.hash.replace(/^#\/?/, '');
  const [page, id] = h.split('/');
  try {
    if (page === 'c' && id) await characterPage(decodeURIComponent(id));
    else if (page === 's' && id) await storyPage(decodeURIComponent(id));
    else if (page === 'storie') await storiesPage();
    else if (page === 'impostazioni') await settingsPage();
    else await explore();
  } catch (e) {
    if (me) view.innerHTML = `<div class="empty">${esc(e.message)}<br><br><a class="link" href="#/">Torna a Esplora</a></div>`;
  }
  window.scrollTo(0, 0);
}

async function pollStatus() {
  if (!me) return;
  try {
    const s = await api('/api/status');
    $('#status').className = `status ${s.ollama ? 'ok' : 'down'}`;
    $('#status').title = s.ollama ? `Ollama acceso · ${s.model}` : 'Ollama non risponde: le storie non possono andare avanti';
  } catch {}
}

async function start() {
  $('#top').hidden = false;
  $('#bottom').hidden = false;
  meta = await api('/api/meta').catch(() => null);
  route();
  pollStatus();
}

window.addEventListener('hashchange', route);
setInterval(pollStatus, 30000);
api('/api/auth/me').then((r) => { me = r.user; start(); }).catch(() => {});
