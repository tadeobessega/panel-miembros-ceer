/* Mails del calendario de publicaciones del CEER.
   El calendario sale de datos/calendario.json del repo publicaciones-ceer (lo arma herramientas/calendario.js): solo los
   indicadores con pestaña en la página de publicaciones y las difusiones propias del CEER.

   Envíos (hora de Buenos Aires), a la lista de /mailing:
     previa        el día anterior a las 16:00, con lo que sale al otro día
     dia           el mismo día a las 12:00
     consulta      el mismo día a las 16:30: pregunta si ya se publicó, con un botón por indicador
     recordatorio  el mismo día a las 18:00, solo con lo que nadie confirmó todavía
     semanal       los lunes a las 8:00, con la semana completa (lunes a domingo)
   Cada envío sale una sola vez (tabla mail_envios) y solo dentro de las dos horas siguientes a su horario.
   La confirmación vale para todos: si alguien de la lista responde que se publicó (o que no), el recordatorio ya no lo trae.
   Las respuestas se cargan desde el mail, desde el inicio del panel (después de las 16) o desde /publicaciones. Lo que no se
   publicó o quedó sin confirmar se ve como publicación perdida en el calendario de la página de publicaciones, que lee
   /estado-publicaciones.json. Cada miembro registra su mail en /perfil y queda en la lista.

   Salida de los mails: un web app de Google Apps Script que manda desde el Gmail de Tadeo (la URL y la clave se cargan en
   /mailing) o, si está el secreto RESEND_API_KEY en el Worker, Resend. */

const ZONA_MS = 3 * 3600e3; // Buenos Aires: UTC−3 todo el año
const VENTANA_MIN = 120;
export const DESDE = '2026-12-08'; // primer día con seguimiento de lo publicado
const HORA_CONFIRMAR = 16 * 60; // desde las 16 se pide confirmar lo del día
const PAGINA_PUB = 'https://publicaciones-ceer.tadeobessega.workers.dev/';
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export const TIPOS = {
  previa: { nombre: 'Aviso del día anterior', hora: '16:00' },
  dia: { nombre: 'Aviso del mismo día', hora: '12:00' },
  consulta: { nombre: 'Consulta: ¿ya publicaron?', hora: '16:30' },
  recordatorio: { nombre: 'Recordatorio (si falta confirmar)', hora: '18:00' },
  semanal: { nombre: 'Semana por delante (lunes)', hora: '8:00' }
};

/* ---------------- base ---------------- */
let tablasListas = false;
async function tablas(env) {
  if (tablasListas) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_destinatarios (email TEXT PRIMARY KEY, nombre TEXT NOT NULL DEFAULT '', activo INTEGER NOT NULL DEFAULT 1, creado TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_config (clave TEXT PRIMARY KEY, valor TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_envios (clave TEXT PRIMARY KEY, enviado INTEGER NOT NULL, destinatarios INTEGER NOT NULL DEFAULT 0, estado TEXT NOT NULL DEFAULT '')`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_publicado (unidad TEXT PRIMARY KEY, quien TEXT NOT NULL, cuando INTEGER NOT NULL)`),
    env.DB.prepare(`INSERT OR IGNORE INTO mail_destinatarios (email, nombre) VALUES ('tadeobessega@gmail.com', 'Tadeo Bessega')`)
  ]);
  /* columnas agregadas después: estado de la publicación ('publicado' | 'no') y usuario del panel dueño del mail */
  for (const q of ["ALTER TABLE mail_publicado ADD COLUMN estado TEXT NOT NULL DEFAULT 'publicado'", 'ALTER TABLE mail_destinatarios ADD COLUMN usuario TEXT']) {
    try { await env.DB.prepare(q).run(); } catch (e) { /* ya existe */ }
  }
  tablasListas = true;
}
async function config(env, clave) { const r = await env.DB.prepare('SELECT valor FROM mail_config WHERE clave = ?').bind(clave).first(); return r ? r.valor : ''; }
async function guardarConfig(env, clave, valor) { await env.DB.prepare('INSERT INTO mail_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor').bind(clave, valor).run(); }

/* clave para firmar los enlaces de los mails (se genera sola la primera vez) */
async function secreto(env) {
  if (env.MAIL_SECRETO) return env.MAIL_SECRETO;
  let s = await config(env, 'secreto');
  if (!s) { s = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join(''); await guardarConfig(env, 'secreto', s); }
  return s;
}
async function firmar(env, texto) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(await secreto(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const f = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(texto));
  return btoa(String.fromCharCode(...new Uint8Array(f))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32);
}
async function firmaOk(env, texto, s) { const b = await firmar(env, texto); return typeof s === 'string' && s.length === b.length && [...b].every((c, i) => c === s[i]); }

/* ---------------- fechas ---------------- */
const ahoraBA = (ms = Date.now()) => new Date(ms - ZONA_MS);
const isoD = (d) => d.toISOString().slice(0, 10);
const sumar = (f, n) => isoD(new Date(Date.parse(f + 'T12:00:00Z') + n * 864e5));
const diaSem = (f) => new Date(f + 'T12:00:00Z').getUTCDay();
const fechaL = (f) => `${DIAS[diaSem(f)]} ${+f.slice(8)} de ${MESES[+f.slice(5, 7) - 1]}`;
const fechaLM = (f) => { const t = fechaL(f); return t[0].toUpperCase() + t.slice(1); };

/* ---------------- calendario ---------------- */
let cache = { t: 0, pubs: null };
async function calendario(env, h) {
  if (cache.pubs && Date.now() - cache.t < 10 * 60e3) return cache.pubs;
  const a = await h.leerRepo(env, 'datos/calendario.json');
  if (!a) throw new Error('no se pudo leer datos/calendario.json de publicaciones-ceer');
  const t = a.texto || await (await fetch(a.url)).text();
  cache = { t: Date.now(), pubs: JSON.parse(t).publicaciones || [] };
  return cache.pubs;
}

