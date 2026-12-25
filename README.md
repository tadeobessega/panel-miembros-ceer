# Panel de miembros del CEER

Página interna del Centro de Estudios Económicos Renovación con los accesos del equipo
(sitio, tableros, herramientas, Drive y documentos). Cada miembro entra con su usuario y
contraseña.

## Cómo funciona

| Pieza | Qué es |
|---|---|
| `worker/index.js` | Worker de Cloudflare: arma todas las páginas en el servidor |
| `worker/schema.sql` | Tablas de la base D1 `panel-miembros-ceer-db` |
| `worker/github.js` | Acceso de los miembros a los repos de GitHub y estado de los backups |
| `public/<ruta>/index.html` | Páginas del CEER publicadas dentro del panel (solo con sesión) |
| `wrangler.jsonc` | Configuración del Worker |

- **Sin sesión no sale ningún enlace**: el HTML del panel se arma recién después de validar la cookie.
- **Los enlaces no están en el repo** (que es público): viven en la tabla `accesos` y se editan desde `/admin`.
- Contraseñas con PBKDF2-SHA256 (100.000 iteraciones). Cookie `HttpOnly`, `Secure`, `SameSite=Lax`, 30 días.
- 5 intentos fallidos bloquean la cuenta 15 minutos.
- Las cuentas nuevas y las claves restablecidas usan una clave temporal: al entrar, el miembro tiene que elegir la suya.

## Rutas

| Ruta | Qué hace |
|---|---|
| `/login` | Ingreso |
| `/` | Accesos. Van SOLO los accesos: ni avisos, ni pendientes, ni cargas |
| `/perfil` | Usuario de GitHub de cada miembro y acceso a la contraseña |
| `/clave` | Cambiar la contraseña propia |
| `/intercambio-comercial-provincial/` | Página de exportaciones por provincia (OPEX 2002-2025) |
| `/anticipos-actividad/` | Anticipos de actividad de las consultoras contra el EMAE (uso interno) |
| `/mailing` | Solo administradores: mails del calendario de publicaciones (destinatarios, pruebas, salida, confirmaciones) |
| `/publicaciones` | Lleva al calendario del bot de publicaciones, donde se responde si se publicó cada indicador |
| `/calendario/respuestas` | Lo usa el calendario del bot (solo ese origen, con la sesión del panel): lee y guarda las respuestas |
| `/publicar/pedido` | Lo usa el botón Publicar del bot (solo ese origen, solo administradores): guarda el pedido y dispara la tarea de Claude |
| `/estado-publicaciones.json` | Público, sin nombres: estado de cada publicación; lo lee el calendario de publicaciones-ceer |
| `/publicado`, `/baja` | Enlaces firmados de los mails: confirmar que se publicó un indicador y darse de baja (sin sesión) |
| `/admin` | Solo administradores: crear cuentas, restablecer claves, activar o desactivar, editar accesos |
| `/salir` | Cierra la sesión |

## Deploy

Cloudflare (Workers Builds) está conectado al repo: cada push a `main` publica.
Deploy command: `npx wrangler deploy`.

Para crear las tablas en una base nueva:

```
npx wrangler d1 execute panel-miembros-ceer-db --remote --file worker/schema.sql
```

## Acceso a los repos de GitHub

Cada miembro carga su usuario de GitHub en `/perfil` y queda invitado con permiso de escritura en
todos los repos de `tadeobessega` (GitHub le manda la invitación por mail). Si se desactiva o
elimina la cuenta, se lo saca de los repos. Un cron por hora revisa a un miembro por vez, así los
repos nuevos también les llegan.

Hace falta el secreto `GITHUB_TOKEN` en el Worker (Settings, Variables and Secrets): un token de
`tadeobessega` con permiso para administrar colaboradores (classic con `repo`, o fine-grained con
Administration: read and write en todos los repos). Sin el token, el perfil guarda el usuario y
queda pendiente.

## Backups

Los hace la PC de Tadeo todos los días (`scripts/backup_repos.ps1` del repo `ipceer`): un `.bundle`
con toda la historia de cada repo en OneDrive, 30 días más el primero de cada mes. El estado se ve
en `/admin`.

## Páginas dentro del panel

Van en `public/<ruta>/index.html` y se agregan a `PAGINAS` en `worker/index.js`. El Worker pide
sesión antes de servirlas. La de intercambio comercial provincial se arma con los datos agregados de
OPEX 2002-2025 (el CSV de 85 MB no está en el repo).

La sección "Centro de gravedad económico" de esa página lee el bloque `datos-gravedad` del mismo HTML: por año,
latitud, longitud, distancia a Neuquén (km) y peso de Neuquén (%), para exportaciones (`expo`, 1993 a noviembre de 2026) y
producto (`prod`, 1895 a 2025), más el centro de población de cada jurisdicción (`centros`, Censo 2022). El centro es la
media de los vectores unitarios de `centros` ponderada por el valor de cada jurisdicción. Exportaciones: INDEC, serie anual
`sh_opex_regiones_economicas_provincias_1993_2025.xls` y serie mensual `exports_2026_M.zip` de comex.indec.gob.ar
(`comparables.e23` y `e25` son enero a noviembre de 2023 y 2025). Producto: CEPAL 2004-2024, Equilibra 2025 y Fundar antes de 2004.

