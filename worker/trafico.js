/* Estadísticas de tráfico de las páginas del CEER (las que están en el panel).
   Cloudflare cuenta pedidos por Worker, pero no visitas por página ni de dónde llegan, y no se ve desde el panel. Así que
   cada página carga /v.js del panel (un script chico, sin cookies) que avisa cada vista a /v. Se guarda agregado por día:
     trafico          vistas por sitio y página
     trafico_vis      un resumen irreversible por visitante, día y sitio (para contar visitantes únicos; se borra a los 40 días)
     trafico_origen   de dónde llegan (dominio del referer) por sitio
     trafico_pais     país (lo informa Cloudflare) por sitio
   Cada informe tiene su propia página en el sitio (/pages/informe?id=...): además de contar para el sitio, sus vistas se
   guardan aparte con sitio = 'informe:<id>', para poder elegirlos en /trafico. Los títulos se leen de la API pública del sitio.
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
const SITIO = 'estudiosrenovacion.com.ar', RE_INFORME = /^\/pages\/informe(?:\.html)?\?id=([\w-]{8,60})/;
const permitido = (h) => !!SITIOS[h] || /\.(tadeobessega|bcceer)\.workers\.dev$/.test(h);

/* script que cargan las páginas */
const SCRIPT = `(function(){try{var u='https://panel-miembros-ceer.tadeobessega.workers.dev/v',e=function(){var d={s:location.hostname,p:location.pathname+(/\\/informe(\\.html)?$/.test(location.pathname)&&/[?&]id=([\\w-]+)/.test(location.search)?'?id='+RegExp.$1:'')+(location.hash&&location.hash.length<40?location.hash:''),r:document.referrer||''};var b=JSON.stringify(d);if(navigator.sendBeacon){navigator.sendBeacon(u,new Blob([b],{type:'text/plain'}))}else{fetch(u,{method:'POST',body:b,keepalive:true,mode:'no-cors'})}};e();var ult=location.hash;addEventListener('hashchange',function(){if(location.hash!==ult){ult=location.hash;e()}})}catch(x){}})();`;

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
    const inf = sitio === SITIO ? (RE_INFORME.exec(String(d.p || '')) || [])[1] : null;
    const ruta = inf ? `/pages/informe?id=${inf}` : String(d.p || '/').replace(/[?].*$/, '').slice(0, 120) || '/';
    let origen = '(directo)';
    try { if (d.r) { const h = new URL(String(d.r)).hostname.replace(/^www\./, ''); origen = (ANTERIORES[h] || h) === sitio ? '(interno)' : h.slice(0, 80); } } catch {}
    const pais = (request.cf && request.cf.country) || request.headers.get('cf-ipcountry') || '??';
    const dia = isoD(ahoraBA());
    const ip = request.headers.get('cf-connecting-ip') || '';
    const huella = async (x) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${dia}|${x}|${ip}|${ua}|${env.TRAFICO_SAL || 'ceer'}`)))].slice(0, 8).map((y) => y.toString(16).padStart(2, '0')).join('');
    await tablas(env);
    const lote = [];
    for (const x of inf ? [sitio, 'informe:' + inf] : [sitio]) lote.push(
      env.DB.prepare('INSERT INTO trafico (dia, sitio, ruta, vistas) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, ruta) DO UPDATE SET vistas = vistas + 1').bind(dia, x, ruta),
      env.DB.prepare('INSERT OR IGNORE INTO trafico_vis (dia, sitio, h) VALUES (?, ?, ?)').bind(dia, x, await huella(x)),
      env.DB.prepare('INSERT INTO trafico_origen (dia, sitio, origen, n) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, origen) DO UPDATE SET n = n + 1').bind(dia, x, origen),
      env.DB.prepare('INSERT INTO trafico_pais (dia, sitio, pais, n) VALUES (?, ?, ?, 1) ON CONFLICT(dia, sitio, pais) DO UPDATE SET n = n + 1').bind(dia, x, pais)
    );
    await env.DB.batch(lote);
    if (Math.random() < 0.01) await env.DB.prepare('DELETE FROM trafico_vis WHERE dia < ?').bind(isoD(new Date(Date.now() - 40 * 864e5))).run();
  } catch (e) { /* una vista que no se pudo contar no rompe nada */ }
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
}

/* informes publicados en el sitio: { 'informe:<id>': { titulo, centro } }, del más nuevo al más viejo */
async function informes() {
  try {
    const x = await fetch(`https://${SITIO}/api?action=getReports`, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; PanelCEER/1.0)', accept: 'application/json' }, signal: AbortSignal.timeout(5000), cf: { cacheTtl: 600, cacheEverything: true } });
    return Object.fromEntries(((await x.json()).reports || []).map((i) => ['informe:' + i.id, { titulo: i.titulo, centro: i.centro }]));
  } catch { return {}; }
}
/* eje vertical desde cero con pasos redondos y cinco etiquetas como máximo */
export function escala(max) {
  const m = Math.max(4, max), base = 10 ** Math.floor(Math.log10(m / 4));
  const paso = [1, 2, 2.5, 5, 10].map((k) => k * base).find((k) => k >= 1 && Number.isInteger(k) && k * 4 >= m);
  return Array.from({ length: Math.ceil(m / paso) + 1 }, (_, i) => i * paso);
}
const ESTILO = `<style>
.tf-filtro{border:0;margin:0 0 30px;padding:0}.tf-barra{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;margin:0 0 14px}
.tf-tipo{display:inline-flex;border:1px solid #2840a5}.tf-tipo a{padding:6px 14px;text-decoration:none;color:#2840a5;font-weight:600;font-size:14px}.tf-tipo a.on{background:#2840a5;color:#fff}
.tf-op{display:flex;flex-wrap:wrap;gap:8px}.tf-op label{display:inline-flex;align-items:center;gap:8px;margin:0;padding:7px 12px;border:1px solid #dfe1e5;background:#fff;font-size:14px;font-weight:400;color:#171821;cursor:pointer}
.tf-op label:hover,.tf-op label:has(:checked){border-color:#2840a5}.tf-op label:has(:checked){font-weight:600}.tf-op input{width:auto;margin:0;accent-color:#2840a5;flex-shrink:0}.tf-op small{color:#5d6069;font-weight:400}
.tf-op.lista{flex-direction:column;flex-wrap:nowrap;gap:0;max-height:300px;overflow:auto;background:#fff;border:1px solid #dfe1e5}.tf-op.lista label{border:0;border-bottom:1px solid #dfe1e5;flex-shrink:0}.tf-op.lista small{margin-left:auto;white-space:nowrap}
.tf-g{position:relative;height:260px;margin:26px 0 26px 44px}.tf-g .ej{position:absolute;left:0;right:0;border-top:1px solid #eceef1}.tf-g .ej.cero{border-color:#b9bdc6}.tf-g .ej span{position:absolute;right:100%;margin-right:8px;transform:translateY(-50%);font:12px "Cascadia Code",monospace;color:#5d6069}
.tf-g .tit{position:absolute;left:-44px;top:-34px;font-size:12px;color:#5d6069}.tf-g .bs{position:absolute;inset:0;display:flex}.tf-g .b{flex:1;display:flex;align-items:flex-end;justify-content:center;outline:0}.tf-g .b i{display:block;width:70%;background:#2840a5}.tf-g .b.hoy i{background:#d6810c}.tf-g .b:hover,.tf-g .b:focus-visible{background:rgba(40,64,165,.08)}
.tf-g .x{position:absolute;top:100%;margin-top:7px;font:12px "Cascadia Code",monospace;color:#5d6069}
.tf-tip{position:absolute;z-index:2;pointer-events:none;background:#171821;color:#fff;padding:7px 11px;font-size:13px;line-height:1.4;white-space:nowrap;transform:translate(-50%,-100%)}.tf-tip b{display:block;font-size:15px}.tf-tip[hidden]{display:none}
.tf-carga{opacity:.55}
</style>`;
/* el número al pasar el cursor (o tocar, o llegar con el teclado) y el filtro sin recargar la página entera */
const JS_TRAFICO = `<script>(function(){
var q=function(s){return document.querySelector(s)};
function tip(b){var t=q('.tf-tip');if(!t)return;if(!b){t.hidden=true;return}var g=q('.tf-g'),v=+b.dataset.v;t.innerHTML='<b>'+b.dataset.vt+(v===1?' vista':' vistas')+'</b>'+b.dataset.f+' · '+b.dataset.ut+(b.dataset.ut==='1'?' visitante':' visitantes');t.hidden=false;
var w=t.offsetWidth/2,x=b.offsetLeft+b.offsetWidth/2,i=b.firstElementChild;t.style.left=Math.max(w-44,Math.min(g.clientWidth-w,x))+'px';t.style.top=Math.max(t.offsetHeight-26,g.clientHeight-i.offsetHeight-8)+'px'}
document.addEventListener('pointerover',function(e){tip(e.target.closest&&e.target.closest('.tf-g .b'))});
document.addEventListener('focusin',function(e){tip(e.target.closest('.tf-g .b'))});
var turno=0;
function ir(u,guardar){var n=++turno,l=q('.tf-op'),y=l?l.scrollTop:0,c=q('main');c.classList.add('tf-carga');
fetch(u,{credentials:'same-origin'}).then(function(r){if(!r.ok||r.redirected)throw 0;return r.text()}).then(function(h){if(n!==turno)return;var a=document.activeElement,id=a&&a.name==='sitio'?a.value:null;c.innerHTML=new DOMParser().parseFromString(h,'text/html').querySelector('main').innerHTML;c.classList.remove('tf-carga');if(guardar)history.pushState(null,'',u);l=q('.tf-op');if(l)l.scrollTop=y;if(id)[].forEach.call(document.querySelectorAll('.tf-op input'),function(x){if(x.value===id)x.focus({preventScroll:true})})}).catch(function(){location.href=u})}
document.addEventListener('change',function(e){var f=e.target.closest('.tf-filtro');if(f)ir('/trafico?'+new URLSearchParams(new FormData(f)),true)});
addEventListener('popstate',function(){ir(location.href,false)});
})()</script>`;

