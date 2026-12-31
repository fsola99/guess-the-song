// Reglas del juego. Todo pasa por acá: el navegador solo pide y muestra.
import { randomBytes, randomInt } from 'node:crypto';

export const SETTLE = 600;       // ms que se espera al primer toque antes de mostrar el orden
const MAX_LAG = 1500;            // atraso de red máximo que se le reconoce a alguien
const MAX_PLAYERS = 16;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const COLORS = ['#ff6b5e', '#4cc9f0', '#6fdc8c', '#ff9bd2', '#b79cff', '#ff8a3d', '#3ddbc4', '#d3e04f', '#ffffff', '#d9a87c', '#9db8ff', '#f2a0a0'];

const RULES = {
  end: ['turns', 'points'],
  turns: [1, 2, 3],
  points: [5, 10, 15],
  songs: [1, 2, 3],
  answer: [0, 5, 10, 15],
  wrong: ['out', 'retry'],
  penalty: [0, 1],
  bonus: [false, true],
};
const DEFAULTS = { end: 'turns', turns: 2, points: 10, songs: 1, answer: 10, wrong: 'out', penalty: 0, bonus: false };

export class GameError extends Error {
  constructor(message, status = 400, kind) { super(message); this.status = status; this.kind = kind; }
}
const fail = (message, status, kind) => { throw new GameError(message, status, kind); };
const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const newCode = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
export const cleanCode = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

export function createRoom(code) {
  return { code, host: null, rules: { ...DEFAULTS }, phase: 'lobby', round: 0, song: 0, mod: null, players: [], ...cleanTurn() };
}

const cleanTurn = () => ({ track: null, queue: [], tried: [], firstAt: null, turnAt: null, openedAt: null, result: null, undo: null });

export function join(room, name) {
  name = text(name, 14);
  if (!name) fail('Escribí tu nombre.');
  if (room.players.length >= MAX_PLAYERS) fail(`La sala está llena (${MAX_PLAYERS} personas).`);
  if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) fail(`Ya hay alguien que se llama ${name}. Probá con otro nombre.`);
  const color = COLORS.find((c) => !room.players.some((p) => p.color === c)) || COLORS[room.players.length % COLORS.length];
  const player = {
    id: randomBytes(5).toString('hex'),
    token: randomBytes(16).toString('hex'),
    name, color, score: 0,
    // Quien llega tarde no debe los turnos que ya pasaron.
    dj: room.players.length ? Math.min(...room.players.map((p) => p.dj)) : 0,
  };
  room.players.push(player);
  room.host ??= player.id;
  return player;
}

export function auth(room, id, token) {
  const me = room.players.find((p) => p.id === id);
  if (!me || me.token !== token) fail('Ya no estás en esta sala.', 403, 'out');
  return me;
}

const get = (room, id) => room.players.find((p) => p.id === id);

// Modera quien menos veces lo hizo; a igualdad, el que sigue en la lista.
function nextMod(room, afterId, dj = (p) => p.dj) {
  const list = room.players;
  const from = list.findIndex((p) => p.id === afterId);
  const order = list.map((_, i) => list[(from + 1 + i) % list.length]);
  const least = Math.min(...order.map(dj));
  return order.find((p) => dj(p) === least);
}

function isLast(room) {
  const { rules } = room;
  if (rules.end === 'points') return room.players.some((p) => p.score >= rules.points);
  return room.song >= rules.songs && room.players.every((p) => p.dj + (p.id === room.mod ? 1 : 0) >= rules.turns);
}

function startTurn(room, mod) {
  Object.assign(room, cleanTurn(), { phase: 'prep', mod: mod.id, song: 1 });
}

function snapshot(room) {
  const { phase, queue, tried, firstAt, turnAt, result } = room;
  return structuredClone({ phase, queue, tried, firstAt, turnAt, result, scores: room.players.map((p) => [p.id, p.score]) });
}