/* agrupa por día y por pestaña: cada grupo (fecha|pestaña) es lo que se confirma como publicado */
function grupos(pubs, desde, hasta) {
  const G = new Map();
  for (const p of pubs) {
    if (p.f < desde || p.f > hasta) continue;
    const k = `${p.f}|${p.ind}`;
    if (!G.has(k)) G.set(k, { k, f: p.f, ind: p.ind, pestana: p.pestana, items: [], propia: false });
    const g = G.get(k);
    const org = p.propia ? 'CEER' : p.t.startsWith('BCRA:') ? 'BCRA' : p.t.startsWith('Finanzas:') ? 'Finanzas' : 'INDEC';
    const t = p.t.replace(/^(Difusión CEER|BCRA|Finanzas):\s*/, '');
    g.items.push({ org, t: t[0].toUpperCase() + t.slice(1) });
    if (p.propia) g.propia = true;
  }
  return [...G.values()].sort((a, b) => a.f.localeCompare(b.f) || a.pestana.localeCompare(b.pestana, 'es'));
}

async function confirmados(env, claves) {
  if (!claves.length) return {};
  const { results } = await env.DB.prepare(`SELECT unidad, quien, cuando, estado FROM mail_publicado WHERE unidad IN (${claves.map(() => '?').join(',')})`).bind(...claves).all();
  return Object.fromEntries(results.map((r) => [r.unidad, r]));
}

async function responder(env, claves, estado, quien) {
  await env.DB.batch(claves.map((k) => env.DB.prepare('INSERT INTO mail_publicado (unidad, quien, cuando, estado) VALUES (?, ?, ?, ?) ON CONFLICT(unidad) DO UPDATE SET quien = excluded.quien, cuando = excluded.cuando, estado = excluded.estado').bind(k, quien, Date.now(), estado)));
}
const ETIQ = { publicado: 'Publicado', no: 'No se publicó' };

/* ---------------- armado de cada mail ---------------- */
/* devuelve { asunto, grupos, titulo, bajada, conBotones } o null si no hay nada que mandar */
export async function contenido(env, h, tipo, fecha) {
  const pubs = await calendario(env, h);
  if (tipo === 'semanal') {
    const G = grupos(pubs, fecha, sumar(fecha, 6));
    return { tipo, fecha, grupos: G, asunto: `Calendario CEER: semana del ${+fecha.slice(8)} de ${MESES[+fecha.slice(5, 7) - 1]}`,
      titulo: 'La semana por delante', bajada: `Del ${fechaL(fecha)} al ${fechaL(sumar(fecha, 6))}. ${G.length ? `${G.length} ${G.length === 1 ? 'publicación' : 'publicaciones'} de los indicadores de la página y difusiones del CEER.` : 'No hay publicaciones de los indicadores de la página.'}` };
  }
  let G = grupos(pubs, fecha, fecha);
  if (!G.length) return null;
  const conf = await confirmados(env, G.map((g) => g.k));
  if (tipo === 'consulta' || tipo === 'recordatorio') G = G.filter((g) => !conf[g.k]);
  if (!G.length) return null;
  const lista = G.map((g) => g.pestana).join(', ');
  const T = {
    previa: { asunto: `Mañana: ${lista}`, titulo: 'Mañana se publica', bajada: `${fechaLM(fecha)}. Lo que sale de los indicadores de la página y las difusiones del CEER.` },
    dia: { asunto: `Hoy: ${lista}`, titulo: 'Hoy se publica', bajada: `${fechaLM(fecha)}. El INDEC difunde a las 16; las difusiones del CEER van en el día.` },
    consulta: { asunto: `¿Ya publicaron? ${lista}`, titulo: '¿Ya publicaron?', bajada: `${fechaLM(fecha)}. Respondé por cada indicador si se publicó o no: con que responda una persona alcanza y el recordatorio de las 18 ya no lo trae. Lo que no se publica queda como publicación perdida en el calendario.` },
    recordatorio: { asunto: `Falta confirmar: ${lista}`, titulo: 'Falta confirmar', bajada: `${fechaLM(fecha)}. Nadie respondió todavía si se publicaron estos indicadores. Si queda sin respuesta, cuenta como publicación perdida.` }
  }[tipo];
  return { tipo, fecha, grupos: G, ...T, conBotones: tipo === 'consulta' || tipo === 'recordatorio' };
}

