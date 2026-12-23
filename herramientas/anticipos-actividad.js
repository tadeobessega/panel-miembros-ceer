// Anticipos de actividad de las consultoras → public/anticipos-actividad/datos.json
// Uso: node herramientas/anticipos-actividad.js [--probar] [--test]
//   Equilibra: página y PDF del Anticipo de Actividad. EcoGo: EsAE (Estimador de Actividad Económica).
//   OJF (IGA-OJF) y Analytica (ILA): informe de libre acceso de OJF y notas de prensa de los RSS de economía.
// Solo se cargan frases inequívocas (signo, cifra, medida y mes); lo ya cargado no se pisa: vale la primera publicación.
// X no se lee: los datos que una consultora publica solo ahí se agregan a mano en el JSON, con su enlace.
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const ARCH = path.join(__dirname, '..', 'public', 'anticipos-actividad', 'datos.json');
const UA = 'Mozilla/5.0 (compatible; CEER-panel/1.0; +ceerenovacion@gmail.com)';
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const ABR = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const RSS = ['https://www.infobae.com/arc/outboundfeeds/rss/category/economia/', 'https://www.perfil.com/feed/economia', 'https://eleconomista.com.ar/feed/', 'https://www.ambito.com/rss/pages/economia.xml'];
const PRENSA = { 'OJF (Ferreres)': /Ferreres|\bOJF\b|IGA-OJF/, 'Analytica': /\bAnalytica\b/ };
const PRINCIPALES = ['Equilibra', 'EcoGo', 'OJF (Ferreres)'];
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const n = (s) => Number(s.replace(/[−–]/g, '-').replace('+', '').replace(',', '.'));
const hoy = () => new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
const NUM = '([-−–+]?\\d{1,2}(?:[.,]\\d{1,2})?)\\s?%';

async function bajar(u, bin) {
  const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`${r.status} ${u}`);
  return bin ? Buffer.from(await r.arrayBuffer()) : r.text();
}
const texto = (h) => h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|h\d|li|div)>/gi, '. ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(+c)).replace(/&(aacute|eacute|iacute|oacute|uacute|ntilde);/g, (_, c) => ({ aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ' }[c]))
  .replace(/[\u200b\ufeff]/g, '').replace(/\s+/g, ' ');
function pdf(buf) {
  const f = path.join(os.tmpdir(), `act-${process.pid}.pdf`); fs.writeFileSync(f, buf);
  try { return execFileSync('pdftotext', ['-layout', '-l', '2', f, '-'], { encoding: 'utf8' }); } finally { fs.unlinkSync(f); }
}