function remove(room, id, now) {
  const wasMod = room.mod === id;
  const heir = wasMod && room.players.length > 1 ? nextMod(room, id, (p) => (p.id === id ? Infinity : p.dj)) : null;
  const wasFirst = room.queue[0]?.id === id;
  room.players = room.players.filter((p) => p.id !== id);
  room.queue = room.queue.filter((b) => b.id !== id);
  room.tried = room.tried.filter((x) => x !== id);
  room.undo = null;
  if (wasFirst) { room.turnAt = now; if (!room.queue.length) room.firstAt = null; }
  if (room.host === id) room.host = room.players[0]?.id ?? null;
  if (room.phase === 'lobby' || room.phase === 'end') return;
  if (room.players.length < 2) toLobby(room);
  else if (wasMod) startTurn(room, heir);
}

function toLobby(room) {
  Object.assign(room, cleanTurn(), { phase: 'lobby', round: 0, song: 0, mod: null });
  for (const p of room.players) { p.score = 0; p.dj = 0; }
}

function cleanTrack(t) {
  if (!t || typeof t !== 'object') return null;
  const media = (u) => (/^https:\/\/[\w.-]+\.(mzstatic\.com|apple\.com|dzcdn\.net|deezer\.com)\/[^\s"'<>]*$/.test(u || '') ? String(u).slice(0, 600) : null);
  const track = { title: text(t.title, 120), artist: text(t.artist, 120), art: media(t.art), preview: media(t.preview) };
  return track.title ? track : null;
}

// Cada acción modifica la sala o tira GameError. now = hora en que llegó el pedido.
export const actions = {
  rules(room, me, body) {
    if (me.id !== room.host) fail('Las reglas las cambia quien creó la sala.');
    if (room.phase !== 'lobby') fail('Las reglas se cambian antes de empezar.');
    for (const [k, options] of Object.entries(RULES)) if (options.includes(body.rules?.[k])) room.rules[k] = body.rules[k];
  },

  start(room, me) {
    if (me.id !== room.host) fail('Arranca quien creó la sala.');
    if (room.phase !== 'lobby') return;
    if (room.players.length < 2) fail('Hacen falta al menos 2 personas.');
    room.round = 1;
    startTurn(room, get(room, room.host));
  },

  open(room, me, body, now) {
    if (me.id !== room.mod) fail('Ahora modera otra persona.');
    if (room.phase !== 'prep') return;
    Object.assign(room, cleanTurn(), { phase: 'open', track: cleanTrack(body.track), openedAt: now });
  },

  buzz(room, me, body, now) {
    if (room.phase !== 'open') fail('Los botones están cerrados.', 409);
    if (me.id === room.mod) fail('Quien modera no toca.');
    if (room.queue.some((b) => b.id === me.id)) return;
    if (room.rules.wrong === 'out' && room.tried.includes(me.id)) fail('Ya arriesgaste en este tema.', 409);
    // Vale cuándo tocaste, no cuándo llegó el aviso. Se acota para que nadie gane por reloj corrido.
    const claimed = Number.isFinite(body.at) ? body.at : now;
    let t = Math.min(now, Math.max(claimed, now - MAX_LAG, room.openedAt));
    if (!room.queue.length) {
      room.firstAt = now;
      room.turnAt = now + SETTLE;
    } else if (now - room.firstAt > SETTLE) {
      t = Math.max(t, room.queue.at(-1).t); // el orden ya se mostró: va al final
    }
    room.queue.push({ id: me.id, t });
    room.queue.sort((a, b) => a.t - b.t);
    room.undo = null;
  },

  judge(room, me, body, now) {
    if (me.id !== room.mod) fail('Decide quien modera.');
    const first = room.queue[0];
    if (room.phase !== 'open' || !first || first.id !== body.who) fail('Eso ya se resolvió.', 409);
    if (now - room.firstAt < SETTLE) fail('Esperá un segundo, está entrando el orden.', 409);
    const undo = snapshot(room);
    const player = get(room, first.id);
    if (body.ok) {
      const points = room.rules.bonus && body.points === 2 ? 2 : 1;
      player.score += points;
      room.result = { winner: player.id, points };
      room.phase = 'reveal';
    } else {
      player.score -= room.rules.penalty;
      room.queue.shift();
      if (!room.tried.includes(player.id)) room.tried.push(player.id);
      room.turnAt = now;
      if (!room.queue.length) room.firstAt = null;
      const canPlay = room.players.some((p) => p.id !== room.mod && !room.tried.includes(p.id));
      if (room.rules.wrong === 'out' && !canPlay) { room.phase = 'reveal'; room.result = { winner: null, points: 0 }; }
    }
    room.undo = undo;
  },

  reveal(room, me) {
    if (me.id !== room.mod) fail('Decide quien modera.');
    if (room.phase !== 'open') return;
    const undo = snapshot(room);
    room.phase = 'reveal';
    room.result = { winner: null, points: 0 };
    room.undo = undo;
  },

  undo(room, me, body, now) {
    if (me.id !== room.mod) fail('Decide quien modera.');
    if (!room.undo) return;
    const { scores, ...rest } = room.undo;
    Object.assign(room, rest, { undo: null });
    for (const [id, score] of scores) { const p = get(room, id); if (p) p.score = score; }
    if (room.queue.length) room.turnAt = now;
  },

  next(room, me) {
    if (me.id !== room.mod && me.id !== room.host) fail('Sigue quien modera.');
    if (room.phase !== 'reveal') return;
    if (isLast(room)) { Object.assign(room, cleanTurn(), { phase: 'end' }); return; }
    if (room.song < room.rules.songs) { Object.assign(room, cleanTurn(), { phase: 'prep', song: room.song + 1 }); return; }
    get(room, room.mod).dj += 1;
    room.round += 1;
    startTurn(room, nextMod(room, room.mod));
  },

  // Pasar el turno cuenta como haber moderado, para no volver a caer enseguida.
  skip(room, me) {
    if (me.id !== room.mod && me.id !== room.host) fail('Solo puede pasar el turno quien modera o quien creó la sala.');
    if (room.phase !== 'prep' && room.phase !== 'open') return;
    get(room, room.mod).dj += 1;
    if (room.rules.end === 'turns' && room.players.every((p) => p.dj >= room.rules.turns)) { Object.assign(room, cleanTurn(), { phase: 'end' }); return; }
    startTurn(room, nextMod(room, room.mod));
  },

  kick(room, me, body, now) {
    if (me.id !== room.host) fail('Solo puede sacar gente quien creó la sala.');
    if (body.who !== me.id && get(room, body.who)) remove(room, body.who, now);
  },

  leave(room, me, body, now) { remove(room, me.id, now); },

  finish(room, me) {
    if (me.id !== room.host) fail('Termina quien creó la sala.');
    if (room.phase !== 'lobby') Object.assign(room, cleanTurn(), { phase: 'end' });
  },

  again(room, me) {
    if (me.id !== room.host) fail('Arranca quien creó la sala.');
    if (room.phase === 'end') toLobby(room);
  },
};

// Lo que ve cada persona: sin claves ajenas y sin el tema hasta que se revela.
export function view(room, me, v, now) {
  const isMod = me.id === room.mod;
  const settling = room.phase === 'open' && room.queue.length > 0 && now - room.firstAt < SETTLE;
  const shown = settling ? [] : room.queue;
  const base = shown[0]?.t;
  const { track } = room;
  const last = room.phase === 'reveal' && isLast(room);
  const seesTrack = track && (isMod || room.phase === 'reveal');
  return {
    v, now, code: room.code, me: me.id, host: room.host, mod: room.mod, phase: room.phase, round: room.round, song: room.song,
    rules: room.rules,
    players: room.players.map(({ id, name, color, score, dj }) => ({ id, name, color, score, dj })),
    settling,
    buzzed: room.queue.some((b) => b.id === me.id),
    queue: shown.map((b) => ({ id: b.id, gap: b.t - base })),
    tried: room.tried,
    turnAt: room.turnAt,
    track: seesTrack ? { title: track.title, artist: track.artist, art: track.art, preview: isMod ? track.preview : null } : null,
    result: room.result,
    canUndo: isMod && !!room.undo,
    last,
    nextMod: room.phase === 'reveal' && !last ? (room.song < room.rules.songs ? room.mod : nextMod(room, room.mod, (p) => p.dj + (p.id === room.mod ? 1 : 0)).id) : null,
  };
}
