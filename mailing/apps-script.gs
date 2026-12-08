/* Salida de los mails del calendario del panel de miembros del CEER.
   Web app de Google Apps Script que manda los mails desde la cuenta de Gmail que lo publica.
   Instalación: script.google.com > Proyecto nuevo > pegar este código > Configuración del proyecto >
   Propiedades de la secuencia de comandos: CLAVE = una clave larga (la misma que se carga en /mailing del panel) >
   Implementar > Nueva implementación > Aplicación web (ejecutar como: yo; acceso: cualquier usuario) >
   copiar la URL que termina en /exec y cargarla en /mailing. */
function doPost(e) {
  var r;
  try {
    var d = JSON.parse(e.postData.contents);
    var clave = PropertiesService.getScriptProperties().getProperty('CLAVE');
    if (!clave || d.clave !== clave) throw new Error('clave incorrecta');
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(d.para || '')) throw new Error('destinatario no válido');
    MailApp.sendEmail({ to: d.para, subject: String(d.asunto || '').slice(0, 250), htmlBody: d.html, body: d.texto || '', name: d.nombre || 'CEER' });
    r = { ok: true, quedan: MailApp.getRemainingDailyQuota() };
  } catch (err) {
    r = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, servicio: 'mails del panel CEER' })).setMimeType(ContentService.MimeType.JSON);
}

/* Correr una vez desde el editor para dar el permiso de mandar mails */
function autorizar() { Logger.log('Quedan ' + MailApp.getRemainingDailyQuota() + ' mails hoy'); }