/* página del panel: /trafico (solo administradores) */
export function rutasTrafico(h) {
  const { exigir, pagina, esc } = h;
  async function trafico(request, env, url) {
    const { u, respuesta } = await exigir(request, env, { admin: true });
    if (respuesta) return respuesta;
    await tablas(env);
    const dias = [7, 30, 90].includes(+url.searchParams.get('dias')) ? +url.searchParams.get('dias') : 30;
    const esInf = url.searchParams.get('tipo') === 'informes';
    const sel = [...new Set(url.searchParams.getAll('sitio'))].filter((x) => x && x.startsWith('informe:') === esInf).slice(0, 80);
    const hoy = isoD(ahoraBA()), desde = isoD(new Date(Date.parse(hoy) - (dias - 1) * 864e5));
    const INF = esInf ? await informes() : {};
    const nombre = (s) => (s.startsWith('informe:') ? (INF[s] ? INF[s].titulo : 'Informe ' + s.slice(8)) : SITIOS[s] || s);
    const clase = ` AND sitio ${esInf ? '' : 'NOT '}LIKE 'informe:%'`;
    const { results: porSitio } = await env.DB.prepare(`SELECT sitio, SUM(vistas) AS v FROM trafico WHERE dia >= ?${clase} GROUP BY sitio ORDER BY v DESC`).bind(desde).all();
    const { results: visSitio } = await env.DB.prepare(`SELECT sitio, COUNT(*) AS n FROM trafico_vis WHERE dia >= ?${clase} GROUP BY sitio`).bind(desde).all();
    const vis = Object.fromEntries(visSitio.map((x) => [x.sitio, x.n])), vst = Object.fromEntries(porSitio.map((x) => [x.sitio, x.v]));
    /* opciones del filtro: lo que tuvo vistas, de más a menos, y después lo que no tuvo */
    const opciones = [...new Set([...porSitio.map((x) => x.sitio), ...Object.keys(esInf ? INF : SITIOS), ...sel])];
    const filtro = sel.length ? ` AND sitio IN (${sel.map(() => '?').join(',')})` : clase, args = [desde, ...sel];
    const { results: porDia } = await env.DB.prepare(`SELECT dia, SUM(vistas) AS v FROM trafico WHERE dia >= ?${filtro} GROUP BY dia ORDER BY dia`).bind(...args).all();
    const { results: visDia } = await env.DB.prepare(`SELECT dia, COUNT(*) AS n FROM trafico_vis WHERE dia >= ?${filtro} GROUP BY dia`).bind(...args).all();
    const { results: rutas } = await env.DB.prepare(`SELECT sitio, ruta, SUM(vistas) AS v FROM trafico WHERE dia >= ?${filtro} GROUP BY sitio, ruta ORDER BY v DESC LIMIT 25`).bind(...args).all();
    const { results: origenes } = await env.DB.prepare(`SELECT origen, SUM(n) AS n FROM trafico_origen WHERE dia >= ?${filtro} AND origen != '(interno)' GROUP BY origen ORDER BY n DESC LIMIT 15`).bind(...args).all();
    const { results: paises } = await env.DB.prepare(`SELECT pais, SUM(n) AS n FROM trafico_pais WHERE dia >= ?${filtro} GROUP BY pais ORDER BY n DESC LIMIT 10`).bind(...args).all();
    /* serie diaria completa (los días sin vistas en cero) */
    const vd = Object.fromEntries(porDia.map((x) => [x.dia, x.v])), ud = Object.fromEntries(visDia.map((x) => [x.dia, x.n]));
    const serie = []; for (let i = 0; i < dias; i++) { const d = isoD(new Date(Date.parse(desde) + i * 864e5)); serie.push({ d, v: vd[d] || 0, u: ud[d] || 0 }); }
    const eje = escala(Math.max(...serie.map((x) => x.v))), tope = eje[eje.length - 1];
    const totV = serie.reduce((a, x) => a + x.v, 0), totU = (sel.length ? sel : Object.keys(vis)).reduce((a, x) => a + (vis[x] || 0), 0);
    const n = (x) => new Intl.NumberFormat('es-AR').format(x || 0);
    const DIA = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'], dm = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;
    const barras = `<div class="tf-g" role="group" aria-label="Vistas por día"><span class="tit">Vistas por día</span>
      ${eje.map((x) => `<div class="ej${x ? '' : ' cero'}" style="bottom:${x / tope * 100}%"><span>${n(x)}</span></div>`).join('')}
      <div class="bs">${serie.map((x, i) => { const f = `${DIA[new Date(x.d + 'T12:00:00Z').getUTCDay()]} ${dm(x.d)}`; return `<div class="b${i === dias - 1 ? ' hoy' : ''}" tabindex="0" role="img" aria-label="${f}: ${n(x.v)} vistas, ${n(x.u)} visitantes" data-f="${f}" data-v="${x.v}" data-vt="${n(x.v)}" data-ut="${n(x.u)}"><i style="height:${(x.v / tope * 100).toFixed(2)}%"></i></div>`; }).join('')}</div>
      <span class="x" style="left:0">${dm(serie[0].d)}</span><span class="x" style="right:0">${dm(serie[dias - 1].d)}</span><div class="tf-tip" hidden></div></div>`;
    const link = (p = {}) => { const o = { dias, tipo: esInf ? 'informes' : '', sitio: sel, ...p }, q = new URLSearchParams({ dias: o.dias }); if (o.tipo) q.set('tipo', o.tipo); o.sitio.forEach((x) => q.append('sitio', x)); return esc('/trafico?' + q); };
    const cosa = esInf ? 'informe' : 'sitio', enTabla = porSitio.filter((x) => !sel.length || sel.includes(x.sitio));
    const titulo = sel.length === 1 ? nombre(sel[0]) : sel.length ? `${sel.length} ${cosa}s elegidos` : esInf ? 'Todos los informes' : 'Todas las páginas';
    const selector = `<form class="tf-filtro" method="get" action="/trafico"><input type="hidden" name="dias" value="${dias}">${esInf ? '<input type="hidden" name="tipo" value="informes">' : ''}
      <div class="tf-barra"><span class="tf-tipo"><a href="${link({ tipo: '', sitio: [] })}"${esInf ? '' : ' class="on" aria-current="true"'}>Sitios</a><a href="${link({ tipo: 'informes', sitio: [] })}"${esInf ? ' class="on" aria-current="true"' : ''}>Informes</a></span>
        <span>${[7, 30, 90].map((d) => d === dias ? `<b>${d} días</b>` : `<a href="${link({ dias: d })}">${d} días</a>`).join(' · ')}</span>
        ${sel.length ? `<a href="${link({ sitio: [] })}">Ver todos</a>` : `<span class="ayuda">Elegí uno o varios; sin elegir se ven todos.</span>`}</div>
      <div class="tf-op${esInf ? ' lista' : ''}">${opciones.map((x) => `<label><input type="checkbox" name="sitio" value="${esc(x)}"${sel.includes(x) ? ' checked' : ''}><span>${esc(nombre(x))}</span> <small>${INF[x] ? esc(INF[x].centro) + ' · ' : ''}${n(vst[x])}</small></label>`).join('') || '<label>No se pudo leer la lista de informes del sitio.</label>'}</div>
      <noscript><button type="submit">Aplicar</button></noscript></form>`;
    const cuerpo = `${ESTILO}<h1>Tráfico</h1>
    <p class="bajada">Vistas y visitantes de las páginas del CEER que cargan el contador del panel. Sin cookies ni datos personales: los visitantes se cuentan por día (una persona que vuelve otro día cuenta otra vez).</p>
    ${selector}
    <section><h2>${esc(titulo)}</h2>
      <div class="tabla"><table><tr><th>Vistas</th><th>Visitantes por día, sumados</th><th>Hoy</th></tr><tr><td class="num">${n(totV)}</td><td class="num">${n(totU)}</td><td class="num">${n(serie[dias - 1].v)} vistas, ${n(serie[dias - 1].u)} visitantes</td></tr></table></div>
      <div class="caja" style="margin-top:16px">${barras}</div></section>
    ${sel.length === 1 ? '' : `<section><h2>Por ${cosa}</h2><div class="tabla"><table><tr><th>${esInf ? 'Informe' : 'Sitio'}</th><th class="num">Vistas</th><th class="num">Visitantes</th></tr>
      ${enTabla.map((x) => `<tr><td><a href="${link({ sitio: [x.sitio] })}">${esc(nombre(x.sitio))}</a> <span class="ayuda">${esc(esInf ? (INF[x.sitio] || {}).centro || '' : x.sitio)}</span></td><td class="num">${n(x.v)}</td><td class="num">${n(vis[x.sitio])}</td></tr>`).join('') || '<tr><td colspan="3">Todavía no hay visitas registradas.</td></tr>'}</table></div></section>`}
    ${esInf ? '' : `<section><h2>Páginas más vistas</h2><div class="tabla"><table><tr><th>Página</th><th class="num">Vistas</th></tr>
      ${rutas.map((x) => `<tr><td>${sel.length === 1 ? '' : `<span class="ayuda">${esc(nombre(x.sitio))}</span> `}<span class="mono">${esc(x.ruta)}</span></td><td class="num">${n(x.v)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section>`}
    <div class="cols" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px">
    <section><h2>De dónde llegan</h2><div class="tabla"><table><tr><th>Origen</th><th class="num">Vistas</th></tr>
      ${origenes.map((x) => `<tr><td>${esc(x.origen)}</td><td class="num">${n(x.n)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section>
    <section><h2>Países</h2><div class="tabla"><table><tr><th>País</th><th class="num">Vistas</th></tr>
      ${paises.map((x) => `<tr><td>${esc(x.pais)}</td><td class="num">${n(x.n)}</td></tr>`).join('') || '<tr><td colspan="2">Sin datos.</td></tr>'}</table></div></section></div>`;
    /* el script va fuera de lo que se reemplaza al filtrar: innerHTML no lo vuelve a correr */
    return pagina({ titulo: 'Tráfico', u, activa: '/trafico', cuerpo: cuerpo + JS_TRAFICO });
  }
  return { '/trafico': trafico };
}
