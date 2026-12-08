/* Piezas comunes de los mails del panel: diseño (marco con el logo del CEER), firma de enlaces, cola de envío y salidas.

   Cola (tabla mail_cola): todo mail se encola y lo manda drenar(), que corre en el cron de cada 5 minutos (y también
   al encolar algo urgente). Así se respetan los límites gratuitos:
     - Cloudflare Workers (plan gratuito): 50 pedidos salientes por corrida; drenar() manda hasta LOTE por corrida.
     - Gmail con Apps Script (cuenta personal): unos 100 destinatarios por día y por cuenta. Cada salida guarda lo que
       le queda (Apps Script lo informa en cada envío); sin cupo, el mail espera al día siguiente o usa otra salida.
   Prioridad: alertas del calendario (0) > confirmaciones de suscripción (1) > newsletter (2).

   Salidas (tabla mail_salidas): web apps de Apps Script, una por cuenta de Gmail. "uso" dice qué mails puede mandar
   cada una: todos, alertas (calendario del equipo) o newsletter (resumen para suscriptores). */

export const ZONA_MS = 3 * 3600e3; // Buenos Aires: UTC−3 todo el año
export const ORIGEN = 'https://panel-miembros-ceer.tadeobessega.workers.dev';
export const LOTE = 20;
export const PRIORIDAD = { alerta: 0, prueba: 0, prueba_news: 0, confirmacion: 1, newsletter: 2 };
const USO = { alerta: ['todos', 'alertas'], prueba: ['todos', 'alertas'], prueba_news: ['todos', 'newsletter'], confirmacion: ['todos', 'newsletter'], newsletter: ['todos', 'newsletter'] };

