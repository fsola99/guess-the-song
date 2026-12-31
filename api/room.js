import { load, save } from '../lib/store.js';
import { actions, auth, cleanCode, createRoom, GameError, join, newCode, view } from '../lib/game.js';

async function create(body) {
  for (let i = 0; i < 8; i++) {
    const code = newCode();
    const room = createRoom(code);
    const me = join(room, body.name);
    if (await save(code, 0, room)) return { token: me.token, view: view(room, me, 1, Date.now()) };
  }
  throw new GameError('No se pudo crear la sala. Probá de nuevo.', 503);
}

async function run(body, now) {
  const { action } = body;
  if (action === 'create') return create(body);

  const code = cleanCode(body.code);
  for (let attempt = 0; attempt < 25; attempt++) {
    const found = code.length === 4 ? await load(code) : null;
    if (!found) throw new GameError(`No existe la sala ${code || 'sin código'}. Revisá el código.`, 404, 'out');
    const { v, room } = found;

    if (action === 'state') {
      const me = auth(room, body.id, body.token);
      const t = Date.now();
      return v === body.v ? { same: true, now: t } : { view: view(room, me, v, t) };
    }

    let me;
    if (action === 'join') me = join(room, body.name);
    else {
      me = auth(room, body.id, body.token);
      if (!Object.hasOwn(actions, action)) throw new GameError('Acción desconocida.');
      actions[action](room, me, body, now);
    }
    if (await save(code, v, room)) {
      if (action === 'leave') return { left: true };
      return { token: action === 'join' ? me.token : undefined, view: view(room, me, v + 1, Date.now()) };
    }
    // Otra persona escribió justo antes: se relee y se intenta de nuevo.
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 25));
  }
  throw new GameError('La sala está muy ocupada. Probá de nuevo.', 503);
}

export default async function handler(req, res) {
  const now = Date.now();
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usá POST.' });
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== 'object') throw new GameError('Pedido vacío.');
    return res.status(200).json(await run(body, now));
  } catch (e) {
    if (!(e instanceof GameError)) console.error(e);
    const known = e instanceof GameError || e.status;
    return res.status(e.status || 500).json({ error: known ? e.message : 'Falló el servidor. Probá de nuevo.', kind: e.kind });
  }
}
