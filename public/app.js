const $ = (s) => document.querySelector(s);
const app = $('#app'), bar = $('#bar'), sheet = $('#sheet');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pts = (n) => plural(n, 'punto', 'puntos');

/* Memoria del navegador (puede estar bloqueada: el juego sigue igual) */
const disk = {
  get(k) { try { return JSON.parse(localStorage.getItem(`tema:${k}`)); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem(`tema:${k}`) : localStorage.setItem(`tema:${k}`, JSON.stringify(v)); } catch {} },
};

const urlCode = () => (new URLSearchParams(location.search).get('s') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
let session = null;   // { code, id, token }
let view = null;      // última foto de la sala que mandó el servidor
let clock = { offset: 0, rtt: Infinity };
let pressed = false, busy = false, failures = 0;
const dj = { q: '', songs: null, state: '', track: null };

const serverNow = () => Date.now() + clock.offset;
const who = (id) => view.players.find((p) => p.id === id);
const me = () => who(view.me);
const isMod = () => view.me === view.mod;
const isHost = () => view.me === view.host;
const isOut = () => view.rules.wrong === 'out' && view.tried.includes(view.me);
const canPress = () => view?.phase === 'open' && !isMod() && !pressed && !view.buzzed && !isOut();

/* ---------- Servidor ---------- */
async function api(action, data = {}) {
  const t0 = Date.now();
  let res, body;
  try {
    res = await fetch('/api/room', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...session, ...data }), signal: AbortSignal.timeout(9000),
    });
    body = await res.json();
  } catch {
    throw Object.assign(new Error('No hay conexión con el juego. Probá de nuevo.'), { network: true });
  }
  if (!res.ok) throw Object.assign(new Error(body.error || 'Algo falló.'), { kind: body.kind, status: res.status });
  // Diferencia entre este reloj y el del servidor; vale la medición más rápida.
  const now = body.now ?? body.view?.now, rtt = Date.now() - t0;
  if (now && rtt < clock.rtt) clock = { rtt, offset: now - (t0 + rtt / 2) };
  return body;
}

function enter(body) {
  session = { code: body.view.code, id: body.view.me, token: body.token };
  disk.set(`sala:${session.code}`, session);
  disk.set('ultima', session.code);
  history.replaceState(null, '', `/?s=${session.code}`);
  view = null;
  apply(body.view);
  schedule();
}

function exit(message) {
  if (session) { disk.set(`sala:${session.code}`, null); disk.set('ultima', null); }
  session = view = null;
  pressed = false;
  player.pause();
  clearTimeout(timer);
  if (sheet.open) sheet.close();
  history.replaceState(null, '', '/');
  offline(false);
  render();
  if (message) toast(message);
}

async function act(action, data) {
  if (busy) return;
  busy = true;
  try {
    const body = await api(action, data);
    if (body.left) exit(); else if (body.view) apply(body.view);
  } catch (e) {
    if (e.kind === 'out') exit(e.message); else toast(e.message);
  } finally { busy = false; }
}

let timer, polling = false;
function pace() {
  if (!view) return 1500;
  if (view.settling) return 250;
  if (view.phase === 'open') return isMod() ? 500 : 800;
  return view.phase === 'end' ? 3000 : 1300;
}
function schedule(ms = pace()) { clearTimeout(timer); if (session) timer = setTimeout(poll, ms); }
async function poll() {
  if (polling || !session) return;
  // Con la pestaña tapada solo sigue quien modera, para avisarle cuando alguien toca.
  if (document.hidden && !(view?.phase === 'open' && isMod())) return;
  polling = true;
  const mine = session;
  try {
    const body = await api('state', { v: view?.settling ? undefined : view?.v });
    if (mine === session && body.view) apply(body.view);
    failures = 0;
  } catch (e) {
    if (mine === session) { if (e.kind === 'out') exit(e.message); else failures++; }
  } finally {
    polling = false;
    offline(failures > 1);
    schedule(failures ? Math.min(1000 * failures, 4000) : undefined);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { clearTimeout(timer); poll(); awake(); } });