/* ---------- lectores ---------- */
// "Anticipo actividad Nov-26: 0,0% i.a. y -0,2% desest."
function leerEquilibra(t) {
  const m = t.match(new RegExp(`Anticipo (?:de )?actividad ([a-záé]{3,10})[- ](?:20)?(\\d\\d):\\s*${NUM}\\s*(?:i\\.a\\.|interanual)\\s*y\\s*${NUM}\\s*(?:desest|sin estac|s\\.e)`, 'i'));
  if (!m) return null; const k = ABR.indexOf(m[1].slice(0, 3).toLowerCase()); if (k < 0) return null;
  return { periodo: `20${m[2]}-${String(k + 1).padStart(2, '0')}`, mensual: n(m[4]), interanual: n(m[3]) };
}
const BAJA = 'ca[íi]da|cay[óo]|cae|baja|baj[óo]|contracci[óo]n|contrajo|descenso|merma|retroceso|retrocedi[óo]|retroceder|disminuci[óo]n';
const SUBA = 'suba|subi[óo]|alza|crecimiento|creci[óo]|expansi[óo]n|expandi[óo]|avance|avanz[óo]|aument[óo]|aumento|mejora|rebot[óo]|incremento|recuperaci[óo]n';
const CERO = 'mantuvo|estancad[ao]|estable|estancamiento|sin variaci[óo]n|variaci[óo]n';
// Cifras con signo y medida de un tramo sobre el nivel general. La medida es la más cercana a la cifra, sin cruzar otra cifra.
function cifras(t) {
  let Vp = null; /* verbo de la cifra anterior: "cayó 0,3% mensual y 2,3% interanual" */
  const out = { mensual: [], interanual: [] }, N = [...t.matchAll(new RegExp(NUM, 'g'))];
  N.forEach((m, i) => {
    const ini = i ? N[i - 1].index + N[i - 1][0].length : 0, fin = i + 1 < N.length ? N[i + 1].index : t.length, a = m.index + m[0].length;
    const corte = (s) => s.split(/[.;:](?=\s|$)|\bacumul/i)[0];
    const antes = t.slice(ini, m.index).split(/[.;](?=\s)/).pop().slice(-110), desp = corte(t.slice(a, Math.min(fin, a + 95)));
    if (/acumul|sector|industria|agro|bienes|servicios|impuestos|exportaci|importaci|inversi[óo]n|consumo|construcci|por debajo|por encima|trimestre|primeros \w+ meses/i.test(antes.slice(-70) + ' ' + desp.slice(0, 28))) return;
    const med = (s) => { const x = /\b(interanual|i\.\s?a\.|anual)/i.exec(s), y = /\b(mensual|desestacionalizad|s\.\s?e\.|respecto (?:de|del|al) mes|con respecto al mes|intermensual)/i.exec(s); return x && y ? (x.index < y.index ? 'interanual' : 'mensual') : x ? 'interanual' : y ? 'mensual' : null; };
    const k = med(desp) || med(antes); if (!k) return;
    let v = n(m[1]); const V = [...antes.matchAll(new RegExp(`\\b(?:(${BAJA})|(${SUBA})|(${CERO}))(?![a-záéíóú])`, 'gi'))].pop() || (/\by (?:del?|una?|en)?\s*$/.test(antes) && antes.trim().split(' ').length <= 10 ? Vp : null);
    Vp = V;
    if (!V && !/^[-−–+]/.test(m[1])) return;
    if (V && V[1]) v = -Math.abs(v); else if (V && V[3] && v !== 0 && !/^[-−–+]/.test(m[1])) return;
    out[k].push(v);
  });
  return out;
}
const unico = (a) => (a.length && a.every((v) => v === a[0]) ? a[0] : null);
// EcoGo: la primera cifra mensual y la primera interanual de los resultados del EsAE
function leerEcoGo(t) {
  const m = t.match(/Estimador de Actividad Económica\s*[–|-]\s*([a-z]+) (20\d\d)/i); if (!m) return null; const k = MES.indexOf(m[1].toLowerCase()); if (k < 0) return null;
  const c = cifras(t.slice(m.index + m[0].length).split(/Accede a tu cuenta|Importaci[óo]n/)[0]);
  const par = /\((0,0)% s\.\s?e\.\)/.exec(t);
  return { periodo: `${m[2]}-${String(k + 1).padStart(2, '0')}`, mensual: par ? 0 : c.mensual[0] ?? null, interanual: c.interanual[0] ?? null };
}
// Prensa: solo oraciones que nombran a esa consultora (y a ninguna otra) y el mes buscado; si dos dan distinto, no se carga
function leerPrensa(t, quien, periodo) {
  const mes = MES[+periodo.slice(5) - 1], otras = /Equilibra|Eco ?Go|\bLCG\b|INDEC|EMAE|\bFIEL\b|Marull|Econviews/i, O = t.split(/(?<=[a-záéíóú%”"»)]\.)\s+(?=[A-ZÁÉÍÓÚ“"])/), r = { mensual: [], interanual: [] };
  O.forEach((s, i) => {
    if (!PRENSA[quien].test(s) || Object.entries(PRENSA).some(([k, re]) => k !== quien && re.test(s)) || otras.test(s) || !new RegExp(`\\b${mes}\\b`, 'i').test(s)) return;
    const sig = O[i + 1] || '', s2 = /desestacionalizad/i.test(sig) && !otras.test(sig) && /^\W*(por su parte|a su vez|en tanto|la medición|además)/i.test(sig) ? ' ' + sig : '';
    const c = cifras(s + s2); r.mensual.push(...c.mensual); r.interanual.push(...c.interanual);
  });
  return { periodo, mensual: unico(r.mensual), interanual: unico(r.interanual) };
}

