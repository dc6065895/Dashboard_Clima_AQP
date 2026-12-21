# Clima Sur · Perú

Panel meteorológico web, adaptable a móvil, con selección de regiones y búsqueda de distritos/localidades del Perú, priorizando Arequipa y Lima. Cerro Colorado, Arequipa periferia (alta montaña), Yanahuara y Cayma permanecen como ubicaciones rápidas.

## Ejecutar

No requiere instalación de paquetes ni compilación. Con Python 3.9 o posterior:

```bash
python3 server.py
```

Abre `http://localhost:8000` en el navegador. El servidor integrado publica los archivos y sirve las API de avisos SENAMHI y del bucle infrarrojo GOES-19. Se necesita conexión a internet para consultar sus fuentes públicas.

El panel **Histórico y riesgos** está disponible en `http://localhost:8000/historico.html` y también desde la navegación de Clima Sur. El estado actual y el nuevo archivo nacional usan observaciones METAR archivadas, no pronósticos de Open-Meteo; las lecturas heredadas de ese modelo se conservan identificadas como estimaciones anteriores. La bitácora guarda eventos localmente y permite preparar avisos para compartir. La vista previa de Telegram y X abre sus páginas de compartir, pero no envía notificaciones automáticas.

Al ejecutar `python3 server.py`, un recolector local consulta cada hora tanto NOAA METAR como el servicio JSON usado por el [portal de datos hidrometeorológicos de SENAMHI](https://observatorio.senamhi.gob.pe/investigadores/datos). Para SENAMHI realiza una consulta por departamento (25 en lotes de hasta 5 en paralelo) al endpoint de tiempo actual; el servicio devuelve la estación observacional más cercana a una coordenada representativa y su distancia. Este endpoint forma parte de la implementación del portal y no se presenta como API pública documentada; podría cambiar si SENAMHI actualiza el sitio. Se archivan cada respuesta, estación, distancia, hora de observación y temperatura, extremos del día, humedad, precipitación horaria y viento disponibles. La presión QNH continúa viniendo de METAR donde exista. Son lecturas observadas, no estimaciones; el portal advierte que los datos no tienen control de calidad y pueden estar diferidos. Esta captura por localidad representativa no equivale a un promedio de todas las estaciones del departamento.

La primera captura se intenta al iniciar el servidor; si alguna consulta falla, se guarda el fallo de esa región sin descartar las otras respuestas y se reintenta en el siguiente ciclo. El archivo SQLite en `data/metquake_history.sqlite3` es local, no se comparte con Pages ni con otros dispositivos, y solo crece mientras el servidor esté encendido. Los resultados ausentes no se completan con estimaciones.

## Publicar en Cloudflare y enviar avisos por WhatsApp

La integración separa el sitio del servicio de notificaciones:

- **Cloudflare Pages** publica `index.html`, `app.js` y `styles.css`. Las funciones Pages en `functions/api/` exponen los endpoints de alertas SENAMHI y de los fotogramas del bucle GOES-19.
- **Cloudflare Worker** vuelve a consultar SENAMHI cada 15 minutos y envía cada aviso nuevo o modificado una sola vez. Cloudflare D1 guarda las notificaciones para evitar repeticiones y permite reintentar envíos fallidos. El Worker no depende de que una computadora personal esté encendida.

### Requisitos previos

1. Una cuenta Cloudflare y un nombre de proyecto disponible para Pages.
2. Node.js/npm y una sesión iniciada con `npx wrangler login` para ejecutar Wrangler (`npx wrangler`).
3. Una cuenta de WhatsApp Business Platform configurada en Meta, un número emisor habilitado, un token con permiso de envío y una plantilla en español aprobada.
4. Haber dado consentimiento explícito para recibir mensajes en el número destinatario. Meta exige opt-in y plantillas aprobadas para mensajes iniciados por el negocio fuera de la ventana de atención de 24 horas. Las tarifas se aplican según las reglas y categoría asignada por Meta.

No escribas el token en el código ni lo compartas en el chat. Wrangler lo almacena como secreto del Worker.

### 1. Configurar WhatsApp Business en Meta

1. En [Meta for Developers](https://developers.facebook.com/), crea una aplicación empresarial y agrega el producto **WhatsApp**. Completa la configuración de una cuenta de WhatsApp Business y un número emisor que puedas verificar por SMS o llamada. Revisa los [requisitos del número](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers).
2. Durante las pruebas, usa el número de prueba y destinatarios permitidos que muestra el panel de WhatsApp. Para producción, registra el número emisor y confirma que está habilitado para enviar mensajes.
3. En **WhatsApp > API Setup**, copia el **Phone Number ID** del emisor. El destinatario es tu teléfono personal en formato internacional, por ejemplo `+51...`; no es el ID del emisor.
4. Genera un token de producción desde la configuración de usuarios del sistema de Meta, asignando la aplicación y la cuenta de WhatsApp Business, con el permiso de mensajería requerido. Meta también documenta el [inicio rápido y configuración de Cloud API](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started).
5. Antes de programar mensajes, registra el opt-in explícito del destinatario, indicando el nombre del servicio y que recibirá avisos meteorológicos por WhatsApp. Meta explica los [requisitos de consentimiento](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in).

### 2. Crear la plantilla de Meta

Crea y aprueba una plantilla llamada `clima_sur_alerta`, en español (`es_PE`), con cinco variables en el cuerpo, en este orden:

```text
Aviso SENAMHI {{1}} para Arequipa: {{2}}. Nivel {{3}}. Vigencia: {{4}}. Fuente: {{5}}
```

Configura en `wrangler.worker.jsonc` el nombre exacto aprobado y una versión vigente de Graph API habilitada para tu aplicación. Meta determina la categoría de la plantilla; no supongas que un aviso meteorológico califica como una categoría específica.

### 3. Publicar la web en Pages

El proyecto `clima-sur` ya está conectado al repositorio GitHub `dc6065895/Dashboard_Clima_AQP`, con la rama `main` como producción y la raíz del repositorio como directorio del proyecto. Cada push a `main` inicia una compilación y publicación automática en [https://clima-sur.pages.dev](https://clima-sur.pages.dev). La configuración de compilación es:

```bash
python3 scripts/build_pages.py
```

El directorio de salida es `dist`. Pages detecta la función en `functions/` para mantener disponible `/api/senamhi/alerts`. No uses Direct Upload para este proyecto: Pages no permite cambiar después de Direct Upload a integración Git. Para reconstruir el sitio manualmente, genera `dist` y ejecuta:

```bash
npx wrangler pages project create clima-sur
npx wrangler pages deploy dist --project-name=clima-sur --config=wrangler.pages.jsonc
```

### 4. Configurar y publicar el Worker programado

La base D1 `clima-sur-alerts` y su tabla de deduplicación ya están creadas; el ID está vinculado en `wrangler.worker.jsonc`. Para una cuenta nueva, crea primero la base y actualiza el ID en ese archivo; luego aplica la migración:

```bash
npx wrangler d1 create clima-sur-alerts
npx wrangler d1 migrations apply clima-sur-alerts --remote --config=wrangler.worker.jsonc
```

El Worker programado `clima-sur-alertas` consulta SENAMHI cada 15 minutos. WhatsApp está desactivado por defecto (`WHATSAPP_ENABLED: "false"`); el Worker puede desplegarse sin credenciales de Meta y no enviará mensajes. No actives los envíos hasta tener el número emisor habilitado, una plantilla aprobada y el consentimiento del destinatario.

```bash
npx wrangler deploy --config=wrangler.worker.jsonc
```

Solo después de completar la configuración de Meta, guarda las credenciales como secretos:

```bash
npx wrangler secret put WHATSAPP_ACCESS_TOKEN --config=wrangler.worker.jsonc
npx wrangler secret put WHATSAPP_PHONE_NUMBER_ID --config=wrangler.worker.jsonc
npx wrangler secret put WHATSAPP_RECIPIENT --config=wrangler.worker.jsonc
```

La configuración usa Graph API `v26.0`, la versión más reciente publicada por Meta al 29 de octubre de 2026. Confirma que el nombre e idioma de plantilla (`clima_sur_alerta`, `es_PE`) coinciden exactamente con la aprobada en tu cuenta. Mantén `WHATSAPP_ENABLED` en `"false"` mientras guardas los secretos; luego comprueba [el estado del Worker](https://clima-sur-alertas.dc6065895.workers.dev/health) y, solo si base, versión, plantilla y secretos aparecen configurados y el destinatario dio su consentimiento, cambia `WHATSAPP_ENABLED` a `"true"` y vuelve a desplegar. Al primer ciclo programado tras activar WhatsApp se enviarán los avisos regionales vigentes; luego solo avisos nuevos o con cambios. Los fallos del proveedor se registran y se reintentan en un ciclo posterior.

### Limitaciones y costos

El plan gratuito puede bastar para el tráfico pequeño, sujeto a las cuotas y límites vigentes de Cloudflare y Meta. En Workers Free, cada invocación tiene un límite de 10 ms de CPU; revisa los logs tras el primer ciclo y considera Workers Paid (desde US$5/mes) si se alcanza ese límite. Los mensajes de WhatsApp pueden tener costo por mensaje entregado. El dashboard usa alertas oficiales de SENAMHI; no se envían reportes COER/INDECI porque sus fuentes aún no están integradas automáticamente. Si SENAMHI o sus mapas no responden, el Worker registra el error y no trata la consulta fallida como “sin alertas”.

## Funciones y fuentes

- Condiciones actuales, humedad, radiación solar de onda corta, viento y pronósticos horarios y de tres días: [Open-Meteo](https://open-meteo.com/). Las coordenadas son representativas de cada zona; Cerro Colorado usa el punto `-16.379898, -71.557855` y solicita la celda de modelo más cercana (`cell_selection=nearest`). Las condiciones son estimaciones de modelo, no lecturas de una estación SENAMHI.
- Mosaico de precipitación: [RainViewer](https://www.rainviewer.com/), sobre el mapa base de calles de Esri, con la atribución exigida por el servicio. No se consultan los mosaicos voluntarios de OpenStreetMap directamente, para evitar su política de bloqueo de uso.
- Avisos meteorológicos oficiales de [SENAMHI](https://www.senamhi.gob.pe/?p=aviso-meteorologico&dp=arequipa): el panel consulta la lista del departamento seleccionado y contrasta cada aviso vigente con los departamentos del mapa oficial. Si SENAMHI publica un aviso vigente sin departamentos en su mapa, se muestran los avisos verificables y se informa cuántos quedaron sin cobertura comprobable, en vez de convertir el mapa vacío en un error total o afirmar que no hay avisos. SENAMHI no ofrece en estas fuentes una cobertura estructurada por provincia; por eso el panel identifica la provincia seleccionada, pero explicita que la confirmación oficial es departamental y no presenta una inferencia como filtro oficial provincial. Los reportes del COER e INDECI/COEN no se incorporan automáticamente.
- Observaciones de estación fija del aeropuerto Rodríguez Ballón: el panel consulta los informes METAR recientes de [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) para SPQU cada 15 minutos y muestra hasta 12 reportes de las últimas 24 horas. Son observaciones aeroportuarias con su hora de reporte, no estimaciones de modelo ni mediciones representativas de toda la ciudad; por ahora, la serie visible no se archiva automáticamente en D1. METAR no aporta humedad relativa ni precipitación acumulada como valores directos en esta integración; el panel no los infiere. La API de interoperabilidad de SENAMHI ofrece consulta de registros hidrometeorológicos, pero su uso programático requiere aprobación de cuenta; mientras no se habilite ese acceso no se presentan esos datos como telemetría automática del SENAMHI.
- Selector geográfico: incluye los departamentos/regiones del Perú, separa Lima Metropolitana de Lima Provincias y prioriza sus capitales y Arequipa. El buscador consulta Open-Meteo Geocoding al escribir el nombre de un distrito o localidad y limita los resultados a la región elegida; muestra el topónimo del resultado, no un campo administrativo que puede pertenecer a otra jurisdicción. El punto resultante es una referencia geográfica del servicio, no necesariamente el centroide oficial del distrito; Cerro Colorado conserva las coordenadas fijadas `-16.379898, -71.557855`.
- Imágenes satelitales GOES-19 de [NOAA STAR](https://www.star.nesdis.noaa.gov/GOES/), sector `NSA` (Sudamérica norte): GeoColor, Infrarrojo (banda 13), AirMass y Sandwich. El filtro Infrarrojo anima los ocho fotogramas recientes publicados por NOAA; su índice se consulta mediante `/api/goes/infrared-loop`. La opción CIRA abre el [visor interactivo RAMMB/CIRA](https://slider.cira.colostate.edu/) con el enlace GeoColor de GOES-19 solicitado. CIRA impide la incrustación en sitios externos (`X-Frame-Options: SAMEORIGIN`), por lo que su visor se abre en una pestaña aparte. El enlace al [visor satelital del Observatorio SENAMHI](https://observatorio.senamhi.gob.pe/investigadores/tiempo/satelite) permite contrastar el producto. Las imágenes NOAA son regionales y no están georreferenciadas a nivel de distrito: el marcador es una referencia visual aproximada. Los controles de zoom y la rueda amplían la imagen.
- El punto de referencia por defecto de Cerro Colorado es `-16.379898, -71.557855`. En una consulta de validación, Open-Meteo seleccionó la celda más cercana en `-16.414762, -71.588960`, con elevación de 2,399 m; el mapa y el marcador permanecen en las coordenadas solicitadas. El mapa base y el radar se centran allí con zoom 12.
- El filtro de radar permite cambiar el suavizado del mosaico de RainViewer o dejar solo el mapa base. RainViewer actualmente publica la paleta Universal Blue y limita el zoom nativo a 7; la interfaz no inventa otros productos de radar. La disponibilidad y cobertura local del radar dependen de los radares que suministren datos a RainViewer.
- Las alertas locales calculadas a partir del pronóstico son orientativas; no sustituyen avisos oficiales de SENAMHI o de defensa civil.
- Radiación solar, presión de superficie, pronóstico, radar y avisos se actualizan cada 15 minutos. El bucle GOES usa los fotogramas recientes disponibles y vuelve a consultarlos cada 15 minutos; las consultas de la lista NOAA pueden almacenarse en caché hasta 5 minutos. En desarrollo local, el servidor conserva cada departamento consultado de SENAMHI por hasta 10 minutos. La selección de región y localidad actualiza el pronóstico, el alcance departamental de los avisos y el centro del mapa.

Las fuentes son servicios públicos de terceros sujetos a disponibilidad, cobertura, políticas de uso y atribución propias. Se requiere conexión a internet para cargar el mapa, las fuentes y las tipografías.

## Sitio independiente de historial: `metquake.pages.dev`

El panel histórico se publica como un proyecto Pages separado de `clima-sur`. Las capturas programadas se ejecutan en el Worker `metquake-weather-collector` y se guardan en la base D1 `metquake-history`. Al desarrollar en localhost, el recolector Python conserva una copia independiente en SQLite.

### Preparar Cloudflare

1. En **Workers & Pages**, crea el proyecto Pages `metquake` conectándolo al repositorio GitHub `dc6065895/Dashboard_Clima_AQP`. Selecciona la rama de producción `metquake`, el directorio raíz del repositorio y no uses Direct Upload. Esta rama independiente evita activar el despliegue existente de `clima-sur`.
2. Configura el comando de compilación `python3 scripts/build_metquake.py` y el directorio de salida `dist-metquake`. El directorio `functions/` permanece en la raíz y contiene las Pages Functions.
3. Las configuraciones [`wrangler.metquake.jsonc`](./wrangler.metquake.jsonc) y [`wrangler.metquake-collector.jsonc`](./wrangler.metquake-collector.jsonc) comparten el binding `HISTORY_DB`. Aplica las migraciones D1:

   ```bash
   npx wrangler d1 migrations apply metquake-history --remote --config=wrangler.metquake.jsonc
   ```

4. En Pages, vincula `HISTORY_DB` con `metquake-history` en producción y Preview. Despliega el recolector y su cron horario:

   ```bash
   npx wrangler deploy --config=wrangler.metquake-collector.jsonc
   ```

   El Worker consulta una coordenada representativa por departamento (concurrencia máxima de cinco); SENAMHI devuelve la estación más cercana. No es un promedio espacial de todas las estaciones de cada región. También captura reportes METAR de NOAA para estaciones del Perú dentro del área consultada. El cron `0 * * * *` se ejecuta cada hora en UTC.

5. Crea una aplicación Cloudflare Access para proteger la ruta `https://metquake.pages.dev/api/history/write`. Configura una política que permita solo la dirección de correo de la cuenta autorizada. En las variables de entorno de Pages agrega `ACCESS_TEAM_DOMAIN` con el dominio `https://<equipo>.cloudflareaccess.com` y `ACCESS_AUD` con el Audience Tag de la aplicación. Configura ambas variables en producción y Preview.
6. Después de crear el proyecto, conecta el dominio `metquake.pages.dev` en **Custom domains** si Cloudflare no lo asigna automáticamente. Los cambios de configuración, bindings y Access requieren un nuevo despliegue para surtir efecto.

El enlace **Histórico y riesgos** de Clima Sur abre `https://metquake.pages.dev/`. No despliegues el nuevo panel sobre `clima-sur`: ambos proyectos comparten repositorio, pero usan comandos y directorios de salida distintos. Verifica que `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` y el binding `HISTORY_DB` estén definidos antes de habilitar escrituras; la API rechaza cambios si falta D1 o una sesión Access válida. El endpoint de archivo horario es de solo lectura y devuelve filas vacías antes de la primera captura exitosa.