export const ahoraBA = (ms = Date.now()) => new Date(ms - ZONA_MS);
export const isoD = (d) => d.toISOString().slice(0, 10);
export const e = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- base ---------------- */
let listas = false;
export async function tablasCorreo(env) {
  if (listas) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_config (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_cola (id INTEGER PRIMARY KEY AUTOINCREMENT, para TEXT NOT NULL, asunto TEXT NOT NULL, html TEXT, texto TEXT, tipo TEXT NOT NULL, prioridad INTEGER NOT NULL, creado INTEGER NOT NULL, desde INTEGER NOT NULL, intentos INTEGER NOT NULL DEFAULT 0, estado TEXT NOT NULL DEFAULT 'pendiente', error TEXT, enviado INTEGER, salida INTEGER, ref TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS mail_cola_pend ON mail_cola (estado, prioridad, id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_salidas (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL, url TEXT NOT NULL, clave TEXT NOT NULL, uso TEXT NOT NULL DEFAULT 'todos', cuota INTEGER NOT NULL DEFAULT 95, dia TEXT NOT NULL DEFAULT '', usados INTEGER NOT NULL DEFAULT 0, quedan INTEGER, agotada TEXT NOT NULL DEFAULT '', activa INTEGER NOT NULL DEFAULT 1)`)
  ]);
  /* la primera salida es la que se cargó al principio en mail_config */
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM mail_salidas').first();
  if (!n.n) {
    const url = await config(env, 'webhook_url'), clave = await config(env, 'webhook_clave');
    if (url) await env.DB.prepare('INSERT INTO mail_salidas (nombre, url, clave, uso) VALUES (?, ?, ?, ?)').bind('Gmail de Tadeo (tadeobessega@gmail.com)', url, clave, 'todos').run();
  }
  listas = true;
}
export async function config(env, clave) { const r = await env.DB.prepare('SELECT valor FROM mail_config WHERE clave = ?').bind(clave).first(); return r ? r.valor : ''; }
export async function guardarConfig(env, clave, valor) { await env.DB.prepare('INSERT INTO mail_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').bind(clave, valor).run(); }

/* ---------------- firma de enlaces ---------------- */
async function secreto(env) {
  if (env.MAIL_SECRETO) return env.MAIL_SECRETO;
  let s = await config(env, 'secreto');
  if (!s) { s = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join(''); await guardarConfig(env, 'secreto', s); }
  return s;
}
let claveHmac = null;
export async function firmar(env, texto) {
  if (!claveHmac) claveHmac = await crypto.subtle.importKey('raw', new TextEncoder().encode(await secreto(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const f = await crypto.subtle.sign('HMAC', claveHmac, new TextEncoder().encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(f))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}
export async function firmaOk(env, texto, s) { const b = await firmar(env, texto); return typeof s === 'string' && s.length === b.length && [...b].every((c, i) => c === s[i]); }

/* ---------------- diseño ---------------- */
export const C = { AZUL: '#2840a5', AZUL7: '#1f3385', AZUL2: '#c0d0f9', AMBAR: '#d6810c', AMBAR3: '#f7ac4d', AMBAR7: '#915c08', CIAN: '#138282', CIAN3: '#57d4d4', TINTA: '#171a24', GRIS: '#5d6069', LINEA: '#dfe1e5', FONDO: '#f6f7f9', ROJO: '#af3e30' };
export const MONO = `'Cascadia Code','Cascadia Mono',Consolas,'SFMono-Regular',Menlo,monospace`;
export const SANS = `Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
const FUENTES = '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet"><link href="https://cdn.jsdelivr.net/npm/@fontsource/cascadia-code@5.3.0/700.css" rel="stylesheet">';

/* logo ceer_ en PNG (los mails no muestran SVG): public/mail/logo-claro.png (azul y cursor ámbar-500) y
   logo-azul.png (blanco y cursor ámbar-300), dibujados a 4× desde el SVG de la marca (proporción 4,26:1).
   La caja del PNG termina en la base de las letras y del cursor, así el texto de al lado se apoya ahí. */
export const logoImg = (fondo, alto) => `<img src="${ORIGEN}/mail/logo-${fondo}.png" width="${Math.round(alto * 469 / 110)}" height="${alto}" alt="ceer_" style="display:block;border:0;outline:none;width:${Math.round(alto * 469 / 110)}px;height:${alto}px">`;

/* botón: azul (principal) o blanco con borde */
export const boton = (href, texto, tipo = 'azul') => {
  const td = tipo === 'azul' ? `background:${C.AZUL}` : `background:#fff;border:1px solid ${C.LINEA}`;
  const a = tipo === 'azul' ? 'color:#fff' : `color:${C.TINTA}`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="display:inline-table;margin:0 8px 8px 0"><tr><td style="${td}"><a href="${href}" style="display:inline-block;padding:11px 20px;font-family:${SANS};font-weight:600;font-size:14px;line-height:18px;${a};text-decoration:none">${texto}</a></td></tr></table>`;
};

/* marco: cabecera blanca (logo + producto), apertura azul, cuerpo, pie azul con el logo y aviso final */
export function marco({ asunto, preheader, producto, fecha, volanta, titulo, bajada, cuerpo, aviso }) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">${FUENTES}<title>${e(asunto)}</title></head>
<body style="margin:0;padding:0;background:${C.FONDO};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${e(preheader || bajada || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.FONDO}"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
    <tr><td style="background:#fff;border:1px solid ${C.LINEA};border-bottom:0;padding:20px 24px 18px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td valign="bottom" style="padding:0">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td valign="bottom" style="padding:0">${logoImg('claro', 24)}</td>
        <td valign="bottom" style="padding:0 0 0 14px"><div style="width:1px;height:24px;background:${C.LINEA}"></div></td>
        <td valign="bottom" style="padding:0 0 0 14px;font-family:${SANS};font-weight:600;font-size:18px;line-height:15px;color:${C.TINTA};white-space:nowrap">${e(producto)}</td>
      </tr></table></td>
      ${fecha ? `<td align="right" valign="bottom" style="padding:0;font-family:${MONO};font-size:13px;line-height:11px;color:${C.GRIS};white-space:nowrap">${e(fecha)}</td>` : ''}</tr></table>
    </td></tr>
    <tr><td style="background:${C.AZUL};padding:28px 24px 26px">
      ${volanta ? `<div style="font-family:${SANS};font-size:14px;line-height:20px;color:${C.AZUL2};margin:0 0 8px">${volanta}</div>` : ''}
      <div style="font-family:${MONO};font-weight:700;font-size:30px;line-height:36px;color:#fff">${e(titulo)}</div>
      ${bajada ? `<div style="font-family:${SANS};font-size:15px;line-height:22px;color:#dfe6fb;margin-top:10px">${e(bajada)}</div>` : ''}
    </td></tr>
    <tr><td style="padding:20px 0 8px">${cuerpo}</td></tr>
    <tr><td style="background:${C.AZUL};padding:22px 24px">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td valign="bottom" style="padding:0">${logoImg('azul', 22)}</td>
        <td valign="bottom" style="padding:0 0 0 14px;font-family:${SANS};font-size:13px;line-height:11px;color:#fff">Centro de Estudios Económicos Renovación</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:14px 4px;font-family:${SANS};font-size:12px;line-height:18px;color:${C.GRIS}">${aviso || ''}</td></tr>
  </table>
</td></tr></table></body></html>`;
}

/* ---------------- salidas ---------------- */
async function salidasPara(env, tipo) {
  const hoy = isoD(ahoraBA());
  const { results } = await env.DB.prepare('SELECT * FROM mail_salidas WHERE activa = 1 ORDER BY id').all();
  return results.filter((s) => USO[tipo].includes(s.uso)).map((s) => (s.dia !== hoy ? { ...s, usados: 0, agotada: '' } : s))
    .filter((s) => s.agotada !== hoy && s.usados < s.cuota && (s.quedan == null || s.dia !== hoy || s.quedan > 2));
}
export async function hayCupo(env, tipo) { return (await salidasPara(env, tipo)).reduce((a, s) => a + Math.min(s.cuota - s.usados, s.dia === isoD(ahoraBA()) && s.quedan != null ? s.quedan - 2 : 1e9), 0); }

/* las imágenes (logo, gráficos) viajan como cid: Apps Script las baja y las mete adentro del mail, así se ven aunque
   el cliente de correo no cargue imágenes externas */
function imagenesInline(html) {
  const imagenes = {}; let n = 0;
  html = html.replace(/<img src="(https:\/\/[^"?]+\.png(?:\?[^"]*)?)"/g, (m, url) => { const cid = 'img' + (n++); imagenes[cid] = url; return `<img src="cid:${cid}"`; });
  return { html, imagenes };
}
async function mandarPorSalida(s, para, asunto, html0, texto) {
  const { html, imagenes } = imagenesInline(html0);
  const r = await fetch(s.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clave: s.clave, para, asunto, html, texto, imagenes, nombre: 'CEER' }) });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error(`Apps Script respondió ${r.status}: ${t.slice(0, 120)}`); }
  if (!j.ok) throw Object.assign(new Error('Apps Script: ' + (j.error || 'error')), { cuota: /too many times|limit|cuota|quota/i.test(j.error || '') });
  return j.quedan;
}

/* ---------------- cola ---------------- */
/* m: { para, asunto, html, texto, tipo, ref } */
export async function encolar(env, mensajes) {
  await tablasCorreo(env);
  const ahora = Date.now();
  for (let i = 0; i < mensajes.length; i += 50)
    await env.DB.batch(mensajes.slice(i, i + 50).map((m) => env.DB.prepare('INSERT INTO mail_cola (para, asunto, html, texto, tipo, prioridad, creado, desde, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(m.para, m.asunto, m.html, m.texto || '', m.tipo, PRIORIDAD[m.tipo] ?? 2, ahora, ahora, m.ref || null)));
}

/* manda lo pendiente: hasta `max` mails, por prioridad y orden de llegada */
export async function drenar(env, max = LOTE) {
  await tablasCorreo(env);
  const hoy = isoD(ahoraBA()), ahora = Date.now();
  const { results } = await env.DB.prepare("SELECT id, para, asunto, html, texto, tipo, intentos FROM mail_cola WHERE estado = 'pendiente' AND desde <= ? ORDER BY prioridad, id LIMIT ?").bind(ahora, max * 3).all();
  let enviados = 0;
  const cache = {};
  for (const m of results) {
    if (enviados >= max) break;
    const S = cache[m.tipo] || (cache[m.tipo] = await salidasPara(env, m.tipo));
    const s = S[0];
    if (!s) continue; // sin cupo para este tipo hoy: espera
    try {
      const quedan = await mandarPorSalida(s, m.para, m.asunto, m.html, m.texto);
      s.usados++; s.dia = hoy; s.quedan = quedan ?? s.quedan;
      await env.DB.batch([
        env.DB.prepare("UPDATE mail_cola SET estado = 'enviado', enviado = ?, salida = ?, html = NULL, texto = NULL, error = NULL WHERE id = ?").bind(Date.now(), s.id, m.id),
        env.DB.prepare('UPDATE mail_salidas SET dia = ?, usados = ?, quedan = ?, agotada = ? WHERE id = ?').bind(hoy, s.usados, s.quedan ?? null, '', s.id)
      ]);
      if (s.usados >= s.cuota || (s.quedan != null && s.quedan <= 2)) S.shift();
      enviados++;
    } catch (err) {
      if (err.cuota) { await env.DB.prepare('UPDATE mail_salidas SET agotada = ?, dia = ? WHERE id = ?').bind(hoy, hoy, s.id).run(); S.shift(); continue; }
      const n = m.intentos + 1;
      await env.DB.prepare('UPDATE mail_cola SET intentos = ?, error = ?, desde = ?, estado = ? WHERE id = ?')
        .bind(n, String(err.message).slice(0, 300), Date.now() + n * 10 * 60e3, n >= 5 ? 'error' : 'pendiente', m.id).run();
    }
  }
  /* limpieza: lo enviado hace más de 30 días */
  if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM mail_cola WHERE estado = 'enviado' AND enviado < ?").bind(ahora - 30 * 864e5).run();
  return enviados;
}

/* envío inmediato (pruebas desde /mailing): pasa por la cola pero se drena en el acto */
export async function enviarYa(env, m, uso = 'alertas') {
  const tipo = uso === 'newsletter' ? 'prueba_news' : 'prueba';
  await encolar(env, [{ ...m, tipo }]);
  const r = await env.DB.prepare('SELECT id FROM mail_cola WHERE para = ? AND tipo = ? ORDER BY id DESC LIMIT 1').bind(m.para, tipo).first();
  await drenar(env, 3);
  const f = await env.DB.prepare('SELECT estado, error FROM mail_cola WHERE id = ?').bind(r.id).first();
  if (f.estado !== 'enviado') throw new Error(f.error || 'no hay cupo en ninguna salida hoy: queda en la cola');
}

export async function estadoCola(env) {
  await tablasCorreo(env);
  const hoy0 = Date.parse(isoD(ahoraBA()) + 'T03:00:00Z');
  const r = await env.DB.prepare(`SELECT
    SUM(estado = 'pendiente') AS pendientes, SUM(estado = 'error') AS errores,
    SUM(estado = 'enviado' AND enviado >= ?) AS enviadosHoy, SUM(estado = 'pendiente' AND tipo = 'newsletter') AS news FROM mail_cola`).bind(hoy0).first();
  const { results: salidas } = await env.DB.prepare('SELECT * FROM mail_salidas ORDER BY id').all();
  const { results: errores } = await env.DB.prepare("SELECT id, para, asunto, error, tipo FROM mail_cola WHERE estado = 'error' ORDER BY id DESC LIMIT 10").all();
  return { ...r, salidas, errores, hoy: isoD(ahoraBA()) };
}
