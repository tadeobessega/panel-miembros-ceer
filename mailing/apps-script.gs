/* Salida de los mails del panel de miembros del CEER (alertas del calendario y newsletter del resumen).
   Web app de Google Apps Script que manda los mails desde la cuenta de Gmail que lo publica.
   Instalación: script.google.com > Proyecto nuevo > pegar este código > Configuración del proyecto >
   Propiedades de la secuencia de comandos: CLAVE = una clave larga (la misma que se carga en /mailing del panel) >
   Implementar > Nueva implementación > Aplicación web (ejecutar como: yo; acceso: cualquier usuario) >
   copiar la URL que termina en /exec y cargarla en /mailing.

   Imágenes: el panel manda las imágenes del mail (logo, gráficos) como { cid: url } en "imagenes"; acá se bajan y van
   adentro del mail (inline), así se ven aunque el cliente de correo no cargue imágenes externas. Se guardan 6 horas en
   caché para no bajarlas en cada envío. */
function doPost(e) {
  var r;
  try {
    var d = JSON.parse(e.postData.contents);
    var clave = PropertiesService.getScriptProperties().getProperty('CLAVE');
    if (!clave || d.clave !== clave) throw new Error('clave incorrecta');
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(d.para || '')) throw new Error('destinatario no válido');
    var opciones = { to: d.para, subject: String(d.asunto || '').slice(0, 250), htmlBody: d.html, body: d.texto || '', name: d.nombre || 'CEER' };
    var imgs = d.imagenes || {}, inline = {}, hay = false;
    for (var cid in imgs) { var b = imagen(imgs[cid], cid); if (b) { inline[cid] = b; hay = true; } }
    if (hay) opciones.inlineImages = inline;
    MailApp.sendEmail(opciones);
    r = { ok: true, quedan: MailApp.getRemainingDailyQuota() };
  } catch (err) {
    r = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

function imagen(url, cid) {
  if (!/^https:\/\//.test(url)) return null;
  var cache = CacheService.getScriptCache(), k = 'img:' + url.slice(-200);
  var b64 = cache.get(k);
  if (b64) return Utilities.newBlob(Utilities.base64Decode(b64), 'image/png', cid + '.png');
  var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: false });
  if (resp.getResponseCode() !== 200) return null;
  var blob = resp.getBlob().setName(cid + '.png');
  var enc = Utilities.base64Encode(blob.getBytes());
  if (enc.length < 95000) cache.put(k, enc, 21600);
  return blob;
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, servicio: 'mails del panel CEER' })).setMimeType(ContentService.MimeType.JSON);
}

/* Correr una vez desde el editor para dar los permisos (mandar mails y bajar las imágenes) */
function autorizar() { UrlFetchApp.fetch('https://panel-miembros-ceer.tadeobessega.workers.dev/mail/logo-claro.png'); Logger.log('Quedan ' + MailApp.getRemainingDailyQuota() + ' mails hoy'); }
