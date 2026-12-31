// Guarda cada sala como "version|json". Escribir exige que la versión no haya
// cambiado desde la lectura, así dos toques simultáneos nunca se pisan.
const TTL = 60 * 60 * 12; // 12 h sin actividad y la sala se borra

const CAS = `
local cur = redis.call('GET', KEYS[1])
local ver = '0'
if cur then ver = string.match(cur, '^(%d+)|') end
if ver ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;

// Vercel arma los nombres según la integración y el prefijo que hayas elegido.
function credentials() {
  const env = process.env;
  const pairs = [['KV_REST_API_URL', 'KV_REST_API_TOKEN'], ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']];
  for (const [url, token] of pairs) if (env[url] && env[token]) return { url: env[url], token: env[token] };
  for (const name of Object.keys(env)) {
    if (!/(KV_REST_API|REDIS_REST)_URL$/.test(name)) continue;
    const token = env[name.replace(/URL$/, 'TOKEN')];
    if (env[name] && token) return { url: env[name], token };
  }
  return null;
}

async function redis(command) {
  const c = credentials();
  if (!c) throw Object.assign(new Error('Falta conectar la base Redis en Vercel (paso 2 del README).'), { status: 503 });
  const r = await fetch(c.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error(`Redis: ${data.error || r.status}`);
  return data.result;
}

const memory = new Map(); // solo para probar en tu máquina
const local = () => process.env.LOCAL_MEMORY === '1';
const key = (code) => `sala:${code}`;

export async function load(code) {
  const raw = local() ? memory.get(code) : await redis(['GET', key(code)]);
  if (!raw) return null;
  const cut = raw.indexOf('|');
  return { v: Number(raw.slice(0, cut)), room: JSON.parse(raw.slice(cut + 1)) };
}

// v = versión leída (0 si la sala es nueva). Devuelve false si otro escribió antes.
export async function save(code, v, room) {
  const value = `${v + 1}|${JSON.stringify(room)}`;
  if (local()) {
    const cur = memory.get(code);
    if ((cur ? Number(cur.split('|', 1)[0]) : 0) !== v) return false;
    memory.set(code, value);
    return true;
  }
  return (await redis(['EVAL', CAS, '1', key(code), String(v), value, String(TTL)])) === 1;
}
