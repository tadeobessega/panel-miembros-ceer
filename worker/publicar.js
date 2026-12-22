/* Pedidos del botón "Publicar" del bot de publicaciones (publicaciones-ceer).
   La página del bot (otro subdominio, mismo sitio) manda el pedido con la cookie del panel. Solo administradores.
   El pedido se guarda en datos/pedidos/<id>.json del repo privado publicaciones-ceer y se dispara la tarea programada de
   Claude "Publicar pedido del bot", que lo lee de ahí, corrobora el dato y publica con las cuentas del CEER. El disparo
   lleva solo el id: con el token de la tarea no alcanza para publicar otra cosa.

   Secreto del Worker: CLAUDE_PUBLICAR_TOKEN (token del disparador por API de esa tarea, claude.ai/code/routines). Sin el
   secreto, el pedido queda guardado y la página dice cómo arrancarlo a mano.

   GET ?base=<base>  sesión y pedidos anteriores de ese hilo    GET ?id=<id>  estado de un pedido    POST  crea un pedido */
const TAREA = 'trig_013pRREPazcvJezm8Bggz6xS';
const REPO = 'tadeobessega/publicaciones-ceer';
const ORIGEN = 'https://publicaciones-ceer.tadeobessega.workers.dev';
const RE_ID = /^[A-Za-z0-9-]{3,80}-\d{14}$/, RE_BASE = /^[A-Za-z0-9-]{3,80}$/, RE_IND = /^[a-z0-9-]{2,40}$/;
const FINALES = ['publicado', 'parcial', 'rechazado'];

let lista = false;
async function tablas(env) {
  if (lista) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS pub_pedidos (id TEXT PRIMARY KEY, base TEXT NOT NULL, quien TEXT NOT NULL, cuando INTEGER NOT NULL, estado TEXT NOT NULL DEFAULT 'pendiente', motivo TEXT, resultado TEXT)").run();
  lista = true;
}
const ahora = () => new Date(Date.now() - 3 * 36e5).toISOString(); // hora de Buenos Aires
const fecha = (ms) => { const d = new Date(ms - 3 * 36e5).toISOString(); return `${+d.slice(8, 10)}/${+d.slice(5, 7)} ${d.slice(11, 16)}`; };
const b64 = (t) => { let s = ''; for (const b of new TextEncoder().encode(t)) s += String.fromCharCode(b); return btoa(s); };
const txt = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/* deja pasar solo los campos conocidos; devuelve { error } si algo no cierra */
function validar(d) {
  if (!d || !RE_IND.test(d.ind || '') || !RE_BASE.test(d.base || '')) return { error: 'El pedido no es válido.' };
  const tema = (t) => (t === 'azul' || t === 'clara' ? t : null), n = (v) => Number.isInteger(v) && v > 0 && v < 100, h = (v) => /^[a-z0-9]{1,8}$/.test(v || ''), redes = {};
  const x = d.redes && d.redes.x, ig = d.redes && d.redes.instagram;
  if (x) {
    if (!tema(x.tema) || !Array.isArray(x.tuits) || !x.tuits.length || x.tuits.length > 25) return { error: 'El hilo de X no es válido.' };
    if (x.tuits.some((t) => !t || !n(t.n) || !h(t.huella) || typeof t.texto !== 'string' || !t.texto.trim() || t.texto.length > 700)) return { error: 'Hay un tuit vacío o demasiado largo.' };
    redes.x = { tema: x.tema, tuits: x.tuits.map((t) => ({ n: t.n, placa: !!t.placa, texto: t.texto, huella: t.huella })) };
  }
  if (ig) {
    if (!tema(ig.tema) || !Array.isArray(ig.placas) || !ig.placas.length || ig.placas.length > 20 || ig.placas.some((p) => !p || !n(p.n) || !h(p.huella))) return { error: 'El carrusel de Instagram no es válido.' };
    if (typeof ig.bajada !== 'string' || !ig.bajada.trim() || [...ig.bajada].length > 2200) return { error: 'La bajada está vacía o supera los 2.200 caracteres.' };
    const col = (Array.isArray(ig.colaboradores) ? ig.colaboradores : []).slice(0, 5); if (col.some((c) => !/^[a-z0-9._]{1,30}$/.test(c))) return { error: 'Hay un colaborador no válido.' };
    redes.instagram = { tema: ig.tema, placas: ig.placas.map((p) => ({ n: p.n, huella: p.huella })), bajada: ig.bajada, colaboradores: col };
  }
  if (!x && !ig) return { error: 'Elegí al menos una red.' };
  return { pedido: { ind: d.ind, titulo: txt(d.titulo, 200), base: d.base, dato: txt(d.dato, 120), frescura: { ok: d.frescura ? d.frescura.ok ?? null : null, txt: txt(d.frescura && d.frescura.txt, 300) }, igual: d.igual === true, repetir: d.repetir === true, redes } };
}