/* ---------------- diseño del mail (tablas y estilos en línea, para Gmail y Outlook) ---------------- */
const AZUL = '#2840a5', AMBAR = '#d6810c', TINTA = '#171a24', GRIS = '#5d6069', LINEA = '#dfe1e5', FONDO = '#f6f7f9', CIAN = '#138282';
const MONO = `'Cascadia Code','Cascadia Mono',Consolas,'SFMono-Regular',Menlo,monospace`;
const SANS = `Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
const e = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const logo = (color, cursor, tam = 26) => `<span style="font-family:${MONO};font-weight:700;font-size:${tam}px;line-height:1;color:${color};letter-spacing:-.02em">ceer</span><span style="display:inline-block;width:${Math.round(tam * .45)}px;height:${Math.round(tam * .19)}px;background:${cursor};margin-left:2px;vertical-align:baseline"></span>`;
const ORGC = { CEER: AMBAR, INDEC: AZUL, BCRA: CIAN, Finanzas: CIAN };

export async function html(env, origen, c, email) {
  const enlace = async (k, v = 'si') => `${origen}/publicado?k=${encodeURIComponent(k)}&e=${encodeURIComponent(email)}&s=${await firmar(env, k + '|' + email)}&v=${v}`;
  const baja = `${origen}/baja?e=${encodeURIComponent(email)}&s=${await firmar(env, 'baja|' + email)}`;
  const tarjeta = async (g, conFecha) => `
    <tr><td style="padding:0 0 12px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${LINEA};border-left:4px solid ${g.propia ? AMBAR : AZUL}">
        <tr><td style="padding:16px 20px">
          ${conFecha ? `<div style="font-family:${SANS};font-size:12px;color:${GRIS};margin:0 0 4px">${e(fechaLM(g.f))}</div>` : ''}
          <a href="${PAGINA_PUB}#${e(g.ind)}" style="font-family:${MONO};font-weight:700;font-size:18px;line-height:24px;color:${TINTA};text-decoration:none">${e(g.pestana)}</a>
          ${g.items.map((i) => `<div style="font-family:${SANS};font-size:14px;line-height:20px;color:${GRIS};margin-top:6px"><span style="display:inline-block;font-family:${MONO};font-size:11px;font-weight:700;color:#fff;background:${ORGC[i.org]};padding:2px 6px;margin-right:8px;vertical-align:1px">${i.org}</span>${e(i.t)}</div>`).join('')}
          ${c.conBotones ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:14px"><tr><td style="background:${AZUL}"><a href="${await enlace(g.k)}" style="display:inline-block;padding:10px 18px;font-family:${SANS};font-weight:600;font-size:14px;color:#fff;text-decoration:none">Sí, se publicó</a></td><td style="width:8px"></td><td style="border:1px solid ${LINEA};background:#fff"><a href="${await enlace(g.k, 'no')}" style="display:inline-block;padding:9px 17px;font-family:${SANS};font-weight:600;font-size:14px;color:${TINTA};text-decoration:none">No se publicó</a></td></tr></table>` : ''}
        </td></tr>
      </table>
    </td></tr>`;
  let cuerpo = '';
  if (c.tipo === 'semanal') {
    for (let i = 0; i < 7; i++) {
      const f = sumar(c.fecha, i), G = c.grupos.filter((g) => g.f === f);
      if (!G.length) continue;
      cuerpo += `<tr><td style="padding:12px 0 10px;font-family:${MONO};font-weight:700;font-size:15px;color:${TINTA}">${e(fechaLM(f))} <span style="font-family:${SANS};font-weight:400;font-size:13px;color:${GRIS}">· ${G.length} ${G.length === 1 ? 'indicador' : 'indicadores'}</span></td></tr>`;
      for (const g of G) cuerpo += await tarjeta(g, false);
    }
    if (!cuerpo) cuerpo = `<tr><td style="font-family:${SANS};font-size:15px;color:${GRIS};padding:8px 0 16px">Esta semana no hay publicaciones de los indicadores de la página.</td></tr>`;
  } else for (const g of c.grupos) cuerpo += await tarjeta(g, false);
  const todos = c.conBotones && c.grupos.length > 1 ? `<tr><td style="padding:4px 0 8px"><a href="${await enlace(c.fecha + '|*')}" style="font-family:${SANS};font-size:14px;color:${AZUL}">Se publicó todo lo de hoy</a></td></tr>` : '';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${e(c.asunto)}</title></head>
<body style="margin:0;padding:0;background:${FONDO}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(c.bajada)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${FONDO}"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
    <tr><td style="background:#fff;border:1px solid ${LINEA};border-bottom:0;padding:18px 24px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td>${logo(AZUL, AMBAR)}</td>
        <td align="right" style="font-family:${SANS};font-size:13px;color:${GRIS}">Calendario de publicaciones</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:${AZUL};padding:28px 24px 26px">
      <div style="font-family:${MONO};font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#c0d0f9;margin:0 0 8px">INDEC y CEER <span style="color:${AMBAR}">/</span> ${e(TIPOS[c.tipo].nombre)}</div>
      <div style="font-family:${MONO};font-weight:700;font-size:30px;line-height:36px;color:#fff">${e(c.titulo)}</div>
      <div style="font-family:${SANS};font-size:15px;line-height:22px;color:#dfe6fb;margin-top:10px">${e(c.bajada)}</div>
    </td></tr>
    <tr><td style="padding:20px 0 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${cuerpo}${todos}</table></td></tr>
    <tr><td style="padding:4px 0 20px"><a href="${PAGINA_PUB}#calendario" style="font-family:${SANS};font-weight:600;font-size:14px;color:${AZUL}">Ver el calendario completo</a></td></tr>
    <tr><td style="background:${AZUL};padding:20px 24px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td>${logo('#ffffff', '#f7ac4d', 20)}</td>
        <td align="right" style="font-family:${SANS};font-size:12px;line-height:18px;color:#c0d0f9">Centro de Estudios Económicos Renovación</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:14px 4px;font-family:${SANS};font-size:12px;line-height:18px;color:${GRIS}">Solo entran los indicadores que tienen pestaña en la página de publicaciones y las difusiones del CEER. Fuente: calendarios anticipados del INDEC, el BCRA y la Secretaría de Finanzas. Te llega porque estás en la lista del panel de miembros. <a href="${baja}" style="color:${GRIS}">Darme de baja</a>.</td></tr>
  </table>
</td></tr></table></body></html>`;
}

function textoPlano(c) {
  const L = [c.titulo, c.bajada, ''];
  for (const g of c.grupos) { L.push(`${c.tipo === 'semanal' ? fechaLM(g.f) + ' · ' : ''}${g.pestana}`); g.items.forEach((i) => L.push(`  ${i.org}: ${i.t}`)); }
  L.push('', 'Calendario completo: ' + PAGINA_PUB + '#calendario');
  return L.join('\n');
}