/* ---------- pruebas con textos reales ---------- */
function test() {
  const A = require('assert').deepStrictEqual, P = (t, q, p, m, i) => A(leerPrensa(t, q, p), { periodo: p, mensual: m, interanual: i });
  A(leerEquilibra('Anticipo actividad Nov-26: 0,0% i.a. y -0,2% desest.'), { periodo: '2026-11', mensual: -0.2, interanual: 0 });
  A(leerEquilibra('Anticipo de Actividad junio 2026: +1,0% interanual y 0% sin estacionalidad'), { periodo: '2026-06', mensual: 0, interanual: 1 });
  const E = (tit, t, p, m, i) => A(leerEcoGo(`Estimador de Actividad Económica – ${tit} ${t}`), { periodo: p, mensual: m, interanual: i });
  E('Octubre 2026', '27 noviembre, 2026 Principales resultados El EsAE se mantuvo en 148,6 puntos en octubre (0,0% s.e.), sin recuperar la caída de septiembre La actividad cayó 1,6% interanual y suma cuatro meses en baja; el EMAE de septiembre marcó -1,2%. Los bienes subieron 0,1% s.e.', '2026-10', 0, -1.6);
  E('Agosto 2026', '30 septiembre, 2026 En agosto la actividad rebotó 1,1% mensual y revirtió parte de la caída de julio. El EsAE se ubicó en 149,0 puntos en agosto, 2,4% por debajo del máximo de marzo.', '2026-08', 1.1, null);
  E('Marzo 2026', 'En marzo, la economía se expandió un 0,8% con respecto al mes previo en la medida desestacionalizada, impulsada por bienes. En la medida interanual punta a punta, vemos que la actividad reflejó una expansión del 2,4%, que se compara contra marzo del año pasado.', '2026-03', 0.8, 2.4);
  E('Septiembre 2026', 'El EsAE se ubicó en 147,6 puntos (2004=100), serie desestacionalizada. Tercer mes consecutivo de caída en la comparación interanual. Caída extendida: bienes -0,8%, servicios -0,4% e impuestos -1,8% (s.e.).', '2026-09', null, null);
  const O = 'OJF (Ferreres)';
  P('El IGA-OJF registró en octubre una caída de 2,3% interanual y una baja de 0,3% en la medición desestacionalizada frente a septiembre. En los primeros diez meses de 2026, el indicador acumuló una variación nula.', O, '2026-10', -0.3, -2.3);
  P('De acuerdo con el IGA-OJF, el nivel general de actividad registró una suba de 1,9% anual en junio, acumulando para el primer semestre del año una variación de 0,1%. Por su parte, la medición desestacionalizada registró una expansión de 0,4% respecto al mes precedente.', O, '2026-06', 0.4, 1.9);
  P('El Índice General de Actividad (IGA) de Orlando J. Ferreres & Asociados registró una caída del 0,3% mensual desestacionalizado y del 2,3% interanual en octubre.', O, '2026-10', -0.3, -2.3);
  P('Orlando J. Ferreres & Asociados calculó una baja interanual del 0,8% y un avance mensual del 0,1%, mientras que Analytica estimó una caída del 1,2% interanual.', O, '2026-09', null, null);
  P('El Índice Líder de Actividad (ILA) de Analytica estimó que en octubre la economía se contrajo 0,3% mensual en la medición sin estacionalidad y 1% en términos interanuales.', 'Analytica', '2026-10', -0.3, -1);
  console.log('Pruebas: bien.');
}