async function disparar(env, id) {
  if (!env.CLAUDE_PUBLICAR_TOKEN) return { disparado: false, motivo: 'Falta cargar en el panel el token de la tarea de Claude.' };
  try {
    const r = await fetch(`https://api.anthropic.com/v1/claude_code/routines/${TAREA}/fire`, { method: 'POST', headers: { authorization: `Bearer ${env.CLAUDE_PUBLICAR_TOKEN}`, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' }, body: JSON.stringify({ text: `pedido: ${id}` }) });
    if (r.ok) { const j = await r.json(); return { disparado: true, sesion: j.claude_code_session_url || null }; }
    console.log('Publicar: Claude respondió', r.status, (await r.text()).slice(0, 300));
    return { disparado: false, motivo: r.status === 401 ? 'Claude rechazó el token de la tarea.' : r.status === 429 ? 'Se llegó al límite de disparos por hora.' : `Claude respondió ${r.status}.` };
  } catch (e) { console.log('Publicar:', e.message); return { disparado: false, motivo: 'No se pudo confirmar el disparo: fijate en Claude si la tarea ya arrancó.' }; }
}

export function rutasPublicar({ exigir, leerRepo }) {
  /* trae del repo el estado de un pedido que todavía no terminó */
  async function alDia(env, p) {
    if (!FINALES.includes(p.estado)) {
      const a = await leerRepo(env, `datos/pedidos/${p.id}.json`);
      if (a && a.texto) { try { const j = JSON.parse(a.texto); p = { ...p, estado: txt(j.estado, 20) || p.estado, motivo: txt(j.motivo, 400) || null, resultado: j.resultado ? JSON.stringify(j.resultado) : null };
        await env.DB.prepare('UPDATE pub_pedidos SET estado = ?, motivo = ?, resultado = ? WHERE id = ?').bind(p.estado, p.motivo, p.resultado, p.id).run(); } catch { /* a medio escribir */ } }
      /* un pedido que nadie tomó en 6 horas ya no sale: la tarea lo descarta */
      if (p.estado === 'pendiente' && Date.now() - p.cuando > 6 * 36e5) p = { ...p, estado: 'vencido' };
    }
    return { id: p.id, quien: p.quien, cuando: fecha(p.cuando), estado: p.estado, motivo: p.motivo, resultado: p.resultado ? JSON.parse(p.resultado) : null };
  }

  async function pedido(request, env, url) {
    if (request.headers.get('origin') !== ORIGEN) return new Response('Origen no permitido', { status: 403 });
    const cab = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Origin', 'access-control-allow-origin': ORIGEN, 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' };
    const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: cab });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cab });
    const { u } = await exigir(request, env);
    if (!u) return json({ error: 'sin sesión' }, 401);
    if (u.rol !== 'admin') return json({ error: 'Solo los administradores del panel pueden publicar.' }, 403);
    await tablas(env);

    if (request.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) { const p = RE_ID.test(id) && await env.DB.prepare('SELECT * FROM pub_pedidos WHERE id = ?').bind(id).first(); return p ? json({ pedido: await alDia(env, p) }) : json({ error: 'Ese pedido no existe.' }, 404); }
      const base = url.searchParams.get('base') || ''; if (!RE_BASE.test(base)) return json({ error: 'Falta el hilo.' }, 400);
      const { results } = await env.DB.prepare('SELECT * FROM pub_pedidos WHERE base = ? ORDER BY cuando DESC LIMIT 3').bind(base).all();
      return json({ nombre: u.nombre, pedidos: await Promise.all(results.map((p) => alDia(env, p))) });
    }
    if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
    if (!/^application\/json/.test(request.headers.get('content-type') || '')) return json({ error: 'El pedido no es válido.' }, 415);
    const cuerpo = await request.text(); if (cuerpo.length > 6e4) return json({ error: 'El pedido es demasiado largo.' }, 413);
    let d; try { d = JSON.parse(cuerpo); } catch { return json({ error: 'El pedido no es válido.' }, 400); }
    const v = validar(d); if (v.error) return json({ error: v.error }, 400);
    /* un solo pedido vivo por hilo, y no repetir sin avisar */
    const { results } = await env.DB.prepare('SELECT * FROM pub_pedidos WHERE base = ? ORDER BY cuando DESC LIMIT 3').bind(v.pedido.base).all();
    const previos = await Promise.all(results.map((p) => alDia(env, p)));
    if (previos.some((p) => p.estado === 'en curso' || p.estado === 'pendiente') && Date.now() - results[0].cuando < 36e5) return json({ error: 'Ya hay un pedido de este hilo en marcha. Esperá a que termine.' }, 409);
    if (previos.some((p) => p.estado === 'publicado' || p.estado === 'parcial') && !v.pedido.repetir) return json({ error: 'Este hilo ya se publicó. Cerrá y volvé a abrir la ventana para confirmarlo.' }, 409);
    if (!env.GITHUB_TOKEN) return json({ error: 'El panel no tiene acceso al repo.' }, 500);

    const t = ahora(), id = `${v.pedido.base}-${t.slice(0, 19).replace(/\D/g, '')}`;
    const ins = await env.DB.prepare('INSERT OR IGNORE INTO pub_pedidos (id, base, quien, cuando) VALUES (?, ?, ?, ?)').bind(id, v.pedido.base, u.nombre, Date.now()).run();
    if (ins.meta && ins.meta.changes === 0) return json({ error: 'Ya hay un pedido de este hilo en marcha.' }, 409);
    const doc = { id, estado: 'pendiente', creado: t.slice(0, 19) + '-03:00', quien: u.nombre, ...v.pedido, resultado: null, motivo: null };
    const g = await fetch(`https://api.github.com/repos/${REPO}/contents/datos/pedidos/${id}.json`, { method: 'PUT', headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'panel-miembros-ceer', 'x-github-api-version': '2022-11-28' }, body: JSON.stringify({ message: `Pedido de publicación: ${id}`, content: b64(JSON.stringify(doc, null, 1) + '\n'), branch: 'main' }) });
    if (!g.ok) { console.log('Publicar: GitHub respondió', g.status); await env.DB.prepare('DELETE FROM pub_pedidos WHERE id = ?').bind(id).run(); return json({ error: `No se pudo guardar el pedido (GitHub respondió ${g.status}). No se publicó nada.` }, 502); }
    return json({ id, ...(await disparar(env, id)) });
  }
  return { '/publicar/pedido': pedido };
}
