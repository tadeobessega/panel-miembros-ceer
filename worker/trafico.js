/* Estadísticas de tráfico de las páginas del CEER (las que están en el panel).
   Cloudflare cuenta pedidos por Worker, pero no visitas por página ni de dónde llegan, y no se ve desde el panel. Así que
   cada página carga /v.js del panel (un script chico, sin cookies) que avisa cada vista a /v. Se guarda agregado por día:
     trafico          vistas por sitio y página
     trafico_vis      un resumen irreversible por visitante, día y sitio (para contar visitantes únicos; se borra a los 40 días)
     trafico_origen   de dónde llegan (dominio del referer) por sitio
     trafico_pais     país (lo informa Cloudflare) por sitio
   No se guardan IP, cookies ni nada que identifique a una persona. Se ve en /trafico (solo administradores). */
import { ahoraBA, isoD } from './correo.js';

let listas = false;
async function tablas(env) {
  if (listas) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS trafico (dia TEXT NOT NULL, sitio TEXT NOT NULL, ruta TEXT NOT NULL, vistas INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (dia, sitio, ruta))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS trafico_vis (dia TEXT NOT NULL, sitio TEXT NOT NULL, h TEXT NOT NULL, PRIMARY KEY (dia, sitio, h))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS trafico_origen (dia TEXT NOT NULL, sitio TEXT NOT NULL, origen TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (dia, sitio, origen))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS trafico_pais (dia TEXT NOT NULL, sitio TEXT NOT NULL, pais TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (dia, sitio, pais))')
  ]);
  /* pasa lo contado en direcciones anteriores a la vigente (una sola vez: después no queda nada que pasar) */
  const viejas = Object.keys(ANTERIORES).map((x) => `'${x}'`).join(','), nueva = "'estudiosrenovacion.com.ar'";
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO trafico (dia, sitio, ruta, vistas) SELECT dia, ${nueva}, ruta, SUM(vistas) FROM trafico WHERE sitio IN (${viejas}) GROUP BY dia, ruta ON CONFLICT(dia, sitio, ruta) DO UPDATE SET vistas = vistas + excluded.vistas`),
    env.DB.prepare(`INSERT OR IGNORE INTO trafico_vis (dia, sitio, h) SELECT dia, ${nueva}, h FROM trafico_vis WHERE sitio IN (${viejas})`),
    env.DB.prepare(`INSERT INTO trafico_origen (dia, sitio, origen, n) SELECT dia, ${nueva}, origen, SUM(n) FROM trafico_origen WHERE sitio IN (${viejas}) GROUP BY dia, origen ON CONFLICT(dia, sitio, origen) DO UPDATE SET n = n + excluded.n`),
    env.DB.prepare(`INSERT INTO trafico_pais (dia, sitio, pais, n) SELECT dia, ${nueva}, pais, SUM(n) FROM trafico_pais WHERE sitio IN (${viejas}) GROUP BY dia, pais ON CONFLICT(dia, sitio, pais) DO UPDATE SET n = n + excluded.n`),
    /* las tarjetas de accesos que apuntaban a la dirección anterior del sitio */
    env.DB.prepare("UPDATE accesos SET url = replace(url, '//estudiosrenovacion.tadeobessega.workers.dev', '//estudiosrenovacion.com.ar') WHERE url LIKE '%//estudiosrenovacion.tadeobessega.workers.dev%'"),
    ...['trafico', 'trafico_vis', 'trafico_origen', 'trafico_pais'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE sitio IN (${viejas})`))
  ]);
  listas = true;
}

/* nombre legible de cada sitio (por dominio) */
export const SITIOS = {
  'panel-miembros-ceer.tadeobessega.workers.dev': 'Panel de miembros',
  'resumen-ceer.tadeobessega.workers.dev': 'Resumen semanal',
  'publicaciones-ceer.tadeobessega.workers.dev': 'Bot de publicaciones',
  'estudiosrenovacion.com.ar': 'Sitio de Estudios Renovación',
  'ipceer.tadeobessega.workers.dev': 'IPCEER',
  'nowcast-salarios-ceer.bcceer.workers.dev': 'ISCEER',
  'ceer-presupuesto-caba.tadeobessega.workers.dev': 'Presupuesto CABA 2027',
  'portadas-reels.tadeobessega.workers.dev': 'Generador de portadas'
};
/* direcciones anteriores del mismo sitio: sus vistas se suman a la vigente */
const ANTERIORES = { 'estudiosrenovacion.tadeobessega.workers.dev': 'estudiosrenovacion.com.ar', 'estudiosrenovacion.com': 'estudiosrenovacion.com.ar', 'www.estudiosrenovacion.com': 'estudiosrenovacion.com.ar', 'www.estudiosrenovacion.com.ar': 'estudiosrenovacion.com.ar' };
const permitido = (h) => !!SITIOS[h] || /\.(tadeobessega|bcceer)\.workers\.dev$/.test(h);