window.addEventListener('online', () => { clearTimeout(timer); poll(); });

function apply(next) {
  if (view && next.v < view.v) return; // llegó tarde, ya hay algo más nuevo
  const prev = view;
  view = next;
  const touched = (v) => v?.phase === 'open' && (v.settling || v.queue.length > 0);
  const newTurn = !prev || prev.phase !== view.phase || prev.round !== view.round || prev.song !== view.song || prev.mod !== view.mod;
  if (isMod() && touched(view) && !touched(prev)) { player.pause(); tone([660, 880], .16); }
  if (newTurn && view.phase !== 'open') pressed = false;
  if (newTurn && view.phase === 'prep') {
    player.stop();
    Object.assign(dj, { q: '', songs: null, state: '', track: null });
    if (isMod() && prev) navigator.vibrate?.([80, 60, 80]);
  }
  if (!isMod()) player.stop();
  if (view.phase !== 'lobby') awake();
  render();
}

/* ---------- Sonido ---------- */
let ctx;
function unlock() {
  try { ctx ??= new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); } catch {}
}
addEventListener('pointerdown', unlock, { capture: true });
function tone(notes, len) {
  if (!ctx) return;
  notes.forEach((hz, i) => {
    const t = ctx.currentTime + i * len, osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'square'; osc.frequency.value = hz;
    gain.gain.setValueAtTime(.22, t); gain.gain.exponentialRampToValueAtTime(.001, t + len * 1.6);
    osc.connect(gain).connect(ctx.destination); osc.start(t); osc.stop(t + len * 1.7);
  });
}

const audio = new Audio();
const player = {
  play() {
    const url = view?.track?.preview || dj.track?.preview;
    if (!url) return;
    if (audio.src !== url) audio.src = url;
    audio.play().catch((e) => { if (e.name !== 'AbortError') toast('No se pudo reproducir. Poné el tema desde otra app y seguí igual.'); });
  },
  pause() { if (!audio.paused) audio.pause(); },
  stop() { if (audio.getAttribute('src')) { audio.pause(); audio.removeAttribute('src'); } },
};
for (const e of ['play', 'pause', 'ended']) audio.addEventListener(e, () => render());