/* ---------- fuentes ---------- */
const mesPrevio = (p) => { const [a, m] = p.split('-').map(Number); return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`; };
async function main() {
  const J = JSON.parse(fs.readFileSync(ARCH, 'utf8')), nuevos = [], fallas = [];
  const tiene = (c, p) => J.estimaciones.find((e) => e.consultora === c && e.periodo === p);
  const objetivo = mesPrevio(hoy().slice(0, 7));
  const sumar = (c, r, url, nota) => { if (!r || (r.mensual == null && r.interanual == null) || Math.abs(r.mensual || 0) > 8 || tiene(c, r.periodo)) return; const e = { consultora: c, periodo: r.periodo, mensual: r.mensual, interanual: r.interanual, publicado: hoy(), url, ...(nota ? { nota } : {}) }; J.estimaciones.push(e); nuevos.push(`${c} ${r.periodo}: ${r.mensual}% mensual, ${r.interanual}% i.a.`); };

  // EMAE (datos.gob.ar): la primera vez que aparece un mes es su primera publicación; la serie vigente va a "revisado"
  try {
    const serie = async (id) => JSON.parse(await bajar(`https://apis.datos.gob.ar/series/api/series/?ids=${id}&limit=1000&format=json&metadata=none`)).data.map(([f, v]) => [f.slice(0, 7), v]);
    const D = await serie('143.3_NO_PR_2004_A_31'), O = new Map(await serie('143.3_NO_PR_2004_A_21')), r1 = (v) => Math.round(v * 10) / 10 + 0;
    if (D.length < 200) throw new Error('la serie del EMAE vino incompleta');
    J.revisado = Object.fromEntries(D.map(([m, v], i) => [m, i ? Math.round((v / D[i - 1][1] - 1) * 1e4) / 100 : null]).filter(([m]) => m >= '2023-12'));
    const [pE, v] = D[D.length - 1], vA = D[D.length - 2][1], h = `${+pE.slice(0, 4) - 1}${pE.slice(4)}`;
    if (!J.emae.some((e) => e.periodo === pE)) { J.emae.push({ periodo: pE, mensual: r1((v / vA - 1) * 100), interanual: r1((O.get(pE) / O.get(h) - 1) * 100), publicado: hoy(), url: 'https://www.indec.gob.ar/indec/web/Nivel4-Tema-3-9-48' }); nuevos.push(`EMAE ${pE}`); }
  } catch (e) { fallas.push(`EMAE: ${e.message}`); }

  try { // Equilibra
    const L = [...new Set([...(await bajar('https://equilibra.ar/anticipo-actividad-economica-emae/')).matchAll(/https:\/\/equilibra\.ar\/anticipo-de-[a-z0-9-]+-20\d\d\//g)].map((m) => m[0]))];
    if (!L.length) throw new Error('la página no lista informes');
    for (const u of L.slice(0, 2)) { await pausa(3000); const m = u.match(/-([a-z]+)-(20\d\d)\/$/), p = `${m[2]}-${String(MES.indexOf(m[1]) + 1).padStart(2, '0')}`; if (tiene('Equilibra', p) && !PROBAR) continue;
      const h = await bajar(u); let r = leerEquilibra(texto(h)); const f = h.match(/https:\/\/equilibra\.ar\/wp-content\/uploads\/[^"']+\.pdf/); if (!r && f) r = leerEquilibra(pdf(await bajar(f[0], true)));
      if (PROBAR) console.log('Equilibra', p, r); if (!r || r.periodo !== p) fallas.push(`Equilibra ${p}: no reconozco el dato en ${u}`); else sumar('Equilibra', r, u); }
  } catch (e) { fallas.push(`Equilibra: ${e.message}`); }

  try { // EcoGo
    const L = [...new Set([...(await bajar('https://ecogo.com.ar/category/informes/estimador-de-actividad-economica-esae-eco-go/')).matchAll(/href="(https:\/\/ecogo\.com\.ar\/informes\/[^"]*20\d\d)\/?"/g)].map((m) => m[1]))];
    if (!L.length) throw new Error('la página no lista informes');
    for (const u of L.slice(0, 2)) { await pausa(3000); const m = u.match(/-([a-z]+)-(20\d\d)$/), p = `${m[2]}-${String(MES.indexOf(m[1]) + 1).padStart(2, '0')}`; if ((tiene('EcoGo', p) || SIN_CIFRA.has(`EcoGo ${p}`)) && !PROBAR) continue;
      const t = texto(await bajar(u)), i = t.lastIndexOf('Estimador de Actividad Económica –'), r = leerEcoGo(i >= 0 ? t.slice(i) : t);
      if (PROBAR) console.log('EcoGo', p, r); if (!r || r.periodo !== p || r.mensual == null) fallas.push(`EcoGo ${p}: no reconozco la variación mensual en ${u}`); else sumar('EcoGo', r, u); }
  } catch (e) { fallas.push(`EcoGo: ${e.message}`); }

  // Prensa: OJF y Analytica (y Equilibra no hace falta)
  const faltan = Object.keys(PRENSA).filter((c) => !tiene(c, objetivo));
  if (faltan.length || PROBAR) { const halla = {};
    for (const f of RSS) try { const x = await bajar(f);
      for (const it of x.split(/<item[\s>]/).slice(1)) { const u = (it.match(/<link>(?:<!\[CDATA\[)?\s*(https?:[^<\]\s]+)/) || [])[1], cab = texto(it.replace(/<!\[CDATA\[|\]\]>/g, ' ')); if (!u || !/actividad|econom[íi]a (?:cay|crec|sub|baj)|EMAE|recesi[óo]n/i.test(cab.slice(0, 700))) continue;
        let t = cab; if (!Object.values(PRENSA).some((re) => re.test(cab)) && !/actividad econ[óo]mica|EMAE|consultora/i.test(cab.slice(0, 700))) continue;
        await pausa(2000); try { t += ' ' + texto(await bajar(u)); } catch (e) { continue; }
        for (const c of faltan) { const r = leerPrensa(t, c, objetivo); if (r.mensual != null) (halla[c] = halla[c] || []).push({ ...r, u }); } }
    } catch (e) { console.warn('RSS', f, e.message); }
    for (const [c, L] of Object.entries(halla)) { const m = unico(L.map((x) => x.mensual)), ia = unico(L.map((x) => x.interanual).filter((v) => v != null)); if (PROBAR) console.log(c, L); if (m == null) fallas.push(`${c} ${objetivo}: las notas dan cifras distintas (${L.map((x) => x.mensual + ' ' + x.u).join(', ')})`); else sumar(c, { periodo: objetivo, mensual: m, interanual: ia }, L[0].u, 'Leído de una nota de prensa'); } }

  // aviso: pasado el día 12 del segundo mes siguiente, a las principales no les puede faltar el dato
  if (+hoy().slice(8) >= 12) { const p = mesPrevio(objetivo); PRINCIPALES.filter((c) => !tiene(c, p) && !SIN_CIFRA.has(`${c} ${p}`)).forEach((c) => fallas.push(`${c}: falta cargar ${p}`)); }

  J.estimaciones.sort((a, b) => a.periodo.localeCompare(b.periodo) || a.consultora.localeCompare(b.consultora)); J.emae.sort((a, b) => a.periodo.localeCompare(b.periodo));
  console.log(nuevos.length ? 'Nuevo:\n' + nuevos.join('\n') : 'Sin datos nuevos.'); fallas.forEach((f) => console.log('PENDIENTE ' + f));
  if (!PROBAR) { const L = (a) => a.map((o) => JSON.stringify(o)).join(',\n'); fs.writeFileSync(ARCH, `{\n"nota":${JSON.stringify(J.nota)},\n"revisado":${JSON.stringify(J.revisado)},\n"emae":[\n${L(J.emae)}\n],\n"estimaciones":[\n${L(J.estimaciones)}\n]\n}\n`); }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `fallas<<FIN\n${fallas.join('\n')}\nFIN\n`);
}
const PROBAR = process.argv.includes('--probar');
/* informes sin cifra mensual del nivel general: ya revisados */
const SIN_CIFRA = new Set(['EcoGo 2026-09', 'EcoGo 2026-04']);
if (process.argv.includes('--test')) test(); else main().catch((e) => { console.error(e); process.exit(1); });
