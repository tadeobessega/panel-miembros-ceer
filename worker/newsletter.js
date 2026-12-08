/* Newsletter del resumen del CEER: una sola suscripción, que recibe el resumen semanal y los envíos especiales.

   Entrada y alta: la página del resumen (https://resumen-ceer.tadeobessega.workers.dev) pide el mail al entrar, como la
   entrada del panel pero sin contraseña. /newsletter/entrar dice si ese mail ya está suscripto (y con qué nombre, para
   el saludo). La página pide de una el mail, el nombre y la aceptación y llama a /newsletter/alta: la suscripción
   queda hecha en el acto y llega un mail de aviso con "¿No fuiste vos? Desuscribite".
   La baja se hace desde cualquier mail (enlace firmado) o desde la página del resumen (/newsletter/salir).

   Envíos (cron de cada 5 minutos, worker/index.js):
     semanal    cuando aparece una entrega nueva en resumen/numeros/indice.json (los viernes a las 9 la publica la acción
                de GitHub) NO se manda sola: le llega un aviso a Tadeo y la entrega queda "por autorizar" en /suscriptores,
                donde se ve el PDF, la página y el mail, y se autoriza el envío. Lleva los gráficos que genera la acción
                (resumen/numeros/N-ipceer.png, N-riesgo.png y N-isceer.png si hay dato nuevo del ISCEER).
     especiales se arman y se mandan a mano desde /suscriptores.
   Todo va a la cola de worker/correo.js por la salida "newsletter" (el Gmail del CEER): lo que no entra en el cupo diario
   sale al otro día. Límites en el README. */
import { ORIGEN, ahoraBA, isoD, e, C, MONO, SANS, marco, boton, firmar, firmaOk, encolar, drenar, tablasCorreo, hayCupo, enviarYa } from './correo.js';

const PUB = 'https://publicaciones-ceer.tadeobessega.workers.dev';
const RESUMEN = 'https://resumen-ceer.tadeobessega.workers.dev/'; // página pública del resumen (Worker propio, sin enlaces al bot)
const MONITOR = 'https://estudiosrenovacion.tadeobessega.workers.dev/pages/monitor/'; // página provisoria del sitio (estudiosrenovacion.com está caído)
const ORIGENES_ALTA = ['https://resumen-ceer.tadeobessega.workers.dev', PUB];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MAX_CONFIRMACIONES_DIA = 60; // tope de mails de confirmación por día (frena abusos del formulario)
export const CONSENTIMIENTO = 'Acepto recibir por mail el resumen semanal y los envíos especiales del CEER';