/* script que cargan las páginas */
const SCRIPT = `(function(){try{var u='https://panel-miembros-ceer.tadeobessega.workers.dev/v',e=function(){var d={s:location.hostname,p:location.pathname+(location.hash&&location.hash.length<40?location.hash:''),r:document.referrer||''};var b=JSON.stringify(d);if(navigator.sendBeacon){navigator.sendBeacon(u,new Blob([b],{type:'text/plain'}))}else{fetch(u,{method:'POST',body:b,keepalive:true,mode:'no-cors'})}};e();var ult=location.hash;addEventListener('hashchange',function(){if(location.hash!==ult){ult=location.hash;e()}})}catch(x){}})();`;

export async function scriptTrafico() {
  return new Response(SCRIPT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*' } });
}

/* registro de una vista */
export async function registrarVista(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 204 });
  try {
    const d = JSON.parse(await request.text());
    const host = String(d.s || '').toLowerCase().slice(0, 100), sitio = ANTERIORES[host] || host;
    if (!permitido(sitio)) return new Response(null, { status: 204 });
    const ua = request.headers.get('user-agent') || '';
    if (/bot|crawl|spider|preview|monitor|curl|python|headless/i.test(ua)) return new Response(null, { status: 204 });
    const ruta = String(d.p || '/').replace(/[?].*$/, '').slice(0, 120) || '/';
    let origen = '(directo)';
    try { if (d.r) { const h = new URL(String(d.r)).hostname.replace(/^www\./, ''); origen = (ANTERIORES[h] || h) === sitio ? '(interno)' : h.slice(0, 80); } } catch {}
    const pais = (request.cf && request.cf.country) || request.headers.get('cf-ipcountry') || '??';
    const dia = isoD(ahoraBA());
    const ip = request.headers.get('cf-connecting-ip') || '';
    const hh = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${dia}|${sitio}|${ip}|${ua}|${env.TRAFICO_SAL || 'ceer'}`));
    const h = [...new Uint8Array(hh)].slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
    await tablas(env);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO trafico (dia, sitio, ruta, vistas) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, ruta) DO UPDATE SET vistas = vistas + 1').bind(dia, sitio, ruta),
      env.DB.prepare('INSERT OR IGNORE INTO trafico_vis (dia, sitio, h) VALUES (?, ?, ?)').bind(dia, sitio, h),
      env.DB.prepare('INSERT INTO trafico_origen (dia, sitio, origen, n) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, origen) DO UPDATE SET n = n + 1').bind(dia, sitio, origen),
      env.DB.prepare('INSERT INTO trafico_pais (dia, sitio, pais, n) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, pais) DO UPDATE SET n = n + 1').bind(dia, sitio, pais)
    ]);
    if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM trafico_vis WHERE dia < ?').bind(isoD(new Date(Date.now() - 40 * 864e5))).run();
  } catch (e) { /* una vista que no se pudo contar no rompe nada */ }
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
}

/* página del panel: /trafico (solo administradores) */
export function rutasTrafico(h) {
  const { exigir, pagina, esc } = h;
  async function trafico(request, env, url) {
    const { u, respuesta } = await exigir(request, env, { admin: true });
    if (respuesta) return respuesta;
    await tablas(env);
    const dias = [7, 30, 90].includes(+url.searchParams.get('dias')) ? +url.searchParams.get('dias') : 30;
    const sel = url.searchParams.get('sitio') || '';
    const hoy = isoD(ahoraBA()), desde = isoD(new Date(Date.parse(hoy) - (dias - 1) * 864e5));
    const nombre = (s) => SITIOS[s] || s;
    const { results: porSitio } = await env.DB.prepare('SELECT sitio, SUM(vistas) AS v FROM trafico WHERE dia >= ? GROUP BY sitio ORDER BY v DESC').bind(desde).all();
    const { results: visSitio } = await env.DB.prepare('SELECT sitio, COUNT(*) AS n FROM trafico_vis WHERE dia >= ? GROUP BY sitio').bind(desde).all();
    const vis = Object.fromEntries(visSitio.map((x) => [x.sitio, x.n]));
    const filtro = sel ? ' AND sitio = ?' : '', args = sel ? [desde, sel] : [desde];
    const { results: porDia } = await env.DB.prepare(`SELECT dia, SUM(vistas) AS v FROM trafico WHERE dia >= ?${filtro} GROUP BY dia ORDER BY dia`).bind(...args).all();
    const { results: visDia } = await env.DB.prepare(`SELECT dia, COUNT(*) AS n FROM trafico_vis WHERE dia >= ?${filtro} GROUP BY dia`).bind(...args).all();
    const { results: rutas } = await env.DB.prepare(`SELECT sitio, ruta, SUM(vistas) AS v FROM trafico WHERE dia >= ?${filtro} GROUP BY sitio, ruta ORDER BY v DESC LIMIT 25`).bind(...args).all();
    const { results: origenes } = await env.DB.prepare(`SELECT origen, SUM(n) AS n FROM trafico_origen WHERE dia >= ?${filtro} AND origen != '(interno)' GROUP BY origen ORDER BY n DESC LIMIT 15`).bind(...args).all();
    const { results: paises } = await env.DB.prepare(`SELECT pais, SUM(n) AS n FROM trafico_pais WHERE dia >= ?${filtro} GROUP BY pais ORDER BY n DESC LIMIT 10`).bind(...args).all();
    /* serie diaria completa (los días sin vistas en cero) */
    const vd = Object.fromEntries(porDia.map((x) => [x.dia, x.v])), ud = Object.fromEntries(visDia.map((x) => [x.dia, x.n]));
    const serie = []; for (let i = 0; i < dias; i++) { const d = isoD(new Date(Date.parse(desde) + i * 864e5)); serie.push({ d, v: vd[d] || 0, u: ud[d] || 0 }); }
    const max = Math.max(1, ...serie.map((x) => x.v));
    const totV = serie.reduce((a, x) => a + x.v, 0), totU = sel ? (vis[sel] || 0) : Object.values(vis).reduce((a, b) => a + b, 0);
    const n = (x) => new Intl.NumberFormat('es-AR').format(x || 0);
    const W = 720, H = 160, bw = W / dias;
    const barras = `<svg viewBox="0 0 ${W} ${H + 22}" style="width:100%;height:auto;display:block" role="img" aria-label="Vistas por día">
      <line x1="0" y1="${H}" x2="${W}" y2="${H}" stroke="#dfe1e5"/>
      ${serie.map((x, i) => `<rect x="${(i * bw + bw * .15).toFixed(1)}" y="${(H - x.v / max * (H - 8)).toFixed(1)}" width="${(bw * .7).toFixed(1)}" height="${(x.v / max * (H - 8)).toFixed(1)}" fill="${i === dias - 1 ? '#d6810c' : '#2840a5'}"><title>${x.d}: ${x.v} vistas, ${x.u} visitantes</title></rect>`).join('')}
      <text x="0" y="${H + 16}" font-size="11" font-family="Cascadia Code,monospace" fill="#5d6069">${serie[0].d.slice(8)}/${serie[0].d.slice(5, 7)}</text>
      <text x="${W}" y="${H + 16}" font-size="11" font-family="Cascadia Code,monospace" fill="#5d6069" text-anchor="end">${serie[dias - 1].d.slice(8)}/${serie[dias - 1].d.slice(5, 7)}</text></svg>`;
    const link = (p) => { const q = new URLSearchParams({ dias, sitio: sel, ...p }); if (!q.get('sitio')) q.delete('sitio'); return '/trafico?' + q; };
    const cuerpo = `<h1>Tráfico</h1>
    <p class="bajada">Vistas y visitantes de las páginas del CEER que cargan el contador del panel. Sin cookies ni datos personales: los visitantes se cuentan por día (una persona que vuelve otro día cuenta otra vez).</p>
    <p class="texto">${[7, 30, 90].map((d) => d === dias ? `<b>${d} días</b>` : `<a href="${link({ dias: d })}">${d} días</a>`).join(' · ')}${sel ? ` · <a href="/trafico?dias=${dias}">todas las páginas</a>` : ''}</p>
    <section><h2>${sel ? esc(nombre(sel)) : 'Todas las páginas'}</h2>
      <div class="tabla"><table><tr><th>Vistas</th><th>Visitantes por día, sumados</th><th>Hoy</th></tr><tr><td class="num">${n(totV)}</td><td class="num">${n(totU)}</td><td class="num">${n(serie[dias - 1].v)} vistas, ${n(serie[dias - 1].u)} visitantes</td></tr></table></div>
      <div class="caja" style="margin-top:16px">${barras}</div></section>
    ${sel ? '' : `<section><h2>Por sitio</h2><div class="tabla"><table><tr><th>Sitio</th><th class="num">Vistas</th><th class="num">Visitantes</th></tr>
      ${porSitio.map((x) => `<tr><td><a href="${link({ sitio: x.sitio })}">${esc(nombre(x.sitio))}</a> <span class="ayuda">${esc(x.sitio)}</span></td><td class="num">${n(x.v)}</td><td class="num">${n(vis[x.sitio])}</td></tr>`).join('') || '<tr><td colspan="3">Todavía no hay visitas registradas.</td></tr>'}</table></div></section>`}
    <section><h2>Páginas más vistas</h2><div class="tabla"><table><tr><th>Página</th><th class="num">Vistas</th></tr>
      ${rutas.map((x) => `<tr><td>${sel ? '' : `<span class="ayuda">${esc(nombre(x.sitio))}</span> `}<span class="mono">${esc(x.ruta)}</span></td><td class="num">${n(x.v)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section>
    <div class="cols" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px">
    <section><h2>De dónde llegan</h2><div class="tabla"><table><tr><th>Origen</th><th class="num">Vistas</th></tr>
      ${origenes.map((x) => `<tr><td>${esc(x.origen)}</td><td class="num">${n(x.n)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section>
    <section><h2>Países</h2><div class="tabla"><table><tr><th>País</th><th class="num">Vistas</th></tr>
      ${paises.map((x) => `<tr><td>${esc(x.pais)}</td><td class="num">${n(x.n)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section></div>`;
    return pagina({ titulo: 'Tráfico', u, activa: '/trafico', cuerpo });
  }
  return { '/trafico': trafico };
}