/* ---------------- envío ---------------- */
async function salida(env) {
  const url = await config(env, 'webhook_url'), clave = await config(env, 'webhook_clave');
  if (url) return { tipo: 'Apps Script', url, clave };
  if (env.RESEND_API_KEY) return { tipo: 'Resend' };
  return null;
}
async function mandarUno(env, s, para, asunto, htmlTxt, texto) {
  if (s.tipo === 'Apps Script') {
    const r = await fetch(s.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clave: s.clave, para, asunto, html: htmlTxt, texto, nombre: 'CEER' }) });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { throw new Error(`Apps Script respondió ${r.status}: ${t.slice(0, 120)}`); }
    if (!j.ok) throw new Error('Apps Script: ' + (j.error || 'error'));
    return;
  }
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_DESDE || 'CEER <onboarding@resend.dev>', to: [para], subject: asunto, html: htmlTxt, text: texto }) });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 120)}`);
}

/* manda un mail ya armado a una lista; devuelve { ok, fallos } */
export async function enviar(env, origen, c, destinatarios, prefijo = '') {
  const s = await salida(env);
  if (!s) throw new Error('falta configurar la salida de mails en /mailing');
  let ok = 0; const fallos = [];
  for (const d of destinatarios) {
    try { await mandarUno(env, s, d, prefijo + c.asunto, await html(env, origen, c, d), textoPlano(c)); ok++; }
    catch (err) { fallos.push(`${d}: ${err.message}`); }
  }
  return { ok, fallos };
}

async function activos(env) {
  const { results } = await env.DB.prepare('SELECT email FROM mail_destinatarios WHERE activo = 1 ORDER BY email').all();
  return results.map((r) => r.email);
}

/* lo que toca mandar ahora (hora de Buenos Aires) */
function pendientesAhora(ms) {
  const ba = ahoraBA(ms), hoy = isoD(ba), min = ba.getUTCHours() * 60 + ba.getUTCMinutes();
  const S = [
    { tipo: 'previa', min: 16 * 60, fecha: sumar(hoy, 1) },
    { tipo: 'dia', min: 12 * 60, fecha: hoy },
    { tipo: 'consulta', min: 16 * 60 + 30, fecha: hoy },
    { tipo: 'recordatorio', min: 18 * 60, fecha: hoy }
  ];
  if (ba.getUTCDay() === 1) S.push({ tipo: 'semanal', min: 8 * 60, fecha: hoy });
  return S.filter((s) => min >= s.min && min < s.min + VENTANA_MIN);
}

/* cron de cada 5 minutos */
export async function correrMailing(env, h, origen) {
  await tablas(env);
  for (const s of pendientesAhora(Date.now())) {
    const clave = `${s.tipo}|${s.fecha}`;
    if (await env.DB.prepare('SELECT 1 FROM mail_envios WHERE clave = ?').bind(clave).first()) continue;
    const c = await contenido(env, h, s.tipo, s.fecha);
    if (!c) { await env.DB.prepare('INSERT OR IGNORE INTO mail_envios (clave, enviado, estado) VALUES (?, ?, ?)').bind(clave, Date.now(), 'sin publicaciones: no se mandó').run(); continue; }
    const lista = await activos(env);
    if (!lista.length) continue;
    const ins = await env.DB.prepare('INSERT OR IGNORE INTO mail_envios (clave, enviado, estado) VALUES (?, ?, ?)').bind(clave, Date.now(), 'enviando').run();
    if (!ins.meta.changes) continue;
    let r;
    try { r = await enviar(env, origen, c, lista); } catch (err) { r = { ok: 0, fallos: [err.message] }; }
    if (!r.ok) { await env.DB.prepare('DELETE FROM mail_envios WHERE clave = ?').bind(clave).run(); console.log('Mailing', clave, r.fallos.join(' | ')); continue; }
    await env.DB.prepare('UPDATE mail_envios SET destinatarios = ?, estado = ? WHERE clave = ?').bind(r.ok, r.fallos.length ? 'con fallos: ' + r.fallos.join(' | ').slice(0, 400) : 'enviado', clave).run();
  }
}

/* ---------------- páginas ---------------- */
export function rutasMailing(h) {
  const { exigir, pagina, esc, ok, error, redirigir } = h;

  async function mailing(request, env, url) {
    const { u, respuesta } = await exigir(request, env, { admin: true });
    if (respuesta) return respuesta;
    await tablas(env);
    let msj = '';
    if (request.method === 'POST') {
      const f = await request.formData(), acc = String(f.get('accion') || '');
      try {
        if (acc === 'agregar') {
          const email = String(f.get('email') || '').trim().toLowerCase(), nombre = String(f.get('nombre') || '').trim().slice(0, 80);
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) msj = error('El mail no es válido.');
          else { await env.DB.prepare('INSERT INTO mail_destinatarios (email, nombre, activo) VALUES (?, ?, 1) ON CONFLICT(email) DO UPDATE SET nombre = excluded.nombre, activo = 1').bind(email, nombre).run(); msj = ok(`Agregado: ${email}.`); }
        } else if (acc === 'pausar' || acc === 'activar') {
          await env.DB.prepare('UPDATE mail_destinatarios SET activo = ? WHERE email = ?').bind(acc === 'activar' ? 1 : 0, String(f.get('email'))).run(); msj = ok('Listo.');
        } else if (acc === 'quitar') {
          await env.DB.prepare('DELETE FROM mail_destinatarios WHERE email = ?').bind(String(f.get('email'))).run(); msj = ok('Quitado de la lista.');
        } else if (acc === 'salida') {
          const w = String(f.get('webhook_url') || '').trim(), k = String(f.get('webhook_clave') || '').trim();
          if (w && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(w)) msj = error('La URL tiene que ser la del web app de Apps Script (https://script.google.com/macros/s/.../exec).');
          else { await guardarConfig(env, 'webhook_url', w); if (k) await guardarConfig(env, 'webhook_clave', k); msj = ok('Salida de mails guardada.'); }
        } else if (acc === 'prueba') {
          const tipo = String(f.get('tipo')), fecha = String(f.get('fecha') || ''), para = String(f.get('para') || '').trim().toLowerCase();
          if (!TIPOS[tipo] || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) msj = error('Elegí el tipo y la fecha.');
          else {
            const c = await contenido(env, h, tipo, fecha);
            if (!c) msj = error(`El ${fechaL(fecha)} no hay nada para ese mail${tipo === 'consulta' || tipo === 'recordatorio' ? ' (o ya está todo confirmado)' : ''}.`);
            else { const r = await enviar(env, url.origin, c, [para || 'tadeobessega@gmail.com'], '[Prueba] '); msj = r.ok ? ok(`Prueba enviada a ${para || 'tadeobessega@gmail.com'}.`) : error('No salió: ' + r.fallos.join(' | ')); }
          }
        } else if (acc === 'desconfirmar') {
          await env.DB.prepare('DELETE FROM mail_publicado WHERE unidad = ?').bind(String(f.get('unidad'))).run(); msj = ok('Confirmación borrada.');
        }
      } catch (err) { msj = error(err.message); }
    }
    const { results: dest } = await env.DB.prepare('SELECT * FROM mail_destinatarios ORDER BY activo DESC, email').all();
    const { results: envios } = await env.DB.prepare('SELECT * FROM mail_envios ORDER BY enviado DESC LIMIT 15').all();
    const hoy = isoD(ahoraBA()), s = await salida(env), webhook = await config(env, 'webhook_url');
    let proximos = [], errCal = '';
    try { proximos = grupos(await calendario(env, h), hoy, sumar(hoy, 6)); } catch (err) { errCal = err.message; }
    const conf = await confirmados(env, proximos.map((g) => g.k));
    const hora = (ms) => new Date(ms - ZONA_MS).toISOString().slice(0, 16).replace('T', ' ');
    const cuerpo = `
    <h1>Mails del calendario</h1>
    <p class="bajada">Alertas por mail del calendario de publicaciones (INDEC, BCRA, Finanzas y difusiones del CEER), solo de los indicadores que tienen pestaña en la página de publicaciones.</p>
    ${msj}${s ? '' : error('Todavía no hay salida de mails configurada: cargá abajo la URL del web app de Apps Script.')}${errCal ? error('Calendario: ' + errCal) : ''}
    <section><h2>Destinatarios</h2>
      <div class="tabla"><table><tr><th>Mail</th><th>Nombre</th><th>Estado</th><th></th></tr>
      ${dest.map((d) => `<tr${d.activo ? '' : ' class="inactiva"'}><td class="mono">${esc(d.email)}</td><td>${esc(d.nombre)}</td><td>${d.activo ? 'Recibe' : 'En pausa'}</td>
        <td><div class="acciones"><form method="post" action="/mailing"><input type="hidden" name="email" value="${esc(d.email)}"><input type="hidden" name="accion" value="${d.activo ? 'pausar' : 'activar'}"><button class="link" type="submit">${d.activo ? 'Pausar' : 'Activar'}</button></form>
        <form method="post" action="/mailing"><input type="hidden" name="email" value="${esc(d.email)}"><input type="hidden" name="accion" value="quitar"><button class="link" type="submit">Quitar</button></form></div></td></tr>`).join('') || '<tr><td colspan="4">No hay nadie en la lista.</td></tr>'}
      </table></div>
      <div class="caja" style="margin-top:16px"><form method="post" action="/mailing" class="form fila"><input type="hidden" name="accion" value="agregar">
        <label>Mail<input name="email" type="email" required placeholder="nombre@gmail.com"></label>
        <label>Nombre<input name="nombre" placeholder="Opcional"></label>
        <div class="botones"><button class="boton" type="submit">Agregar</button></div></form></div>
    </section>
    <section><h2>Cuándo llegan</h2>
      <div class="tabla"><table><tr><th>Mail</th><th>Hora</th><th>Qué trae</th></tr>
        <tr><td>Aviso del día anterior</td><td class="mono">16:00</td><td>Lo que se publica al día siguiente</td></tr>
        <tr><td>Aviso del mismo día</td><td class="mono">12:00</td><td>Lo que se publica ese día</td></tr>
        <tr><td>¿Ya publicaron?</td><td class="mono">16:30</td><td>Lo del día, con un botón por indicador para confirmar</td></tr>
        <tr><td>Recordatorio</td><td class="mono">18:00</td><td>Solo lo que nadie confirmó (si está todo confirmado, no sale)</td></tr>
        <tr><td>Semana por delante</td><td class="mono">lunes 8:00</td><td>Todo lo de lunes a domingo</td></tr>
      </table></div>
      <p class="texto" style="margin-top:12px">Hora de Buenos Aires. Si un día no hay publicaciones, ese mail no sale. La respuesta vale para todos: alcanza con que una persona responda. Cada miembro puede registrar su mail en su perfil y queda en esta lista.</p>
    </section>
    <section><h2>Próximos siete días</h2>
      <div class="tabla"><table><tr><th>Día</th><th>Indicador</th><th>Respuesta</th><th></th></tr>
      ${proximos.map((g) => `<tr><td>${esc(fechaLM(g.f))}</td><td>${esc(g.pestana)}${g.propia ? ' <span class="ayuda">CEER</span>' : ''}</td><td>${conf[g.k] ? `${ETIQ[conf[g.k].estado] || 'Publicado'} <span class="ayuda">${esc(conf[g.k].quien)}, ${hora(conf[g.k].cuando)}</span>` : 'Sin respuesta'}</td>
        <td>${conf[g.k] ? `<form method="post" action="/mailing"><input type="hidden" name="accion" value="desconfirmar"><input type="hidden" name="unidad" value="${esc(g.k)}"><button class="link" type="submit">Deshacer</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="4">Sin publicaciones.</td></tr>'}
      </table></div>
    </section>
    <section><h2>Probar</h2>
      <div class="caja"><form method="post" action="/mailing" class="form fila"><input type="hidden" name="accion" value="prueba">
        <label>Mail<select name="tipo">${Object.entries(TIPOS).map(([k, t]) => `<option value="${k}">${esc(t.nombre)}</option>`).join('')}</select></label>
        <label>Fecha <span class="ayuda">(para el semanal, el lunes)</span><input name="fecha" type="date" value="${hoy}" required></label>
        <label>Enviar a<input name="para" type="email" value="tadeobessega@gmail.com"></label>
        <div class="botones"><button class="boton" type="submit">Enviar prueba</button></div></form>
        <p class="texto sin" style="margin-top:16px">Ver sin mandar: ${Object.entries(TIPOS).map(([k, t]) => `<a href="/mailing/vista?tipo=${k}&fecha=${k === 'semanal' ? (() => { let f = hoy; while (diaSem(f) !== 1) f = sumar(f, 1); return f; })() : k === 'previa' ? sumar(hoy, 1) : hoy}" target="_blank">${esc(t.nombre.toLowerCase())}</a>`).join(' · ')}.</p></div>
    </section>
    <section><h2>Salida de los mails</h2>
      <div class="caja"><p class="texto">${s ? `Configurada: ${esc(s.tipo)}.` : 'Sin configurar.'} Los mails salen desde el Gmail de Tadeo con un web app de Google Apps Script (el código está en <span class="mono">mailing/apps-script.gs</span> del repo).</p>
        <form method="post" action="/mailing" class="form fila"><input type="hidden" name="accion" value="salida">
        <label>URL del web app<input name="webhook_url" value="${esc(webhook)}" placeholder="https://script.google.com/macros/s/.../exec"></label>
        <label>Clave <span class="ayuda">(la misma que en Apps Script; vacía deja la actual)</span><input name="webhook_clave" type="password" autocomplete="off"></label>
        <div class="botones"><button class="boton" type="submit">Guardar</button></div></form></div>
    </section>
    <section><h2>Últimos envíos</h2>
      <div class="tabla"><table><tr><th>Mail</th><th>Para el día</th><th>Salió</th><th>Destinatarios</th><th>Estado</th></tr>
      ${envios.map((x) => { const [t, f] = x.clave.split('|'); return `<tr><td>${esc(TIPOS[t] ? TIPOS[t].nombre : t)}</td><td>${esc(f)}</td><td class="mono">${hora(x.enviado)}</td><td class="num">${x.destinatarios}</td><td>${esc(x.estado)}</td></tr>`; }).join('') || '<tr><td colspan="5">Todavía no salió ninguno.</td></tr>'}
      </table></div>
    </section>`;
    return pagina({ titulo: 'Mails', u, activa: '/mailing', cuerpo });
  }

  async function vista(request, env, url) {
    const { respuesta } = await exigir(request, env, { admin: true });
    if (respuesta) return respuesta;
    await tablas(env);
    const tipo = url.searchParams.get('tipo'), fecha = url.searchParams.get('fecha') || isoD(ahoraBA());
    if (!TIPOS[tipo]) return redirigir('/mailing');
    const c = await contenido(env, h, tipo, fecha);
    if (!c) return pagina({ titulo: 'Vista', cuerpo: `<h1 class="chico">Sin contenido</h1><p class="bajada">El ${esc(fechaL(fecha))} no hay nada para ese mail.</p>` });
    return new Response(await html(env, url.origin, c, 'tadeobessega@gmail.com'), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }

  /* botones "Sí, se publicó" / "No se publicó" del mail: sin sesión, con enlace firmado. Piden un clic más (POST) para
     que los revisores de enlaces del correo no respondan solos. */
  async function publicado(request, env, url) {
    await tablas(env);
    const src = request.method === 'POST' ? Object.fromEntries(await request.formData()) : Object.fromEntries(url.searchParams);
    const k = String(src.k || ''), em = String(src.e || ''), s = String(src.s || ''), v = src.v === 'no' ? 'no' : 'si';
    if (!/^\d{4}-\d{2}-\d{2}\|[\w*-]+$/.test(k) || !(await firmaOk(env, k + '|' + em, s))) return pagina({ titulo: 'Enlace no válido', cuerpo: `<div class="caja angosta"><h1 class="chico">Enlace no válido</h1><p class="bajada sin">Abrilo desde el último mail o respondé desde el panel.</p></div>` }, 400);
    const [f, ind] = k.split('|');
    let G = []; try { G = grupos(await calendario(env, h), f, f); } catch {}
    const elegidos = ind === '*' ? G : G.filter((g) => g.ind === ind);
    if (!elegidos.length) return pagina({ titulo: 'Sin publicaciones', cuerpo: `<div class="caja angosta"><h1 class="chico">No hay nada para responder</h1></div>` }, 404);
    const quien = (await env.DB.prepare('SELECT nombre FROM mail_destinatarios WHERE email = ?').bind(em).first())?.nombre || em;
    let hecho = false;
    if (request.method === 'POST') { await responder(env, elegidos.map((g) => g.k), v === 'no' ? 'no' : 'publicado', quien); hecho = true; }
    const conf = await confirmados(env, G.map((g) => g.k));
    const que = ind === '*' ? 'todo lo de ese día' : elegidos[0].pestana;
    const boton = (vv, txt, cls) => `<form method="post" action="/publicado" style="display:inline-block;margin:0 8px 8px 0"><input type="hidden" name="k" value="${esc(k)}"><input type="hidden" name="e" value="${esc(em)}"><input type="hidden" name="s" value="${esc(s)}"><input type="hidden" name="v" value="${vv}"><button class="boton${cls}" type="submit">${txt}</button></form>`;
    const cuerpo = `<div class="caja angosta">
      <h1 class="chico">${hecho ? 'Listo, quedó registrado' : v === 'no' ? '¿Confirmás que no se publicó?' : '¿Confirmás que se publicó?'}</h1>
      <p class="texto">${esc(fechaLM(f))} · ${esc(que)}</p>
      <ul style="margin:0 0 24px;padding-left:20px">${G.map((g) => `<li>${esc(g.pestana)}: ${conf[g.k] ? `${ETIQ[conf[g.k].estado] || 'Publicado'} <span class="ayuda">(${esc(conf[g.k].quien)})</span>` : 'sin responder'}</li>`).join('')}</ul>
      ${hecho ? '<p class="texto sin">Si te equivocaste, cambialo desde <a href="/publicaciones">Publicaciones</a> en el panel.</p>' : (v === 'no' ? boton('no', 'Sí, no se publicó', '') + boton('si', 'En realidad se publicó', ' gris') : boton('si', 'Sí, se publicó', '') + boton('no', 'No se publicó', ' gris'))}
    </div>`;
    return pagina({ titulo: 'Publicaciones', cuerpo });
  }

  /* ---------- seguimiento desde el panel (con sesión) ---------- */
  /* pendientes: lo de hoy desde las 16 y lo de días anteriores (desde DESDE, hasta 30 días atrás) sin respuesta */
  async function estadoDias(env, desde, hasta) {
    const G = grupos(await calendario(env, h), desde, hasta);
    return { G, conf: await confirmados(env, G.map((g) => g.k)) };
  }
  function pendientesDe(G, conf) {
    const ba = ahoraBA(), hoy = isoD(ba), min = ba.getUTCHours() * 60 + ba.getUTCMinutes();
    return G.filter((g) => !conf[g.k] && (g.f < hoy || (g.f === hoy && min >= HORA_CONFIRMAR)));
  }
  const botonesPanel = (g, estado) => `<div class="acciones" style="justify-content:flex-start">
      <form method="post" action="/confirmar"><input type="hidden" name="k" value="${esc(g.k)}"><input type="hidden" name="v" value="si"><button class="boton chico${estado === 'publicado' ? '' : ' gris'}" type="submit">Se publicó</button></form>
      <form method="post" action="/confirmar"><input type="hidden" name="k" value="${esc(g.k)}"><input type="hidden" name="v" value="no"><button class="boton chico${estado === 'no' ? ' rojo' : ' gris'}" type="submit">No se publicó</button></form></div>`;
  const filaPend = (g) => `<tr><td>${esc(fechaLM(g.f))}</td><td>${esc(g.pestana)}<div class="ayuda">${g.items.map((i) => esc(i.org + ': ' + i.t)).join('<br>')}</div></td><td>${botonesPanel(g, '')}</td></tr>`;

  /* bloque para el inicio del panel */
  async function bloqueInicio(env) {
    await tablas(env);
    const hoy = isoD(ahoraBA());
    let G, conf; try { ({ G, conf } = await estadoDias(env, [DESDE, sumar(hoy, -30)].sort()[1], hoy)); } catch { return ''; }
    const P = pendientesDe(G, conf);
    if (!P.length) return '';
    return `<section><h2>¿Se publicó?</h2>
      <p class="texto">Respondé por cada indicador si el CEER lo publicó. Lo que no se publica o queda sin respuesta cuenta como publicación perdida en el calendario.</p>
      <div class="tabla"><table><tr><th>Día</th><th>Indicador</th><th></th></tr>${P.map(filaPend).join('')}</table></div></section>`;
  }

  async function publicaciones(request, env) {
    const { u, respuesta } = await exigir(request, env);
    if (respuesta) return respuesta;
    await tablas(env);
    const hoy = isoD(ahoraBA());
    let G = [], conf = {}, err = '';
    try { ({ G, conf } = await estadoDias(env, [DESDE, sumar(hoy, -60)].sort()[1], sumar(hoy, 7))); } catch (e) { err = e.message; }
    const P = pendientesDe(G, conf);
    const pasados = G.filter((g) => g.f <= hoy && !P.includes(g)).reverse();
    const futuros = G.filter((g) => g.f > hoy);
    const perd = G.filter((g) => g.f < hoy && (!conf[g.k] || conf[g.k].estado === 'no')).length;
    const pub = G.filter((g) => conf[g.k] && conf[g.k].estado !== 'no').length;
    const hora = (ms) => new Date(ms - ZONA_MS).toISOString().slice(5, 16).replace('T', ' ').replace(/^(\d\d)-(\d\d)/, '$2/$1');
    const cuerpo = `
    <h1>Publicaciones</h1>
    <p class="bajada">Seguimiento de lo que publica el CEER según el calendario: los indicadores con pestaña en la página de publicaciones y las difusiones propias. Desde las 16 se responde si se publicó lo del día.</p>
    ${err ? error('Calendario: ' + err) : ''}
    <section><h2>Falta responder</h2>
      ${P.length ? `<div class="tabla"><table><tr><th>Día</th><th>Indicador</th><th></th></tr>${P.map(filaPend).join('')}</table></div>` : '<p class="texto">No hay nada pendiente.</p>'}
    </section>
    <section><h2>Respondidas</h2>
      <p class="texto">Desde el ${esc(fechaL(DESDE))}: ${pub} publicadas y ${perd} perdidas (no publicadas o sin respuesta). Se pueden cambiar.</p>
      <div class="tabla"><table><tr><th>Día</th><th>Indicador</th><th>Respuesta</th><th></th></tr>
      ${pasados.map((g) => `<tr><td>${esc(fechaLM(g.f))}</td><td>${esc(g.pestana)}</td><td>${conf[g.k] ? `${ETIQ[conf[g.k].estado] || 'Publicado'} <span class="ayuda">${esc(conf[g.k].quien)}, ${hora(conf[g.k].cuando)}</span>` : 'Sin respuesta'}</td><td>${botonesPanel(g, conf[g.k] ? conf[g.k].estado : '')}</td></tr>`).join('') || '<tr><td colspan="4">Todavía no hay respuestas.</td></tr>'}
      </table></div>
    </section>
    <section><h2>Próximos siete días</h2>
      <div class="tabla"><table><tr><th>Día</th><th>Indicador</th></tr>${futuros.map((g) => `<tr><td>${esc(fechaLM(g.f))}</td><td>${esc(g.pestana)}<div class="ayuda">${g.items.map((i) => esc(i.org + ': ' + i.t)).join('<br>')}</div></td></tr>`).join('') || '<tr><td colspan="2">Sin publicaciones.</td></tr>'}</table></div>
      <p class="texto" style="margin-top:12px"><a href="${PAGINA_PUB}#calendario" target="_blank" rel="noopener">Ver el calendario de la página de publicaciones ↗</a></p>
    </section>`;
    return pagina({ titulo: 'Publicaciones', u, activa: '/publicaciones', cuerpo });
  }

  async function confirmar(request, env) {
    const { u, respuesta } = await exigir(request, env);
    if (respuesta) return respuesta;
    if (request.method !== 'POST') return redirigir('/publicaciones');
    await tablas(env);
    const f = await request.formData(), k = String(f.get('k') || ''), v = f.get('v') === 'no' ? 'no' : 'publicado';
    if (/^\d{4}-\d{2}-\d{2}\|[\w-]+$/.test(k)) await responder(env, [k], v, u.nombre);
    const vuelta = new URL(request.headers.get('referer') || '/publicaciones', 'https://x').pathname;
    return redirigir(vuelta === '/' ? '/' : '/publicaciones');
  }

  /* mail propio de cada miembro (en /perfil): queda en la lista de los mails del calendario */
  async function miMail(env, u) {
    await tablas(env);
    return await env.DB.prepare('SELECT email, activo FROM mail_destinatarios WHERE usuario = ? ORDER BY activo DESC LIMIT 1').bind(u.usuario).first();
  }
  async function guardarMiMail(env, u, email) {
    await tablas(env);
    email = String(email || '').trim().toLowerCase();
    const actual = await miMail(env, u);
    if (!email) { if (actual) await env.DB.prepare('DELETE FROM mail_destinatarios WHERE usuario = ?').bind(u.usuario).run(); return 'Sacaste tu mail de la lista.'; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('El mail no es válido.');
    const otro = await env.DB.prepare('SELECT usuario FROM mail_destinatarios WHERE email = ?').bind(email).first();
    if (otro && otro.usuario && otro.usuario !== u.usuario) throw new Error('Ese mail ya lo cargó otro miembro.');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM mail_destinatarios WHERE usuario = ? AND email != ?').bind(u.usuario, email),
      env.DB.prepare('INSERT INTO mail_destinatarios (email, nombre, activo, usuario) VALUES (?, ?, 1, ?) ON CONFLICT(email) DO UPDATE SET nombre = excluded.nombre, activo = 1, usuario = excluded.usuario').bind(email, u.nombre, u.usuario)
    ]);
    return `Listo: los mails del calendario te llegan a ${email}.`;
  }

  /* estado de las publicaciones para el calendario de la página de publicaciones (público, sin nombres) */
  async function estadoPublico(request, env) {
    await tablas(env);
    const { results } = await env.DB.prepare('SELECT unidad, estado FROM mail_publicado WHERE unidad >= ?').bind(DESDE).all();
    const ba = ahoraBA();
    const cuerpo = JSON.stringify({ desde: DESDE, hoy: isoD(ba), minutos: ba.getUTCHours() * 60 + ba.getUTCMinutes(), horaConfirmar: HORA_CONFIRMAR, estados: Object.fromEntries(results.map((r) => [r.unidad, r.estado])) });
    return new Response(cuerpo, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } });
  }

  async function baja(request, env, url) {
    await tablas(env);
    const src = request.method === 'POST' ? Object.fromEntries(await request.formData()) : Object.fromEntries(url.searchParams);
    const em = String(src.e || ''), s = String(src.s || '');
    if (!(await firmaOk(env, 'baja|' + em, s))) return pagina({ titulo: 'Enlace no válido', cuerpo: `<div class="caja angosta"><h1 class="chico">Enlace no válido</h1></div>` }, 400);
    if (request.method === 'POST') {
      await env.DB.prepare('UPDATE mail_destinatarios SET activo = 0 WHERE email = ?').bind(em).run();
      return pagina({ titulo: 'Baja', cuerpo: `<div class="caja angosta"><h1 class="chico">Listo</h1><p class="bajada sin">${esc(em)} ya no recibe los mails del calendario. Para volver, pedíselo a un administrador del panel.</p></div>` });
    }
    return pagina({ titulo: 'Baja', cuerpo: `<div class="caja angosta"><h1 class="chico">Dejar de recibir los mails</h1><p class="texto">${esc(em)}</p>
      <form method="post" action="/baja"><input type="hidden" name="e" value="${esc(em)}"><input type="hidden" name="s" value="${esc(s)}"><button class="boton" type="submit">Darme de baja</button></form></div>` });
  }

  return { rutas: { '/mailing': mailing, '/mailing/vista': vista, '/publicado': publicado, '/baja': baja, '/publicaciones': publicaciones, '/confirmar': confirmar, '/estado-publicaciones.json': estadoPublico }, bloqueInicio, miMail, guardarMiMail };
}