## Anticipos de actividad de las consultoras

Página interna, no es una publicación del CEER: cuánto le erran al EMAE Equilibra, EcoGo, OJF (Ferreres) y Analytica desde diciembre de 2023.

| Archivo | Qué es |
|---|---|
| `public/anticipos-actividad/datos.json` | La base: cada estimación con fecha y enlace, la primera publicación del EMAE y la serie revisada |
| `public/anticipos-actividad/index.html` | La página. Lee `datos.json` y calcula las métricas |
| `herramientas/anticipos-actividad.js` | Lector de datos nuevos (`--probar` no escribe, `--test` prueba los lectores). Necesita `pdftotext` |
| `.github/workflows/anticipos-actividad.yml` | Lo corre a pedido desde Actions. No tiene horario |

- Se compara contra la **primera publicación** del EMAE, no contra la serie revisada. Un dato cargado no se pisa.
- El ranking usa solo los meses en que publicaron todas las que tienen 20 meses o más.
- Sin cifra mensual publicada: EcoGo en abril de 2024, abril de 2026 (no hay informe) y septiembre de 2026. No se estima.
- Fuentes: Equilibra (`equilibra.ar/anticipo-actividad-economica-emae`), EcoGo (EsAE, en `ecogo.com.ar`), OJF y Analytica por notas de prensa. Lo que salga solo en X se agrega a mano en `datos.json`, con su enlace.

## Disparo de las acciones de publicaciones-ceer

Cada 5 minutos el Worker lee `datos/indec-estado.json` y `datos/licitaciones-estado.json` del repo `publicaciones-ceer`.
Si ya pasó la hora de `proxima` (16:01 del día de un dato del INDEC; 15:05 del día de una licitación del Tesoro) y la
acción correspondiente (`datos-indec.yml` o `datos-licitaciones.yml`) no está corriendo, la dispara. El rollover también se lee
solo, en esa misma acción (`herramientas/rollover.js` de publicaciones-ceer): no se carga a mano.

## Botón Publicar del bot de publicaciones

`worker/publicar.js`. El botón de cada hilo manda acá los tuits elegidos, el tema y la bajada. El Worker guarda el pedido en
`datos/pedidos/<id>.json` de `publicaciones-ceer` y dispara la tarea programada de Claude "Publicar pedido del bot", que
corrobora el dato con la fuente y publica en X e Instagram desde el Chrome de la ThinkPad. Hace falta el secreto
`CLAUDE_PUBLICAR_TOKEN` (Settings, Variables and Secrets): el token del disparador por API de esa tarea, que se genera en
claude.ai/code/routines. Sin él, el pedido queda guardado y la página dice cómo arrancarlo a mano.

## Mails del calendario de publicaciones

`worker/mailing.js`. Manda por mail el calendario de publicaciones del CEER y del INDEC (también BCRA y Finanzas), solo
de los indicadores que tienen pestaña en la página de publicaciones y de las difusiones propias del CEER. El calendario
lo lee de `datos/calendario.json` del repo `publicaciones-ceer`, que arma `herramientas/calendario.js` cada vez que se
corre `npm run datos` allá.

| Mail | Hora (Buenos Aires) | Qué trae |
|---|---|---|
| Aviso del día anterior | 16:00 | Lo que sale al día siguiente |
| Aviso del mismo día | 12:00 | Lo que sale ese día |
| ¿Ya publicaron? | 16:30 | Lo del día, con un botón por indicador para confirmar |
| Recordatorio | 18:00 | Solo lo que nadie confirmó; si está todo confirmado no sale |
| Semana por delante | lunes 8:00 | Lunes a domingo |

- Lo corre el cron de cada 5 minutos. Cada mail sale una vez (tabla `mail_envios`) y solo dentro de las dos horas
  siguientes a su horario; si falla el envío a todos, se reintenta en la corrida siguiente. Un día sin publicaciones no sale nada.
- La respuesta es por día e indicador ("se publicó" o "no se publicó") y vale para todos (tabla `mail_publicado`). Se responde desde el mail o desde el calendario del bot de publicaciones (con la sesión del panel). Lo que no se publicó o quedó sin respuesta es una publicación perdida: se ve en el calendario de la página de publicaciones, que lee `/estado-publicaciones.json`. El seguimiento empieza el 8 de diciembre de 2026. El botón del mail abre una página
  del panel que pide un clic más, para que los revisores de enlaces del correo no lo marquen solos.
- Cada miembro registra su mail en `/perfil` y queda en la lista. Los administradores también la editan en `/mailing`. Cada mail trae un enlace para darse de baja.
- Salida: un web app de Google Apps Script (`mailing/apps-script.gs`) que manda desde el Gmail de Tadeo
  (cuota de una cuenta personal: 100 destinatarios por día). La URL y la clave se cargan en `/mailing` y quedan en la base
  (`mail_config`). Alternativa: secreto `RESEND_API_KEY` (y `MAIL_DESDE`) en el Worker.
