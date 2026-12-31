// Busca temas con preview de 30 s. Primero iTunes; si falla o no trae nada, Deezer.
async function json(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'que-tema-es/1.0' } });
  if (!r.ok) throw new Error(`${new URL(url).host} respondió ${r.status}`);
  return r.json();
}

async function itunes(q) {
  const data = await json(`https://itunes.apple.com/search?media=music&entity=song&country=AR&limit=12&term=${encodeURIComponent(q)}`);
  return (data.results || []).map((s) => ({
    title: s.trackName, artist: s.artistName, preview: s.previewUrl,
    art: s.artworkUrl100?.replace('100x100', '400x400'),
  }));
}

async function deezer(q) {
  const data = await json(`https://api.deezer.com/search?limit=12&q=${encodeURIComponent(q)}`);
  return (data.data || []).map((s) => ({ title: s.title, artist: s.artist?.name, preview: s.preview, art: s.album?.cover_big }));
}

export default async function handler(req, res) {
  const q = String(req.query?.q || '').trim().slice(0, 80);
  if (q.length < 2) return res.status(200).json({ songs: [] });
  let answered = false;
  for (const source of [itunes, deezer]) {
    try {
      const songs = (await source(q)).filter((s) => s.title && s.preview);
      answered = true;
      if (songs.length) {
        res.setHeader('Cache-Control', 's-maxage=3600');
        return res.status(200).json({ songs });
      }
    } catch (e) { console.error(e.message); }
  }
  return answered ? res.status(200).json({ songs: [] }) : res.status(502).json({ error: 'El buscador no responde.' });
}