let lock;
async function awake() {
  try { if (session && !document.hidden && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen'); } catch {}
}

/* ---------- El botón ---------- */
async function press() {
  if (!canPress()) return;
  const at = serverNow();
  pressed = true;
  const i = view.players.findIndex((p) => p.id === view.me);
  tone([330 + i * 55, 220 + i * 40], .22);
  navigator.vibrate?.(120);
  render();
  for (let i = 0; ; i++) {
    try { const body = await api('buzz', { at }); pressed = false; apply(body.view); return; } catch (e) {
      if (e.network && i < 3) continue;
      pressed = false;
      if (e.kind === 'out') return exit(e.message);
      if (e.status !== 409) toast(e.message);
      render(); clearTimeout(timer); poll(); return;
    }
  }
}

/* ---------- Pantallas ---------- */
const dot = (p) => `<span class="dot" style="--c:${p.color}"></span>`;
const btn = (action, label, cls = '', attrs = '') => `<button type="button" class="btn ${cls}" data-act="${action}" ${attrs}>${label}</button>`;
const link = (action, label, cls = '') => `<button type="button" class="link ${cls}" data-act="${action}">${label}</button>`;
const head = (title, sub = '', cls = '') => `<div class="head ${cls}"><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>`;

function disc({ label = '', color, art, spin, ready, button, small, id = 'disc' }) {
  const cls = `disc ${spin ? 'spin' : ''} ${ready ? 'ready' : ''} ${art ? 'art' : ''} ${button && !ready ? 'off' : ''} ${label.length > 4 ? 'long' : ''} ${small ? 'small' : ''}`;
  const style = art ? `background-image:url('${esc(art)}')` : `--c:${color || '#ffc72c'}`;
  const inner = `<span class="plate"></span><span class="label" style="${style}"><b>${label}</b></span>`;
  return button ? `<button type="button" id="${id}" class="${cls}" ${ready ? '' : 'aria-disabled="true"'}>${inner}</button>` : `<div class="${cls}" aria-hidden="true">${inner}</div>`;
}

function scores() {
  const rows = [...view.players].sort((a, b) => b.score - a.score);
  return `<ul class="people">${rows.map((p) => `<li>${dot(p)}<span class="who">${esc(p.name)}</span><span class="num">${p.score}</span></li>`).join('')}</ul>`;
}

function order() {
  const rows = view.queue.map((b, i) => {
    const p = who(b.id);
    const gap = i ? `+${(b.gap / 1000).toFixed(2).replace('.', ',')} s` : 'Primero';
    return `<li class="${i ? '' : 'first'}"><span class="num">${i + 1}</span>${dot(p)}<span class="who">${esc(p.name)}</span><span class="num">${gap}</span></li>`;
  });
  const waiting = new Set(view.queue.map((b) => b.id));
  const wrong = view.tried.filter((id) => !waiting.has(id)).map((id) => `<li>${dot(who(id))}<span class="who"><s>${esc(who(id).name)}</s></span><span class="note">Le erró</span></li>`);
  return rows.length || wrong.length ? `<ol class="people" aria-label="Orden en que tocaron">${rows.join('')}${wrong.join('')}</ol>` : '';
}

const clockBox = () => (view.rules.answer ? '<div class="clock" id="clock" role="timer"></div>' : '');

function home() {
  const invited = urlCode(), last = disk.get('ultima');
  const name = `<label>Tu nombre<input id="name" maxlength="14" autocomplete="nickname" placeholder="Fede" enterkeyhint="done"></label>`;
  const top = `${disc({ color: '#ff6b5e' })}`;
  if (invited) return `<div class="home stack">${top}${head('¿Qué tema es?', `Te invitaron a la sala <strong>${invited}</strong>.`)}${name}${btn('join', 'Entrar a la sala', 'main')}${link('nocode', 'Crear otra sala')}</div>`;
  return `<div class="home stack">${top}${head('¿Qué tema es?', 'Suena un tema. El primero que toca, responde.')}
    ${name}${btn('create', 'Crear sala', 'main')}
    <form class="join" id="joinform"><label>O entrá con un código<input id="code" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" enterkeyhint="go"></label><button class="btn">Entrar</button></form>
    ${last && disk.get(`sala:${last}`) ? link('resume', `Volver a la sala ${esc(last)}`) : ''}</div>`;
}

const RULES = [
  ['end', 'Cuándo termina', [['turns', 'Por turnos'], ['points', 'Por puntos']]],
  ['turns', 'Veces que modera cada uno', [[1, '1'], [2, '2'], [3, '3']], (r) => r.end === 'turns'],
  ['points', 'Puntos para ganar', [[5, '5'], [10, '10'], [15, '15']], (r) => r.end === 'points'],
  ['songs', 'Temas por ronda', [[1, '1'], [2, '2'], [3, '3']]],
  ['answer', 'Tiempo para responder', [[5, '5 s'], [10, '10 s'], [15, '15 s'], [0, 'Libre']]],
  ['wrong', 'Si le erra', [['out', 'Queda afuera del tema'], ['retry', 'Puede volver a tocar']]],
  ['penalty', 'Errar resta', [[0, 'No'], [1, '1 punto']]],
  ['bonus', 'Puntos por acertar', [[false, '1 por tema'], [true, '1 tema + 1 artista']]],
];
function rules() {
  const list = RULES.filter(([, , , when]) => !when || when(view.rules));
  if (!isHost()) return `<div class="rules"><h2>Reglas</h2><ul>${list.map(([k, title, opts]) => `<li>${title}: <strong>${opts.find(([v]) => v === view.rules[k])[1].toLowerCase()}</strong></li>`).join('')}</ul></div>`;
  return `<div class="rules">${list.map(([k, title, opts]) => `<fieldset><legend>${title}</legend><div class="seg">${opts.map(([v, text]) =>
    `<button type="button" data-rule="${k}" data-value='${JSON.stringify(v)}' id="r-${k}-${v}" aria-pressed="${view.rules[k] === v}">${text}</button>`).join('')}</div></fieldset>`).join('')}</div>`;
}

function lobby() {
  const n = view.players.length;
  return `<div class="head center"><p>Código de la sala</p><div class="code">${view.code}</div></div>
    ${btn('share', 'Invitar con un link', isHost() && n > 1 ? '' : 'main')}
    <section><h2>${plural(n, 'persona', 'personas')} en la sala</h2>${people()}</section>
    ${rules()}
    <div class="stack foot">${isHost() ? btn('start', n < 2 ? 'Falta que entre alguien' : 'Empezar', 'main', n < 2 ? 'disabled' : '') : `<p class="head center">Esperando que ${esc(who(view.host).name)} empiece.</p>`}</div>`;
}
function people() {
  return `<ul class="people">${view.players.map((p) => `<li>${dot(p)}<span class="who">${esc(p.name)}${p.id === view.me ? ' (vos)' : ''}</span>${
    p.id === view.host ? '<span class="note">Creó la sala</span>' : isHost() ? `<button type="button" data-act="kick" data-who="${p.id}" aria-label="Sacar a ${esc(p.name)}">Sacar</button>` : ''}</li>`).join('')}</ul>`;
}

const cover = (t) => (t.art ? `<img src="${esc(t.art)}" alt="" width="56" height="56">` : '<span class="noart"></span>');

function modPrep() {
  const t = dj.track;
  const picked = t && `<div class="track">${cover(t)}<div><strong>${esc(t.title)}</strong>${esc(t.artist)}</div>${link('change', 'Cambiar')}</div>`;
  const search = `<label>Buscá el tema<input id="q" type="search" autocomplete="off" placeholder="Tema o artista" enterkeyhint="search"></label>
    ${dj.state ? `<p role="status">${dj.state}</p>` : ''}
    ${dj.songs || dj.q.length > 1 ? `<ul class="songs">${(dj.songs || []).map((s, i) => `<li><button type="button" class="song" data-act="pick" data-i="${i}">${cover(s)}<div><strong>${esc(s.title)}</strong>${esc(s.artist)}</div></button></li>`).join('')}
      <li><button type="button" class="song" data-act="manual"><span class="noart"></span><div><strong>Cargar “<span id="typed">${esc(dj.q)}</span>” a mano</strong>La música la ponés vos desde otra app</div></button></li></ul>` : ''}`;
  return `${head('Te toca moderar', t ? 'Solo vos ves el tema.' : 'Buscalo y suena desde acá, o ponelo desde Spotify o YouTube.')}
    ${picked || search}
    <div class="stack foot">${btn('open', t?.preview ? 'Dar play y abrir los botones' : t ? 'Abrir los botones' : 'Abrir los botones sin cargar el tema', t ? 'main' : '')}
    <div class="links">${link('skip', 'Pasar el turno')}</div></div>`;
}

function trackCard() {
  const t = view.track;
  if (!t) return '';
  return `<div class="track">${cover(t)}<div><strong>${esc(t.title)}</strong>${esc(t.artist)}</div>${t.preview ? link(audio.paused ? 'play' : 'pause', audio.paused ? 'Play' : 'Pausa') : ''}</div>`;
}

function modOpen() {
  const first = view.queue[0] && who(view.queue[0].id);
  const undo = view.canUndo ? link('undo', 'Deshacer lo último') : '';
  if (view.settling) return `${head('¡Tocaron!', 'Pará la música.')}`;
  if (!first) return `${head('Botones abiertos', 'Cuando alguien toque, acá aparece el orden.')}${disc({ spin: true, color: me().color })}${trackCard()}${order()}
    <div class="stack foot">${btn('reveal', 'Nadie lo sacó')}<div class="links">${undo}</div></div>`;
  const good = view.rules.bonus
    ? `${btn('right', 'Tema y artista, +2', 'main', 'data-points="2"')}<div class="pair">${btn('right', 'Solo uno, +1', '', 'data-points="1"')}${btn('wrong', 'Le erró')}</div>`
    : `<div class="pair">${btn('wrong', 'Le erró')}${btn('right', 'Acertó', 'main', 'data-points="1"')}</div>`;
  return `${head(`Responde ${esc(first.name)}`)}${clockBox()}${trackCard()}${good}${order()}<div class="links foot">${link('reveal', 'Cortar y mostrar el tema')}${undo}</div>`;
}

function playerTurn() {
  const mod = esc(who(view.mod).name), color = me().color;
  if (view.phase === 'prep') return `${head(`${mod} elige el tema`, 'El botón se abre cuando arranca.', 'center')}${disc({ button: true, label: 'Esperá' })}<section><h2>Puntos</h2>${scores()}</section>`;
  const place = view.queue.findIndex((b) => b.id === view.me);
  const first = view.queue[0] && who(view.queue[0].id);
  const ready = canPress(), spin = !first && !view.settling && !pressed;
  let title = '¿Qué tema es?', sub = 'Tocá apenas lo sepas.', label = 'Tocá';
  if (isOut()) { title = first ? `Responde ${esc(first.name)}` : 'Quedaste afuera'; sub = 'Volvés a jugar en el próximo tema.'; label = 'Afuera'; }
  else if (place === 0) { title = '¡Es tuya!'; sub = 'Decí el tema en voz alta.'; label = '1.º'; }
  else if (first) { title = `Responde ${esc(first.name)}`; sub = place > 0 ? `Si le erra, vas ${place + 1}.º en la fila.` : 'Si creés que le erra, tocá y quedás en la fila.'; if (place > 0) label = `${place + 1}.º`; }
  else if (pressed || view.buzzed) { title = '¡Tocaste!'; sub = 'Viendo quién llegó primero.'; label = 'Listo'; }
  else if (view.settling) { title = '¡Tocaron!'; sub = 'Viendo quién llegó primero.'; }
  return `${head(title, sub, 'center')}${first ? `<div class="head center">${clockBox()}</div>` : ''}${disc({ button: true, ready, spin, label, color })}${order()}`;
}

function reveal() {
  const t = view.track, r = view.result, win = r?.winner && who(r.winner);
  const title = t ? esc(t.title) : win ? `¡Bien, ${esc(win.name)}!` : 'Nadie lo sacó';
  const line = win ? `${esc(win.name)} suma ${pts(r.points)}.` : t ? 'Nadie lo sacó.' : '';
  const next = view.nextMod && who(view.nextMod);
  const label = view.last ? 'Ver quién ganó' : view.nextMod === view.mod ? 'Siguiente tema' : `Siguiente ronda, modera ${esc(next.name)}`;
  const waiting = view.last ? 'Era el último tema.' : view.nextMod === view.me ? 'En la próxima moderás vos.' : `Después modera ${esc(next.name)}.`;
  return `${disc({ small: true, art: t?.art, color: win?.color, spin: isMod() && !audio.paused })}
    ${head(title, `${t?.artist ? `${esc(t.artist)}<br>` : ''}<strong>${line}</strong>`, 'center')}
    <section><h2>Puntos</h2>${scores()}</section>
    <div class="stack foot">${isMod() || isHost() ? btn('next', label, 'main') : `<p class="head center">${waiting}</p>`}
    <div class="links">${isMod() && t?.preview ? link(audio.paused ? 'play' : 'pause', audio.paused ? 'Escuchar el tema' : 'Pausar el tema') : ''}${view.canUndo ? link('undo', 'Deshacer lo último') : ''}</div></div>`;
}

function winners() {
  const top = Math.max(...view.players.map((p) => p.score));
  return top > 0 ? view.players.filter((p) => p.score === top) : [];
}
function end() {
  const win = winners(), names = win.map((p) => esc(p.name));
  const title = !win.length ? 'Nadie sumó puntos' : win.length === 1 ? `¡Ganó ${names[0]}!` : `Empataron ${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
  return `${disc({ small: true, color: win[0]?.color })}${head(title, '', 'center')}<section>${scores()}</section>
    <div class="stack foot">${isHost() ? btn('again', 'Jugar de nuevo', 'main') : `<p class="head center">${esc(who(view.host).name)} puede arrancar otra.</p>`}</div>`;
}

function screen() {
  if (!session) return home();
  if (!view) return `<p class="head center">Entrando a la sala…</p>`;
  if (view.phase === 'lobby') return lobby();
  if (view.phase === 'end') return end();
  if (view.phase === 'reveal') return reveal();
  if (!isMod()) return playerTurn();
  return view.phase === 'prep' ? modPrep() : modOpen();
}

function ground() {
  if (!view) return '';
  if (view.phase === 'open' && view.queue.length) return who(view.queue[0].id).color;
  if (view.phase === 'reveal' && view.result?.winner) return who(view.result.winner)?.color || '';
  if (view.phase === 'end') return winners()[0]?.color || '';
  return '';
}

let shown = '';
function render() {
  const html = screen();
  if (html !== shown) {
    const a = document.activeElement, focus = app.contains(a) && a.id ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
    const kept = {};
    app.querySelectorAll('input[id]').forEach((i) => { kept[i.id] = i.value; });
    app.innerHTML = shown = html;
    app.querySelectorAll('input[id]').forEach((i) => { i.value = i.id === 'q' ? dj.q : kept[i.id] ?? (i.id === 'name' ? disk.get('nombre') || '' : ''); });
    if (focus) { const el = document.getElementById(focus.id); el?.focus({ preventScroll: true }); try { if (focus.s != null) el?.setSelectionRange(focus.s, focus.e); } catch {} }
  }
  const color = ground();
  document.documentElement.style.setProperty('--ground', color || 'var(--yellow)');
  $('meta[name=theme-color]').content = color || '#ffc72c';
  const playing = view && view.phase !== 'lobby';
  bar.hidden = !playing;
  if (playing) {
    const left = `<button type="button" data-act="sheet">Sala ${view.code}</button><span>${view.phase === 'end' ? '' : `Ronda ${view.round}${view.rules.songs > 1 ? `, tema ${view.song} de ${view.rules.songs}` : ''}`}</span><span>${pts(me().score)}</span>`;
    if (bar.innerHTML !== left) bar.innerHTML = left;
  }
  if (sheet.open) openSheet();
  tick();
}

function openSheet() {
  if (!view) return;
  const mod = view.mod && who(view.mod), running = ['prep', 'open'].includes(view.phase);
  const html = `<div class="stack"><div class="head center"><p>Código de la sala</p><div class="code">${view.code}</div></div>
    ${btn('share', 'Invitar con un link', 'main')}<section>${people()}</section>
    ${running && (isHost() || isMod()) ? btn('skip', isMod() ? 'Pasar mi turno de moderar' : `Saltear a ${esc(mod.name)} como moderador`) : ''}
    ${isHost() && view.phase !== 'end' ? btn('finish', 'Terminar la partida') : ''}
    ${btn('close', 'Volver al juego')}${link('leave', 'Salir de la sala', 'danger')}</div>`;
  if (sheet.dataset.html !== html) { sheet.innerHTML = html; sheet.dataset.html = html; }
  if (!sheet.open) sheet.showModal();
}

function tick() {
  const el = $('#clock');
  if (!el || !view?.queue.length) return;
  const left = Math.ceil((view.turnAt + view.rules.answer * 1000 - serverNow()) / 1000);
  const text = left > 0 ? String(Math.min(left, view.rules.answer)) : '¡Tiempo!';
  if (el.textContent !== text) el.textContent = text;
}
setInterval(tick, 200);

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}
function offline(on) { $('#offline').hidden = !on; }

/* ---------- Buscador ---------- */
let searchTimer, searchId = 0;
function search() {
  clearTimeout(searchTimer);
  const id = ++searchId;
  if (dj.q.trim().length < 2) { Object.assign(dj, { songs: null, state: '' }); return render(); }
  dj.state = 'Buscando…'; render();
  searchTimer = setTimeout(async () => {
    let songs = [], state = '';
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(dj.q.trim())}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw 0;
      songs = (await r.json()).songs;
      if (!songs.length) state = 'No apareció nada con eso.';
    } catch { state = 'El buscador no responde. Poné el tema desde otra app y seguí igual.'; }
    if (id !== searchId) return;
    Object.assign(dj, { songs, state }); render();
  }, 450);
}

/* ---------- Acciones ---------- */
async function share() {
  const url = `${location.origin}/?s=${view.code}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: '¿Qué tema es?', text: `Entrá a la sala ${view.code}`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copiado.'); } catch { prompt('Copiá el link:', url); }
}

async function start(action, code) {
  const input = $('#name'), name = input.value.trim();
  if (!name) { input.focus(); return toast('Escribí tu nombre.'); }
  if (action === 'join' && code.length !== 4) { $('#code')?.focus(); return toast('El código tiene 4 letras.'); }
  if (busy) return;
  busy = true;
  disk.set('nombre', name);
  try { enter(await api(action, { name, code })); } catch (e) { toast(e.message); } finally { busy = false; }
}

function resume(code) {
  const saved = disk.get(`sala:${code}`);
  if (!saved) return false;
  session = saved; view = null;
  history.replaceState(null, '', `/?s=${code}`);
  render(); poll();
  return true;
}

const handlers = {
  create: () => start('create'),
  join: () => start('join', urlCode()),
  nocode() { history.replaceState(null, '', '/'); render(); },
  resume: () => resume(disk.get('ultima')),
  share,
  sheet: openSheet,
  close: () => sheet.close(),
  start: () => act('start'),
  pick(el) { dj.track = dj.songs[el.dataset.i]; render(); },
  manual() { dj.track = { title: dj.q.trim(), artist: '' }; render(); },
  change() { dj.track = null; render(); $('#q')?.focus(); },
  open() { player.play(); act('open', { track: dj.track }); }, // el play va primero: iOS lo exige dentro del toque
  play: () => player.play(),
  pause: () => player.pause(),
  right: (el) => act('judge', { ok: true, points: Number(el.dataset.points), who: view.queue[0]?.id }),
  wrong() {
    if (view.queue.length === 1) player.play(); // no queda nadie en la fila: sigue la música
    act('judge', { ok: false, who: view.queue[0]?.id });
  },
  reveal: () => act('reveal'),
  undo: () => act('undo'),
  next: () => act('next'),
  skip() { if (sheet.open) sheet.close(); act('skip'); },
  finish() { if (confirm('¿Terminar la partida y mostrar los puntos?')) { sheet.close(); act('finish'); } },
  again: () => act('again'),
  kick(el) { const p = who(el.dataset.who); if (p && confirm(`¿Sacar a ${p.name} de la sala?`)) act('kick', { who: p.id }); },
  leave() { if (confirm('¿Salir de la sala? Perdés tus puntos.')) act('leave'); },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act], [data-rule], #disc');
  if (e.target === sheet) return sheet.close();
  if (!el || el.disabled) return;
  if (el.id === 'disc') { if (e.detail === 0) press(); return; } // teclado; el dedo entra por pointerdown
  if (el.dataset.rule) return act('rules', { rules: { [el.dataset.rule]: JSON.parse(el.dataset.value) } });
  handlers[el.dataset.act]?.(el);
});
document.addEventListener('pointerdown', (e) => { if (e.button === 0 && e.target.closest('#disc')) press(); });
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat && !sheet.open && canPress() && !e.target.closest('input, button')) { e.preventDefault(); press(); }
  if (e.key === 'Enter' && e.target.id === 'name' && urlCode()) start('join', urlCode());
});
document.addEventListener('submit', (e) => { e.preventDefault(); start('join', $('#code').value.toUpperCase().replace(/[^A-Z]/g, '')); });
document.addEventListener('input', (e) => { if (e.target.id === 'q') { dj.q = e.target.value; search(); } });

if (!(urlCode() && resume(urlCode()))) render();