- Las tablas se crean solas; también están en `worker/schema.sql`.
- Instalado el 8/12/2026: proyecto "Mails panel CEER" en script.google.com (cuenta tadeobessega@gmail.com), implementado como app web con acceso "Cualquiera" y protegido por la clave; la URL y la clave ya están en `mail_config`.

## Newsletter del resumen

`worker/newsletter.js` (con la cola y las salidas de `worker/correo.js`). Hay una sola suscripción: el resumen semanal
y los envíos especiales. La página pública del resumen (https://resumen-ceer.tadeobessega.workers.dev, Worker propio armado
desde `publicaciones-ceer/resumen`, sin enlaces al bot) pide de una el mail, el nombre y la aceptación, sin contraseña, y
llama a `/newsletter/alta`: la suscripción queda hecha en el acto y llega un mail de aviso con "¿No fuiste vos?
Desuscribite". La baja se hace desde cualquier mail, desde el "Botón de desuscripción" de la entrada o desde la página
(`/newsletter/salir`). Esas rutas aceptan POST solo desde la página del resumen y tienen tope por IP.

- Entregas semanales: NO salen solas. Cuando la acción del resumen publica una entrega nueva, a Tadeo le llega un aviso y la
  entrega queda "por autorizar" en `/suscriptores` (enlace en `/mailing`): ahí se ven el PDF,
  la página y el mail, se manda una prueba y se autoriza el envío.
- El mail de la entrega: cabecera con "Resumen semanal #N" y la semana, el titular como título y una bajada armada con los
  datos; los cuatro datos destacados; los gráficos del IPCEER y del riesgo país (y del ISCEER si hay dato nuevo), con el
  formato de los gráficos estáticos del bot (`resumen/numeros/N-*.png`, los genera la acción del resumen).
- Invitaciones: en `/suscriptores` se pegan mails y les llega una invitación para entrar al resumen (se suscriben al entrar).
- Especiales: se arman en `/suscriptores` (asunto, título, texto, imagen opcional y botón), con vista previa y prueba.
- Salidas: el newsletter sale del Gmail del CEER (ceerenovacion@gmail.com, proyecto de Apps Script "Mails newsletter CEER");
  las alertas del equipo, del Gmail de Tadeo ("Mails panel CEER"). Cada cuenta tiene su propio cupo diario.
- Imágenes: viajan adentro del mail (Apps Script las baja y las pone en línea). Los logos están en `public/mail/`.

### Límites (todo gratuito)

| Pieza | Límite | Qué pasa al llegar |
|---|---|---|
| Gmail con Apps Script (cuenta personal) | unos 100 destinatarios por día y por cuenta (el CEER para el newsletter, Tadeo para las alertas) | La cola deja el resto para el día siguiente. Para más, se suma otra cuenta de Gmail como salida en `/mailing` (cada una suma 100). |
| Cloudflare Workers gratis | 50 pedidos salientes por corrida, 100.000 pedidos por día | La cola manda 20 mails por corrida del cron (240 por hora). |
| D1 gratis | 5 GB, 100.000 escrituras por día | Alcanza para miles de suscriptores. |
| Formulario | 5 altas por hora por IP, 60 mails de confirmación por día | Frena abusos que gasten el cupo de Gmail. |

Con el Gmail del CEER solo para el newsletter entran unas 90 personas por día (las alertas salen aparte, del Gmail de Tadeo).
Cada cuenta de Gmail más con uso "newsletter" suma unas 95. Más allá de unos cientos conviene un dominio propio con un servicio de envío.

## Datos del INDEC para el monitor económico

`worker/puente-monitor.js`, en el cron horario: copia del bot de publicaciones (privado) al repo público del sitio
(`estudiosrenovacion`, `pages/monitor/indec-ceer.json`) solo las series que el monitor no tenía (minería, capacidad
instalada, PIB trimestral, turismo, dotación del Estado), sin las de los índices propios. Escribe solo si cambió algo.
Necesita que el token de GitHub tenga permiso de escritura en `estudiosrenovacion`.

## Tráfico de las páginas del CEER

`worker/trafico.js`. Cada página del CEER carga `https://panel-miembros-ceer.tadeobessega.workers.dev/v.js` (sin cookies), que
avisa cada vista a `/v`. Se guarda agregado por día: vistas por sitio y página, visitantes únicos por día (con un resumen
irreversible que se borra a los 40 días), de dónde llegan y país. Se ve en `/trafico` (solo administradores).
Páginas con el contador: el panel, el resumen, el bot de publicaciones, el sitio de Estudios Renovación (https://estudiosrenovacion.com.ar, con el monitor; lo contado en las direcciones anteriores se suma ahí)
y las demás que tengan el `<script defer src=".../v.js">` en su HTML.

En `/trafico` se puede ver todo junto o elegir uno o varios sitios (`?sitio=...`, repetible) o informes (`?tipo=informes`).
Cada informe se cuenta por su página propia (`/pages/informe?id=...`) desde el 22/12/2026; antes el contador no guardaba el id.
