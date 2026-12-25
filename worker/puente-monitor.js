/* Puente de datos del INDEC al monitor económico público (estudiosrenovacion, pages/monitor/indec-ceer.json).

   El bot de publicaciones (repo privado publicaciones-ceer) arma con los datos del INDEC series largas y cuadros que el
   monitor no tenía: minería (IPI minero y rubros), utilización de la capacidad instalada, PIB trimestral, turismo
   internacional y dotación del Estado nacional. Una vez por hora el panel copia solo esos datos al repo público del
   sitio: el monitor los lee como un archivo más, sin ningún enlace ni pedido al bot. Las series de los índices propios
   (IPCEER, ISCEER) no se copian.

   Además copia datos/monitor.json ("al_dia"): las mismas series que el monitor pide a datos.gob.ar, que las publica con
   uno o dos meses de atraso. El monitor usa la versión que llegue más lejos.

   Solo escribe cuando cambió algo (compara un resumen del contenido guardado en mail_config). */
const ORIGEN = 'tadeobessega/publicaciones-ceer';
const DESTINO = 'tadeobessega/estudiosrenovacion';
const ARCHIVO = 'pages/monitor/indec-ceer.json';

const SERIES = ['pib_desest', 'pib_orig', 'uci', 'uci_metbas', 'uci_text', 'uci_quim', 'uci_refi', 'uci_papel', 'uci_caucho', 'uci_minnm', 'uci_metal', 'uci_edic', 'uci_tabaco', 'uci_auto',
  'tur_receptivo', 'tur_emisivo', 'dot_total', 'dot_apn', 'dot_emp', 'dot_conicet', 'dot_ffaa', 'dot_ffss'];

const gh = (env) => ({ authorization: `Bearer ${env.GITHUB_TOKEN}`, 'user-agent': 'panel-miembros-ceer', accept: 'application/vnd.github+json' });
async function crudo(env, repo, ruta) {
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${ruta}?ref=main`, { headers: { ...gh(env), accept: 'application/vnd.github.raw+json' } });
  if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
  return r.text();
}
const b64 = (t) => { const b = new TextEncoder().encode(t); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
async function resumenHash(t) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(d)].slice(0, 12).map((x) => x.toString(16).padStart(2, '0')).join(''); }

export function armarMonitor(largas, ind, mon) {
  const S = {};
  for (const k of SERIES) { const a = largas.series[k]; if (Array.isArray(a) && a.length) S[k] = { f: a.map((x) => x[0]), v: a.map((x) => x[1]) }; }
  const min = ind.minero || {}, tur = ind.turismo || {}, dot = ind.dotacion || {};
  if (min.larga) S.minero_desest = { f: min.larga.periodos, v: min.larga.desest };
  return {
    nota: 'Datos del INDEC procesados por el CEER. Lo actualiza el panel de miembros del CEER (worker/puente-monitor.js); no editar a mano.',
    actualizado: largas.actualizado || null,
    series: S,
    al_dia: (mon && mon.series) || {},
    minero: min.mes ? { mes: min.mes, fuente: min.fuente, interanual: (min.interanual || []).slice(-1)[0], acumulado: (min.acumulado || []).slice(-1)[0], mensual: (min.mensual || []).slice(-1)[0], rubros: (min.rubros || []).map((r) => ({ n: r.corto || r.n, ia: r.ia, ac: r.ac })) } : null,
    turismo: tur.mes ? { mes: tur.mes, fuente: tur.fuente, receptivo_ia: tur.ult && tur.ult.receptivo_ia, emisivo_ia: tur.ult && tur.ult.emisivo_ia, origenes: tur.origenes || [], destinos: tur.destinos || [] } : null,
    dotacion: dot.mes ? { mes: dot.mes, fuente: dot.fuente, total_ia: dot.total_ia, total_im: dot.total_im, estructuras: (dot.estructuras || []).map((r) => ({ n: r.corto || r.n, v: r.v, ia: r.ia })) } : null
  };
}

export async function puenteMonitor(env) {
  const [largas, ind, mon] = await Promise.all([crudo(env, ORIGEN, 'datos/series-largas.json'), crudo(env, ORIGEN, 'datos/indicadores.json'),
    crudo(env, ORIGEN, 'datos/monitor.json').catch((e) => { if (/: 404$/.test(e.message)) return 'null'; throw e; })]); // sin el archivo, el puente sigue como antes
  const datos = armarMonitor(JSON.parse(largas), JSON.parse(ind), JSON.parse(mon));
  const texto = JSON.stringify(datos) + '\n';
  const h = await resumenHash(texto);
  const prev = await env.DB.prepare("SELECT valor FROM mail_config WHERE clave = 'monitor_hash'").first();
  if (prev && prev.valor === h) return 'sin cambios';
  const actual = await fetch(`https://api.github.com/repos/${DESTINO}/contents/${ARCHIVO}?ref=main`, { headers: gh(env) });
  const sha = actual.ok ? (await actual.json()).sha : undefined;
  const r = await fetch(`https://api.github.com/repos/${DESTINO}/contents/${ARCHIVO}`, { method: 'PUT', headers: gh(env),
    body: JSON.stringify({ message: 'Monitor: datos del INDEC del CEER actualizados', content: b64(texto), branch: 'main', ...(sha ? { sha } : {}) }) });
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 160)}`);
  await env.DB.prepare("INSERT INTO mail_config (clave, valor) VALUES ('monitor_hash', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor").bind(h).run();
  return 'actualizado';
}