let listas = false;
export async function tablasNews(env) {
  if (listas) return;
  await tablasCorreo(env);
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS news_suscriptores (email TEXT PRIMARY KEY, nombre TEXT NOT NULL DEFAULT '', frecuencia TEXT NOT NULL DEFAULT 'semanal', estado TEXT NOT NULL DEFAULT 'pendiente', creado INTEGER NOT NULL, confirmado INTEGER, baja INTEGER, pedido INTEGER, consentimiento TEXT, ip TEXT, origen TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS news_envios (clave TEXT PRIMARY KEY, creado INTEGER NOT NULL, destinatarios INTEGER NOT NULL DEFAULT 0, detalle TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS news_intentos (ip TEXT NOT NULL, cuando INTEGER NOT NULL)`)
  ]);
  try { await env.DB.prepare("ALTER TABLE news_envios ADD COLUMN estado TEXT NOT NULL DEFAULT 'enviado'").run(); } catch (e) { /* ya existe */ }
  listas = true;
}

/* ---------------- datos del resumen ---------------- */
async function leerJSON(h, env, ruta) { const a = await h.leerRepo(env, ruta); if (!a) throw new Error('no se pudo leer ' + ruta); return JSON.parse(a.texto || await (await fetch(a.url)).text()); }
const indice = (h, env) => leerJSON(h, env, 'resumen/numeros/indice.json');
const numero0 = (h, env, n) => leerJSON(h, env, `resumen/numeros/${n}.json`);
/* el número con el titular del índice (el titular del mail sale de ahí) */
const numero = async (h, env, n) => { const [N, I] = await Promise.all([numero0(h, env, n), indice(h, env)]); const x = I.find((y) => y.n === +n); return { ...N, titular: N.titular || (x && x.titular) || '' }; };
const fechaL = (f) => `${+f.slice(8)} de ${MESES[+f.slice(5, 7) - 1]}`;

/* ---------------- piezas del mail ---------------- */
/* sección del monitor del CEER con la serie completa de cada dato */
const PANEL = [[/d[oó]lar|riesgo|reservas|TIR|bonos|brecha|cambi|liqui|CCL|MEP|merval/i, 'cambio'], [/inflaci|IPC|precio|canasta|IPCEER/i, 'precios'],
  [/salari|desocup|empleo|pobreza|dotaci|trabajo|ISCEER/i, 'trabajo'], [/EMAE|actividad|industri|construcci|miner|capacidad|IPI|ISAC/i, 'actividad'],
  [/comerci|export|import|ICA|turis/i, 'externo'], [/monetari|base monetaria|M2|tasa/i, 'monetaria']];
const PROPIO = /IPCEER|ISCEER/i; // las series de los índices propios no están en el monitor
const enMonitor = (t) => PROPIO.test(t) ? null : MONITOR + '#' + ((PANEL.find(([re]) => re.test(t)) || [0, 'resumen'])[1]);
const masCEER = () => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;background:#fff;border:1px solid ${C.LINEA}"><tr><td style="padding:16px 18px;font-family:${SANS};font-size:14px;line-height:21px;color:${C.TINTA}">
  <b style="font-family:${MONO}">Más del CEER</b><br>Tocá un dato para ver la serie completa en el <a href="${MONITOR}" style="color:${C.AZUL}">monitor económico</a>, o armá tus propios gráficos en el <a href="${MONITOR}#generador" style="color:${C.AZUL}">generador de gráficos</a>.</td></tr></table>`;
function destacados(D) {
  const celda = (d) => { const l = enMonitor(d.r); return `<td width="50%" valign="top" style="padding:0 6px 12px">${l ? `<a href="${l}" style="text-decoration:none;color:inherit;display:block">` : ''}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${C.LINEA};border-top:3px solid ${C.TINTA}"><tr><td style="padding:14px 16px 16px">
      <div style="font-family:${SANS};font-size:12px;line-height:16px;color:${C.GRIS};min-height:32px">${e(d.r)}</div>
      <div style="font-family:${MONO};font-weight:600;font-size:28px;line-height:34px;color:${d.am ? C.AMBAR7 : C.TINTA};margin-top:6px">${e(d.v)}</div>
      <div style="font-family:${MONO};font-size:12px;line-height:16px;color:${C.GRIS};margin-top:4px">${e(d.c || '')}</div>
    </td></tr></table>${l ? '</a>' : ''}</td>`; };
  let h = '';
  for (let i = 0; i < D.length; i += 2) h += `<tr>${celda(D[i])}${D[i + 1] ? celda(D[i + 1]) : '<td width="50%"></td>'}</tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 -6px;width:calc(100% + 12px)">${h}</table>`;
}
const titulo2 = (t) => `<div style="font-family:${MONO};font-weight:700;font-size:18px;line-height:24px;color:${C.TINTA};margin:20px 0 8px">${e(t)}</div>`;
const parrafo = (t) => `<p style="font-family:${SANS};font-size:15px;line-height:23px;color:${C.TINTA};margin:0 0 12px">${e(t)}</p>`;
function ultimos(U) {
  if (!U || !U.length) return '';
  return titulo2('Últimos datos') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${C.LINEA}">${U.map((u, i) => `<tr>
    <td style="padding:10px 14px;${i ? `border-top:1px solid ${C.LINEA};` : ''}font-family:${SANS};font-size:14px;line-height:19px;color:${C.TINTA}">${enMonitor(u.n) ? `<a href="${enMonitor(u.n)}" style="color:${C.TINTA};text-decoration:none">${e(u.n)}</a>` : e(u.n)}<div style="font-size:12px;color:${C.GRIS}">${e(u.per)} · ${e(u.f)}</div></td>
    <td align="right" style="padding:10px 14px;${i ? `border-top:1px solid ${C.LINEA};` : ''}font-family:${MONO};font-weight:600;font-size:16px;color:${C.TINTA};white-space:nowrap">${e(u.v)}<div style="font-weight:400;font-size:12px;color:${C.GRIS}">${e(u.cmp || '')}</div></td></tr>`).join('')}</table>`;
}

/* aviso del pie, con los enlaces del suscriptor (se completan por destinatario) */
const AVISO = `Te llega porque te suscribiste al resumen del CEER. <a href="{{BAJA}}" style="color:${C.GRIS}">Darme de baja</a>.`;
const AVISO_COMPARTIDO = 'Te llega porque alguien del CEER te lo compartió. Para recibirlo cada viernes, entrá a la página del resumen con tu mail y tu nombre.';
const grafico = (src, alt) => src ? `<img src="${src}" width="600" alt="${e(alt)}" style="display:block;width:100%;max-width:600px;box-sizing:border-box;height:auto;border:1px solid ${C.LINEA};margin:4px 0 14px">` : '';

const MC = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dmc = (f) => `${+f.slice(8)}-${MC[+f.slice(5, 7) - 1]}`;
const primeraOracion = (t) => { const m = String(t || '').match(/^.+?[.:](?=\s+[A-ZÁÉÍÓÚÑ¿]|$)/); return m ? m[0] : String(t || ''); };
/* titular del número con las mayúsculas que corresponden: "IPCEER 0,18% · Riesgo país 984" */
const titular = (t) => String(t || '').split(' · ').map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(' · ');
function bajadaSemanal(N) {
  const I = N.ipceer, R = (N.mercados && N.mercados.tablero || []).find((x) => x.k === 'riesgo'), P = [];
  const pc = (v) => v.toFixed(2).replace('.', ',') + '%';
  if (I && I.var != null) P.push(`Los alimentos en GBA subieron ${pc(I.var)} en la semana${I.previa != null ? `, ${I.var < I.previa ? 'menos' : I.var > I.previa ? 'más' : 'lo mismo'} que la anterior (${pc(I.previa)})` : ''}`);
  if (R && R.var != null) P.push(`el riesgo país ${R.var > 0 ? 'subió' : R.var < 0 ? 'bajó' : 'quedó igual,'} ${R.var ? Math.abs(R.var) + ' puntos, ' : ''}a ${R.v.replace(' pb', '')}`);
  return P.length ? P.join(' y ') + '.' : '';
}
/* gráficos de la entrega: url o null si la acción del resumen no lo generó */
async function graficos(n) {
  const G = {};
  await Promise.all(['ipceer', 'riesgo', 'isceer'].map(async (k) => {
    const url = `${RESUMEN}numeros/${n}-${k}.png`;
    /* la versión (etag) va en la dirección: Apps Script guarda las imágenes en caché por dirección y si no mandaría la vieja */
    try { const r = await fetch(url, { method: 'HEAD' }); const v = (r.headers.get('etag') || '').replace(/[^\w]/g, '').slice(-16); G[k] = r.ok ? (v ? `${url}?v=${v}` : url) : null; } catch { G[k] = null; }
  }));
  return G;
}
export function mailSemanal(N, G = {}, aviso = AVISO) {
  const sec = (t, img, alt, txt) => titulo2(t) + grafico(img, alt) + (txt ? parrafo(primeraOracion(txt)) : '');
  const indec = (N.indec || []).filter((b) => b.titulo && b.cifra);
  const cuerpo = destacados(N.destacados || []) +
    (N.ipceer ? sec('IPCEER', G.ipceer, 'IPCEER semanal: alimentos y bebidas en GBA', N.ipceer.texto) : '') +
    (N.mercados ? sec('Riesgo país', G.riesgo, 'Riesgo país', N.mercados.textoRiesgo) : '') +
    (G.isceer && N.isceer ? sec('ISCEER', G.isceer, 'Salarios registrados e inflación', N.isceer.texto) : '') +
    (indec.length ? titulo2('Datos del INDEC de la semana') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${C.LINEA}">${indec.map((b, i) => `<tr><td style="padding:10px 14px;${i ? `border-top:1px solid ${C.LINEA};` : ''}font-family:${SANS};font-size:14px;color:${C.TINTA}">${e(b.titulo)}</td><td align="right" style="padding:10px 14px;${i ? `border-top:1px solid ${C.LINEA};` : ''}font-family:${MONO};font-weight:700;font-size:16px;color:${C.TINTA};white-space:nowrap">${e(b.cifra)}</td></tr>`).join('')}</table>` : '') +
    `<div style="margin-top:22px">${boton(`${RESUMEN}#${N.n}`, 'Leer la entrega completa')}${N.pdf ? boton(`${RESUMEN}numeros/${N.n}.pdf`, 'Descargar el PDF', 'blanco') : ''}</div>` + masCEER();
  const tit = titular(N.titular || ''), fecha = `${dmc(N.desde)} al ${dmc(N.hasta)}`;
  const asunto = `Resumen semanal #${N.n}${tit ? ': ' + tit : ''}`;
  return { asunto, html: marco({ asunto, producto: `Resumen semanal #${N.n}`, fecha, titulo: tit || `Resumen semanal #${N.n}`, bajada: bajadaSemanal(N), preheader: bajadaSemanal(N), cuerpo, aviso }),
    texto: `Resumen semanal #${N.n}, ${fecha}\n${tit}\n\n${(N.destacados || []).map((d) => `${d.r}: ${d.v} (${d.c || ''})`).join('\n')}\n\nLeelo completo: ${RESUMEN}#${N.n}\n\nDarte de baja: {{BAJA}}` };
}

/* invitación para entrar a la página del resumen (los invitados se suscriben al entrar) */
export function mailInvitacion(N, nombre) {
  const asunto = 'Te invitamos al Resumen semanal del CEER';
  const cuerpo = parrafo(`${nombre ? 'Hola, ' + nombre + '. ' : ''}Armamos el Resumen semanal del CEER: los datos de la economía de cada semana en una sola página, con gráficos, el informe en PDF y el monitor económico para seguir cada serie.`) +
    parrafo('Entrá con tu mail y tu nombre: quedás suscripto y te llega cada viernes.') +
    (N ? destacados(N.destacados || []) : '') +
    `<div style="margin-top:18px">${boton(RESUMEN, 'Entrar al resumen')}</div>` + masCEER();
  return { asunto, html: marco({ asunto, producto: 'Resumen semanal', fecha: N ? `${dmc(N.desde)} al ${dmc(N.hasta)}` : '', titulo: 'Los datos de la semana, en un solo lugar', bajada: '', cuerpo, aviso: 'Te llega porque alguien del CEER te invitó. Si no entrás, no te va a llegar nada más.' }),
    texto: `${asunto}\n\nEntrá con tu mail y tu nombre: ${RESUMEN}` };
}

/* especial: armado a mano en /suscriptores */
export function mailEspecial({ asunto, volanta, titulo, bajada, texto, imagen, boton: b, enlace }) {
  const cuerpo = (imagen ? grafico(imagen, titulo) : '') + String(texto || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map(parrafo).join('') +
    (b && enlace ? `<div style="margin-top:12px">${boton(e(enlace), e(b))}</div>` : '') + masCEER();
  return { asunto, html: marco({ asunto, producto: 'CEER', volanta: volanta ? `<span style="color:${C.CIAN3}">/</span> ${e(volanta)}` : '', titulo, bajada, cuerpo, aviso: AVISO }),
    texto: `${titulo}\n\n${texto || ''}${enlace ? `\n\n${enlace}` : ''}\n\nDarte de baja: {{BAJA}}` };
}

function mailAlta(baja, nombre) {
  const asunto = 'Te suscribiste al Resumen semanal del CEER';
  const cuerpo = parrafo(`${nombre ? 'Hola, ' + nombre + '. ' : ''}Se suscribieron con este mail al Resumen semanal del CEER: te va a llegar cada viernes, junto con los envíos especiales.`) +
    `<div style="margin:8px 0 12px">${boton(RESUMEN, 'Entrar al resumen')}</div>` +
    `<p style="font-family:${SANS};font-size:14px;line-height:21px;color:${C.GRIS};margin:12px 0 0">¿No fuiste vos? <a href="${baja}" style="color:${C.AZUL}">Desuscribite</a>.</p>`;
  return { asunto, html: marco({ asunto, producto: 'Resumen semanal', titulo: 'Ya estás suscripto', bajada: '', cuerpo, aviso: 'Centro de Estudios Económicos Renovación.' }), texto: `${asunto}. ¿No fuiste vos? Desuscribite: ${baja}` };
}

/* enlaces firmados de cada suscriptor */
const enlaces = async (env, email) => ({
  BAJA: `${ORIGEN}/newsletter/baja?e=${encodeURIComponent(email)}&s=${await firmar(env, 'nbaja|' + email)}`,
  CONF: `${ORIGEN}/newsletter/confirmar?e=${encodeURIComponent(email)}&s=${await firmar(env, 'nalta|' + email)}`
});
const completar = (t, L) => t.replace(/\{\{(BAJA)\}\}/g, (_, k) => L[k]);

async function encolarNewsletter(env, m, ref) {
  const { results } = await env.DB.prepare("SELECT email FROM news_suscriptores WHERE estado = 'activo' ORDER BY confirmado").all();
  const M = [];
  for (const r of results) { const L = await enlaces(env, r.email); M.push({ para: r.email, asunto: m.asunto, html: completar(m.html, L), texto: completar(m.texto, L), tipo: 'newsletter', ref }); }
  await encolar(env, M);
  return M.length;
}

/* ---------------- cron ---------------- */
export async function correrNewsletter(env, h) {
  await tablasNews(env);
  const ba = ahoraBA(), min = ba.getUTCMinutes();
  /* el número sale los viernes a las 9: se mira cada 5 minutos viernes y sábado, y una vez por hora el resto */
  if (![5, 6].includes(ba.getUTCDay()) && min >= 5) return;
  const I = await indice(h, env);
  if (!I.length) return;
  const ult = I[0], N = await numero(h, env, ult.n), pub = N.publicado || ult.hasta;
  const hoy = isoD(ba), dias = (Date.parse(hoy) - Date.parse(pub)) / 864e5;
  if (dias > 3) return;
  const cs = `semanal|${N.n}`;
  if (!(await env.DB.prepare('SELECT 1 FROM news_envios WHERE clave = ?').bind(cs).first())) {
    /* la entrega no sale sola: queda por autorizar y le llega un aviso a Tadeo */
    await env.DB.prepare("INSERT INTO news_envios (clave, creado, estado, detalle) VALUES (?, ?, 'por autorizar', ?)").bind(cs, Date.now(), N.semana).run();
    const asunto = `Entrega #${N.n} del resumen lista para revisar`;
    await encolar(env, [{ para: 'tadeobessega@gmail.com', asunto, tipo: 'alerta', ref: cs, texto: `${asunto}: ${ORIGEN}/suscriptores`,
      html: marco({ asunto, producto: `Resumen semanal #${N.n}`, fecha: `${dmc(N.desde)} al ${dmc(N.hasta)}`, titulo: 'Lista para revisar', bajada: 'La entrega no sale a los suscriptores hasta que la autorices en el panel.',
        cuerpo: destacados(N.destacados || []) + `<div style="margin-top:18px">${boton(ORIGEN + '/suscriptores', 'Revisar y autorizar')}${N.pdf ? boton(`${RESUMEN}numeros/${N.n}.pdf`, 'Ver el PDF', 'blanco') : ''}</div>`, aviso: 'Aviso del panel de miembros del CEER.' }) }]);
  }
}

/* ---------------- páginas públicas ---------------- */
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 469 110" width="100%" height="100%"><path fill="currentColor" d="M60.5 110Q31.6 110 15.8 95.8Q0 81.5 0 54.8Q0 28.8 14.4 14.4Q28.8 0 55.5 0Q71.9 0 83.7 6.4Q95.4 12.8 100.3 24.5L80.7 40.1Q76.3 33.2 69.5 29.4Q62.8 25.7 54.7 25.7Q42 25.7 34.9 33Q27.7 40.3 27.7 53.8Q27.7 68.7 36.9 76.5Q46 84.3 62.9 84.3Q70.1 84.3 77.2 83.6Q84.4 82.9 91.2 81.7L94 107Q85.9 108.8 77.3 109.4Q68.7 110 60.5 110ZM156.5 110Q129 110 114 95.8Q99 81.5 99 54.8Q99 28.8 111.8 14.4Q124.5 0 147.7 0Q170.4 0 182.8 13.3Q195.2 26.6 195.2 52Q195.2 59.2 194.6 65.7H116.8V46.9H168.6Q168.6 36.2 163.1 30.5Q157.7 24.8 147.9 24.8Q137.3 24.8 131.4 32.3Q125.6 39.9 125.6 53.8Q125.6 68.8 134.2 76.6Q142.9 84.4 158.9 84.4Q166.1 84.4 173.1 83.7Q180.1 82.9 187.4 81.6L190 107.2Q179.8 109 171.4 109.5Q163 110 156.5 110ZM255.5 110Q228 110 213 95.8Q198 81.5 198 54.8Q198 28.8 210.8 14.4Q223.5 0 246.7 0Q269.4 0 281.8 13.3Q294.2 26.6 294.2 52Q294.2 59.2 293.6 65.7H215.8V46.9H267.6Q267.6 36.2 262.1 30.5Q256.7 24.8 246.9 24.8Q236.3 24.8 230.4 32.3Q224.6 39.9 224.6 53.8Q224.6 68.8 233.2 76.6Q241.9 84.4 257.9 84.4Q265.1 84.4 272.1 83.7Q279.1 82.9 286.4 81.6L289 107.2Q278.8 109 270.4 109.5Q262 110 255.5 110ZM345.8 62.4 339.6 25.9H348.7Q350.3 0 375.8 0Q390.9 0 399 11.1Q407 22.2 407 43.1H380Q380 33.7 376.6 29.6Q373.1 25.5 365.5 25.5Q355.6 25.5 350.7 35.1Q345.8 44.7 345.8 62.4ZM296.4 108V84.8H370.6V108ZM318.8 108V2H341.8L345.8 32.4V108ZM300.4 25.2V2H340.4L342.4 25.2Z"/><rect fill="var(--cursor,#f7ac4d)" x="417" y="87" width="52" height="21"/></svg>`;
const FAVICON = `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 512 512'><rect width='512' height='512' fill='%23f6f7f9'/><path fill='%232840a5' d='M223.4 351.2Q174.3 351.2 147.5 327Q120.6 302.8 120.6 257.4Q120.6 213.2 145.1 188.7Q169.6 164.2 214.9 164.2Q242.8 164.2 262.8 175.1Q282.8 186 291.1 205.8L257.8 232.4Q250.3 220.6 238.8 214.3Q227.4 207.9 213.6 207.9Q192 207.9 179.8 220.3Q167.7 232.7 167.7 255.7Q167.7 281 183.2 294.2Q198.8 307.5 227.5 307.5Q239.8 307.5 251.9 306.3Q264.1 305.1 275.6 303.1L280.4 346.1Q266.6 349.2 252 350.2Q237.4 351.2 223.4 351.2Z'/><rect fill='%23d6810c' x='303' y='312.1' width='88.4' height='35.7'/></svg>">`;
export function paginaPublica(titulo, cuerpo, status = 200) {
  return new Response(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>CEER · ${e(titulo)}</title>${FAVICON}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap"><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/cascadia-code@5.3.0/700.css">
<style>*{box-sizing:border-box}body{min-height:100vh;display:flex;flex-direction:column;margin:0;background:#f6f7f9;color:#171a24;font:15px/1.55 Inter,system-ui,sans-serif}
header{background:#fff;border-bottom:1px solid #dfe1e5}header div,footer div{max-width:720px;margin:0 auto;padding:0 20px;height:64px;display:flex;align-items:baseline;gap:12px;padding-top:20px}
.lg{display:inline-block;width:102px;height:24px}.lg svg{display:block}header b{font:600 20px/24px Inter,sans-serif;border-left:1px solid #c6c9d0;padding-left:12px}
main{flex:1 0 auto;max-width:720px;width:100%;margin:0 auto;padding:48px 20px 64px}h1{font:700 32px/40px "Cascadia Code",Consolas,monospace;margin:0 0 12px}
.caja{background:#fff;border:1px solid #dfe1e5;padding:28px}p{margin:0 0 16px}.gris{color:#5d6069;font-size:14px}
button,.btn{font:600 15px Inter,sans-serif;background:#2840a5;color:#fff;border:0;padding:12px 22px;cursor:pointer;text-decoration:none;display:inline-block;margin:0 8px 8px 0}.btn.b,button.b{background:#fff;color:#171a24;box-shadow:inset 0 0 0 1px #dfe1e5}
label{display:block;margin:0 0 10px}footer{background:#2840a5;color:#fff;flex-shrink:0}footer div{height:72px;padding-top:26px}footer .lg{width:119px;height:28px}footer span:last-child{font-size:14px}</style></head>
<body><header><div><span class="lg" style="color:#2840a5;--cursor:#d6810c">${LOGO}</span><b>Resumen semanal</b></div></header><main><div class="caja">${cuerpo}</div></main>
<footer><div><span class="lg" style="color:#fff;--cursor:#f7ac4d">${LOGO}</span><span>Centro de Estudios Económicos Renovación</span></div></footer></body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

const form = (accion, campos, botones) => `<form method="post" action="${accion}">${Object.entries(campos).map(([k, v]) => `<input type="hidden" name="${k}" value="${e(v)}">`).join('')}${botones}</form>`;
const validoMail = (m) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$/i.test(m) && m.length <= 200;
async function ipHash(request) { const ip = request.headers.get('cf-connecting-ip') || ''; const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ceer|' + ip)); return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join(''); }

export function rutasNewsletter(h) {
  const { exigir, pagina, esc, ok, error } = h;
  const cors = (request) => { const o = request.headers.get('origin'); return ORIGENES_ALTA.includes(o) ? { 'access-control-allow-origin': o, vary: 'origin' } : {}; };
  const json = (request, obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors(request) } });
  const preflight = (request) => new Response(null, { headers: { ...cors(request), 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
  /* pedidos que llegan desde la página del resumen: controla el origen y la cantidad por IP */
  async function publico(request, env, maxHora) {
    if (request.method === 'OPTIONS') return { r: preflight(request) };
    if (request.method !== 'POST') return { r: json(request, { ok: false, error: 'Usá el formulario.' }, 405) };
    const o = request.headers.get('origin');
    if (o && !ORIGENES_ALTA.includes(o) && o !== ORIGEN) return { r: json(request, { ok: false, error: 'Origen no permitido.' }, 403) };
    await tablasNews(env);
    const ip = await ipHash(request), ahora = Date.now();
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM news_intentos WHERE ip = ? AND cuando > ?').bind(ip, ahora - 3600e3).first();
    if (n.n >= maxHora) return { r: json(request, { ok: false, error: 'Demasiados pedidos seguidos. Probá en un rato.' }, 429) };
    await env.DB.prepare('INSERT INTO news_intentos (ip, cuando) VALUES (?, ?)').bind(ip, ahora).run();
    if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM news_intentos WHERE cuando < ?').bind(ahora - 86400e3).run();
    const f = await request.formData();
    return { f, ip, o, email: String(f.get('email') || '').trim().toLowerCase() };
  }

  /* entrada a la página del resumen: dice si el mail ya está suscripto y con qué nombre (para el saludo) */
  async function entrar(request, env) {
    const p = await publico(request, env, 30);
    if (p.r) return p.r;
    if (!validoMail(p.email)) return json(request, { ok: false, error: 'Revisá el mail.' }, 400);
    const sus = await env.DB.prepare('SELECT nombre, estado FROM news_suscriptores WHERE email = ?').bind(p.email).first();
    if (!sus || sus.estado === 'baja') return json(request, { ok: true, nuevo: true, deBaja: !!sus });
    return json(request, { ok: true, nombre: sus.nombre.split(' ')[0], pendiente: sus.estado === 'pendiente' });
  }

  /* alta desde la página del resumen */
  async function alta(request, env) {
    const p = await publico(request, env, 10);
    if (p.r) return p.r;
    const { f, ip, o, email } = p;
    if (String(f.get('web') || '')) return json(request, { ok: true }); // trampa para robots
    const nombre = String(f.get('nombre') || '').trim().slice(0, 80);
    if (!validoMail(email)) return json(request, { ok: false, error: 'Revisá el mail.' }, 400);
    if (!nombre) return json(request, { ok: false, error: 'Contanos tu nombre.' }, 400);
    if (f.get('acepto') !== 'si') return json(request, { ok: false, error: 'Tenés que aceptar recibir el resumen.' }, 400);
    const ahora = Date.now(), corto = nombre.split(' ')[0];
    const ya = await env.DB.prepare('SELECT * FROM news_suscriptores WHERE email = ?').bind(email).first();
    if (ya && ya.estado === 'activo') {
      if (nombre !== ya.nombre) await env.DB.prepare('UPDATE news_suscriptores SET nombre = ? WHERE email = ?').bind(nombre, email).run();
      return json(request, { ok: true, nombre: corto });
    }
    const hoy0 = Date.parse(isoD(ahoraBA()) + 'T03:00:00Z');
    const avisos = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_cola WHERE tipo = 'confirmacion' AND creado >= ?").bind(hoy0).first();
    await env.DB.prepare(`INSERT INTO news_suscriptores (email, nombre, estado, creado, confirmado, pedido, consentimiento, ip, origen) VALUES (?, ?, 'activo', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET nombre = excluded.nombre, estado = 'activo', confirmado = excluded.confirmado, pedido = excluded.pedido, consentimiento = excluded.consentimiento, ip = excluded.ip, origen = excluded.origen, baja = NULL`)
      .bind(email, nombre, ahora, ahora, ahora, CONSENTIMIENTO, ip, o || '').run();
    /* aviso de alta (no hace falta confirmar): con "¿No fuiste vos? Desuscribite" */
    if (avisos.n < MAX_CONFIRMACIONES_DIA) {
      const L = await enlaces(env, email), m = mailAlta(L.BAJA, corto);
      await encolar(env, [{ para: email, asunto: m.asunto, html: m.html, texto: m.texto, tipo: 'confirmacion', ref: 'alta' }]);
      try { await drenar(env, 2); } catch {}
    }
    return json(request, { ok: true, nombre: corto });
  }

  /* baja desde la página del resumen */
  async function salir(request, env) {
    const p = await publico(request, env, 10);
    if (p.r) return p.r;
    if (!validoMail(p.email)) return json(request, { ok: false, error: 'Revisá el mail.' }, 400);
    await env.DB.prepare("UPDATE news_suscriptores SET estado = 'baja', baja = ? WHERE email = ?").bind(Date.now(), p.email).run();
    await env.DB.prepare("DELETE FROM mail_cola WHERE para = ? AND estado = 'pendiente' AND tipo = 'newsletter'").bind(p.email).run();
    return json(request, { ok: true });
  }

  async function datos(request, env, url, prefijo) {
    await tablasNews(env);
    const src = request.method === 'POST' ? Object.fromEntries(await request.formData()) : Object.fromEntries(url.searchParams);
    const em = String(src.e || ''), s = String(src.s || '');
    const valido = await firmaOk(env, prefijo + '|' + em, s);
    const sus = valido ? await env.DB.prepare('SELECT * FROM news_suscriptores WHERE email = ?').bind(em).first() : null;
    return { src, em, s, valido: valido && !!sus, sus };
  }
  const invalido = () => paginaPublica('Enlace no válido', '<h1>Enlace no válido</h1><p>Abrilo desde el último mail que te llegó.</p>', 400);

  async function confirmar(request, env, url) {
    const d = await datos(request, env, url, 'nalta');
    if (!d.valido) return invalido();
    if (request.method === 'POST' || d.sus.estado === 'activo') {
      if (d.sus.estado !== 'activo') await env.DB.prepare("UPDATE news_suscriptores SET estado = 'activo', confirmado = ?, baja = NULL WHERE email = ?").bind(Date.now(), d.em).run();
      return paginaPublica('Suscripción confirmada', `<h1>Listo, ya estás suscripto</h1><p>Te va a llegar el resumen semanal del CEER los viernes, y los envíos especiales, a <b>${e(d.em)}</b>.</p><a class="btn" href="${RESUMEN}">Ver el último número</a>`);
    }
    return paginaPublica('Confirmar suscripción', `<h1>Confirmá tu suscripción</h1><p>Vas a recibir el resumen semanal y los envíos especiales del CEER en <b>${e(d.em)}</b>.</p>${form('/newsletter/confirmar', { e: d.em, s: d.s }, '<button type="submit">Confirmar</button>')}<p class="gris">${e(CONSENTIMIENTO)}</p>`);
  }

  async function baja(request, env, url) {
    const d = await datos(request, env, url, 'nbaja');
    if (!d.valido) return invalido();
    if (request.method === 'POST') {
      await env.DB.prepare("UPDATE news_suscriptores SET estado = 'baja', baja = ? WHERE email = ?").bind(Date.now(), d.em).run();
      await env.DB.prepare("DELETE FROM mail_cola WHERE para = ? AND estado = 'pendiente' AND tipo = 'newsletter'").bind(d.em).run();
      return paginaPublica('Baja', `<h1>Listo, te diste de baja</h1><p><b>${e(d.em)}</b> ya no recibe el resumen del CEER. Si fue sin querer, te podés volver a suscribir entrando a <a href="${RESUMEN}">la página del resumen</a>.</p>`);
    }
    return paginaPublica('Baja', `<h1>Dejar de recibir el resumen</h1><p>${e(d.em)}</p>${form('/newsletter/baja', { e: d.em, s: d.s }, '<button type="submit">Darme de baja</button>')}`);
  }
  /* enlaces viejos de "cambiar la frecuencia": ya hay una sola suscripción */
  async function preferencias(request, env, url) {
    const d = await datos(request, env, url, 'npref');
    if (!d.valido) return invalido();
    return paginaPublica('Suscripción', `<h1>Hay una sola suscripción</h1><p>Te llega el resumen semanal y los envíos especiales del CEER. Si no querés recibirlos más, podés darte de baja.</p>${form('/newsletter/baja', { e: d.em, s: await firmar(env, 'nbaja|' + d.em) }, '<button type="submit" class="b">Darme de baja</button>')}`);
  }

  /* administración (panel, solo admin) */
  async function suscriptores(request, env, url) {
    const { u, respuesta } = await exigir(request, env, { admin: true });
    if (respuesta) return respuesta;
    await tablasNews(env);
    let msj = '', vista = '', vistaN = 0;
    const especial = (f) => ({ asunto: String(f.get('asunto') || '').trim().slice(0, 200), volanta: String(f.get('volanta') || '').trim().slice(0, 120), titulo: String(f.get('titulo') || '').trim().slice(0, 140),
      bajada: String(f.get('bajada') || '').trim().slice(0, 400), texto: String(f.get('texto') || '').slice(0, 8000), imagen: /^https:\/\/\S+\.png$/i.test(String(f.get('imagen') || '').trim()) ? String(f.get('imagen')).trim() : '',
      boton: String(f.get('boton') || '').trim().slice(0, 60), enlace: /^https:\/\//.test(String(f.get('enlace') || '').trim()) ? String(f.get('enlace')).trim() : '' });
    let borrador = {};
    if (request.method === 'POST') {
      const f = await request.formData(), acc = f.get('accion');
      try {
        if (acc === 'quitar') { await env.DB.prepare('DELETE FROM news_suscriptores WHERE email = ?').bind(String(f.get('email'))).run(); msj = ok('Quitado.'); }
        else if (acc === 'prueba' || acc === 'vista-semanal') {
          const n = +f.get('n'), para = String(f.get('para') || 'tadeobessega@gmail.com').trim().toLowerCase();
          const N = await numero(h, env, n), m = mailSemanal(N, await graficos(n));
          if (acc === 'vista-semanal') { vista = m.html.replace(/\{\{BAJA\}\}/g, '#'); vistaN = n; }
          else { const L = await enlaces(env, para); await enviarYa(env, { para, asunto: '[Prueba] ' + m.asunto, html: completar(m.html, L), texto: completar(m.texto, L) }, 'newsletter'); msj = ok(`Prueba de la entrega #${n} enviada a ${para}.`); }
        } else if (acc === 'autorizar') {
          const n = +f.get('n'), clave = `semanal|${n}`;
          if (f.get('confirmo') !== 'si') msj = error('Marcá la casilla para confirmar el envío.');
          else {
            const ya = await env.DB.prepare('SELECT estado FROM news_envios WHERE clave = ?').bind(clave).first();
            if (ya && ya.estado === 'enviado') msj = error(`La entrega #${n} ya se mandó.`);
            else {
              const N = await numero(h, env, n), cant = await encolarNewsletter(env, mailSemanal(N, await graficos(n)), clave);
              await env.DB.prepare(`INSERT INTO news_envios (clave, creado, destinatarios, estado, detalle) VALUES (?, ?, ?, 'enviado', ?)
                ON CONFLICT(clave) DO UPDATE SET destinatarios = excluded.destinatarios, estado = 'enviado', detalle = excluded.detalle`).bind(clave, Date.now(), cant, `autorizó ${u.nombre}`).run();
              msj = ok(`Entrega #${n} autorizada: quedó en la cola para ${cant} suscriptores.`);
            }
          }
        } else if (acc === 'invitar') {
          const lista = [...new Set(String(f.get('mails') || '').toLowerCase().split(/[\s,;]+/).filter(validoMail))];
          if (!lista.length) msj = error('No hay mails válidos.');
          else { const I = await indice(h, env), N = await numero(h, env, I[0].n);
            /* la invitación es la última entrega, con la cabecera elegida y un pie para quien todavía no está suscripto */
            const m = mailSemanal(N, await graficos(N.n), AVISO_COMPARTIDO); m.texto = m.texto.replace(/\n\nDarte de baja.*$/s, '');
            await encolar(env, lista.map((para) => ({ para, asunto: m.asunto, html: m.html, texto: m.texto, tipo: 'confirmacion', ref: 'invitacion' })));
            try { await drenar(env, Math.min(lista.length, 10)); } catch {}
            msj = ok(`Invitación en la cola para ${lista.length} ${lista.length === 1 ? 'persona' : 'personas'}.`); }
        } else if (['esp-vista', 'esp-prueba', 'esp-enviar'].includes(acc)) {
          borrador = especial(f);
          if (!borrador.asunto || !borrador.titulo) msj = error('Faltan el asunto o el título.');
          else {
            const m = mailEspecial(borrador);
            if (acc === 'esp-vista') vista = m.html.replace(/\{\{BAJA\}\}/g, '#');
            else if (acc === 'esp-prueba') { const para = String(f.get('para') || 'tadeobessega@gmail.com').trim().toLowerCase(), L = await enlaces(env, para); await enviarYa(env, { para, asunto: '[Prueba] ' + m.asunto, html: completar(m.html, L), texto: completar(m.texto, L) }, 'newsletter'); msj = ok(`Prueba enviada a ${para}.`); }
            else if (f.get('confirmo') !== 'si') msj = error('Marcá la casilla para confirmar el envío a todos.');
            else { const clave = `especial|${Date.now()}`; const n = await encolarNewsletter(env, m, clave); await env.DB.prepare('INSERT INTO news_envios (clave, creado, destinatarios, detalle) VALUES (?, ?, ?, ?)').bind(clave, Date.now(), n, borrador.asunto).run(); msj = ok(`El especial quedó en la cola para ${n} suscriptores.`); borrador = {}; }
          }
        }
      } catch (err) { msj = error(err.message); }
    }
    const { results: S } = await env.DB.prepare('SELECT * FROM news_suscriptores ORDER BY creado DESC LIMIT 1000').all();
    const { results: E } = await env.DB.prepare('SELECT * FROM news_envios ORDER BY creado DESC LIMIT 15').all();
    const cnt = (est) => S.filter((x) => x.estado === est).length;
    const cupo = await hayCupo(env, 'newsletter');
    const fecha = (ms) => ms ? new Date(ms - 3 * 3600e3).toISOString().slice(0, 10) : '';
    const v = (k) => esc(borrador[k] || '');
    let ENT = []; try { ENT = (await indice(h, env)).slice(0, 6); } catch {}
    const EN = Object.fromEntries(E.map((x) => [x.clave, x]));
    const cuerpo = `<h1>Suscriptores del resumen</h1>
    <p class="bajada">Una sola suscripción: el resumen semanal (cada entrega sale cuando la autorizás) y los envíos especiales que se arman acá. La gente se suscribe al entrar a la página del resumen con su mail y su nombre.</p>${msj}
    <section><h2>Resumen</h2><div class="tabla"><table><tr><th>Suscriptos</th><th>De baja</th><th>Cupo de hoy</th></tr>
      <tr><td class="num">${cnt('activo')}</td><td class="num">${cnt('baja')}</td><td class="num">${Math.max(0, cupo)}</td></tr></table></div>
      <p class="texto" style="margin-top:12px">El newsletter sale desde el Gmail del CEER (unos 95 mails por día). Con más suscriptores que cupo, el resto sale al día siguiente; para ampliar, sumá otra cuenta de Gmail con uso "newsletter" en <a href="/mailing">Mails</a>.</p></section>
    <section><h2>Entregas del resumen semanal</h2>
      <p class="texto">Ninguna entrega sale sola: cuando la acción publica una nueva te llega un aviso, la revisás acá (PDF, página y mail) y la autorizás.</p>
      ${ENT.map((x) => { const st = EN[`semanal|${x.n}`]; const enviada = st && st.estado === 'enviado';
        return `<div class="caja" style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:baseline"><b class="mono">#${x.n} del ${dmc(x.desde)} al ${dmc(x.hasta)}</b><span class="ayuda">${enviada ? `Enviada a ${st.destinatarios} (${esc(st.detalle || '')}), ${fecha(st.creado)}` : st ? 'Por autorizar' : 'Sin enviar'}</span></div>
        <p class="texto" style="margin:10px 0"><a href="${RESUMEN}numeros/${x.n}.pdf" target="_blank" rel="noopener">PDF</a> · <a href="${RESUMEN}#${x.n}" target="_blank" rel="noopener">Página</a></p>
        <div class="acciones" style="justify-content:flex-start;flex-wrap:wrap;gap:8px">
          <form method="post" action="/suscriptores"><input type="hidden" name="accion" value="vista-semanal"><input type="hidden" name="n" value="${x.n}"><button class="boton chico gris" type="submit">Ver el mail</button></form>
          <form method="post" action="/suscriptores"><input type="hidden" name="accion" value="prueba"><input type="hidden" name="n" value="${x.n}"><button class="boton chico gris" type="submit">Enviarme una prueba</button></form>
          ${enviada ? '' : `<form method="post" action="/suscriptores" style="display:flex;gap:8px;align-items:center"><input type="hidden" name="accion" value="autorizar"><input type="hidden" name="n" value="${x.n}"><label class="ayuda" style="display:flex;gap:6px;align-items:center"><input type="checkbox" name="confirmo" value="si"> confirmo</label><button class="boton chico" type="submit">Autorizar y enviar a ${cnt('activo')}</button></form>`}
        </div>${vistaN === x.n ? `<iframe title="Mail de la entrega" style="width:100%;height:1100px;border:1px solid var(--n200);margin-top:14px;background:#fff" srcdoc="${esc(vista)}"></iframe>` : ''}</div>`; }).join('') || '<p class="texto">Todavía no hay entregas.</p>'}
    </section>
    <section><h2>Invitar</h2><div class="caja"><form method="post" action="/suscriptores" class="form"><input type="hidden" name="accion" value="invitar">
      <label>Mails <span class="ayuda">(uno por línea o separados por comas: les llega la última entrega, con un pie que los invita a entrar a la página, donde se suscriben)</span><textarea name="mails" rows="4"></textarea></label>
      <div class="botones"><button class="boton" type="submit">Mandar invitaciones</button></div></form></div></section>
    <section><h2>Envío especial</h2><div class="caja"><form method="post" action="/suscriptores" class="form">
      <label>Asunto<input name="asunto" value="${v('asunto')}" required></label>
      <label>Volanta <span class="ayuda">(opcional: fuente, fecha o tipo de envío)</span><input name="volanta" value="${v('volanta')}"></label>
      <label>Título<input name="titulo" value="${v('titulo')}" required></label>
      <label>Bajada <span class="ayuda">(opcional)</span><input name="bajada" value="${v('bajada')}"></label>
      <label>Texto <span class="ayuda">(párrafos separados por una línea en blanco)</span><textarea name="texto" rows="8">${v('texto')}</textarea></label>
      <label>Imagen <span class="ayuda">(opcional: dirección https de un PNG, por ejemplo un gráfico)</span><input name="imagen" value="${v('imagen')}"></label>
      <div class="fila"><label>Texto del botón<input name="boton" value="${v('boton')}" placeholder="Leer el informe"></label><label>Enlace del botón<input name="enlace" value="${v('enlace')}" placeholder="https://"></label></div>
      <label>Prueba a<input name="para" type="email" value="tadeobessega@gmail.com"></label>
      <label class="check"><input type="checkbox" name="confirmo" value="si"> Confirmo el envío a todos los suscriptores activos</label>
      <div class="botones"><button class="boton gris" type="submit" name="accion" value="esp-vista">Vista previa</button><button class="boton gris" type="submit" name="accion" value="esp-prueba">Enviar prueba</button><button class="boton" type="submit" name="accion" value="esp-enviar">Enviar a todos</button></div></form>
      ${vista && !vistaN ? `<iframe title="Vista previa" style="width:100%;height:900px;border:1px solid var(--n200);margin-top:16px;background:#fff" srcdoc="${esc(vista)}"></iframe>` : ''}</div></section>
    <section><h2>Envíos</h2><div class="tabla"><table><tr><th>Envío</th><th>Fecha</th><th class="num">Destinatarios</th></tr>
      ${E.map((x) => `<tr><td>${esc(x.clave.split('|').slice(0, 2).join(' '))}${x.detalle ? ` <span class="ayuda">${esc(x.detalle)}</span>` : ''}</td><td class="mono">${fecha(x.creado)}</td><td class="num">${x.destinatarios}</td></tr>`).join('') || '<tr><td colspan="3">Todavía no salió ninguno.</td></tr>'}</table></div></section>
    <section><h2>Lista</h2><div class="tabla"><table><tr><th>Mail</th><th>Nombre</th><th>Estado</th><th>Alta</th><th></th></tr>
      ${S.map((x) => `<tr${x.estado === 'activo' ? '' : ' class="inactiva"'}><td class="mono">${esc(x.email)}</td><td>${esc(x.nombre)}</td><td>${esc({ activo: 'Suscripto', pendiente: 'Suscripto', baja: 'De baja' }[x.estado])}</td><td class="mono">${fecha(x.confirmado || x.creado)}</td>
        <td><form method="post" action="/suscriptores"><input type="hidden" name="accion" value="quitar"><input type="hidden" name="email" value="${esc(x.email)}"><button class="link" type="submit">Borrar</button></form></td></tr>`).join('') || '<tr><td colspan="5">Todavía no hay suscriptores.</td></tr>'}</table></div></section>`;
    return pagina({ titulo: 'Suscriptores', u, activa: '/mailing', cuerpo });
  }

  /* aviso en el inicio del panel (solo administradores): entregas por autorizar */
  async function bloqueEntregas(env, u) {
    if (!u || u.rol !== 'admin') return '';
    await tablasNews(env);
    const { results } = await env.DB.prepare("SELECT clave, detalle FROM news_envios WHERE estado = 'por autorizar' ORDER BY creado DESC").all();
    if (!results.length) return '';
    return `<section><h2>Resumen semanal por autorizar</h2><div class="caja">${results.map((x) => `<p class="texto">Entrega #${esc(x.clave.split('|')[1])} (${esc(x.detalle || '')}) lista para revisar.</p>`).join('')}<a class="boton" href="/suscriptores">Revisar y autorizar</a></div></section>`;
  }
  rutasNewsletter.bloqueEntregas = bloqueEntregas;
  return { '/newsletter/entrar': entrar, '/newsletter/alta': alta, '/newsletter/salir': salir, '/newsletter/confirmar': confirmar, '/newsletter/baja': baja, '/newsletter/preferencias': preferencias, '/suscriptores': suscriptores };
}
