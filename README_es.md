# Tianlai — asistente personal todo en uno

<p align="center">
  <img src="public/logo.png" alt="Tianlai" width="120">
</p>

<p align="center">
  <strong>Un asistente personal disponible las 24 horas para hacer el trabajo</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="Licencia MIT"></a><br>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Mobile-brightgreen?style=for-the-badge" alt="Plataformas"><br>
  <img src="https://img.shields.io/badge/Electron-40-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">中文</a> · <a href="README_ja.md">日本語</a> · <a href="README_ko.md">한국어</a> · <a href="README_fr.md">Français</a> · <a href="README_ru.md">Русский</a> · Español
</p>

<p align="center">
  <a href="#vista-previa-de-la-aplicación">Ver la demostración</a> · <a href="#inicio-rápido">Ejecutar desde el código fuente</a> · <a href="https://github.com/kuan123/tianlai">Dar una estrella en GitHub</a>
</p>

---

**Tianlai** es un asistente personal todo en uno derivado del proyecto de código abierto [LobsterAI](https://github.com/netease-youdao/LobsterAI) de NetEase Youdao y mantenido por la comunidad Tianlai. Ayuda a analizar datos, crear presentaciones y vídeos, redactar documentos, buscar en la web, enviar correos y programar tareas.

Su función principal, el **modo Cowork**, ejecuta herramientas y comandos y trabaja con archivos en el equipo local o en un entorno aislado, bajo la supervisión del usuario. También puedes pedirle tareas desde el teléfono mediante Telegram, Discord, DingTalk o Feishu (Lark).

## Vista previa de la aplicación

### Modo de voz: conversación y tareas

El modo de chat mantiene la conversación; el modo de tareas ejecuta solicitudes con aprobación de herramientas. Elige el modo inicial en Ajustes de voz y cámbialo durante una llamada.

<p align="center">
  <a href="docs/res/screenshots/voice.png"><img src="docs/res/screenshots/voice.png" alt="Elige el modo de chat o de tareas en Ajustes de voz" width="800"></a><br>
  <em>Elige el modo de chat o de tareas en Ajustes de voz</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/voice-task-mode.jpg"><img src="docs/res/screenshots/voice-task-mode.jpg" alt="Entrada de voz, ejecución y progreso mostrado por el avatar en modo de tareas" width="900"></a><br>
  <em>Entrada de voz, ejecución y progreso mostrado por el avatar en modo de tareas</em>
</p>

| Entrada de voz | Transcripción de reuniones | Panel de accesos rápidos |
| :---: | :---: | :---: |
| <a href="docs/res/screenshots/voice-input.png"><img src="docs/res/screenshots/voice-input.png" alt="Entrada de voz" width="240"></a> | <a href="docs/res/screenshots/meeting.png"><img src="docs/res/screenshots/meeting.png" alt="Transcripción de reuniones" width="240"></a> | <a href="docs/res/screenshots/feature-hub.png"><img src="docs/res/screenshots/feature-hub.png" alt="Panel de accesos rápidos" width="240"></a> |

El panel se abre con Win+Alt+H de forma predeterminada; consulta el atajo activo en Ajustes.

### Asuntos y cronología

Las grabaciones de voz y las notas aparecen en la cronología. Tianlai agrupa los registros relacionados en asuntos; también se pueden añadir correos archivados. Cada asunto conserva un resumen y sus fuentes por fecha. Feishu y otras plataformas de mensajería permiten usar el asistente a distancia.

<p align="center">
  <a href="docs/res/screenshots/matters-board.jpg"><img src="docs/res/screenshots/matters-board.jpg" alt="Vista de asuntos que agrupa trabajos relacionados" width="900"></a><br>
  <em>Vista de asuntos que agrupa trabajos relacionados</em>
</p>

| Resumen del asunto | Registros de voz y correo por fecha |
| :---: | :---: |
| <a href="docs/res/screenshots/matter-summary.jpg"><img src="docs/res/screenshots/matter-summary.jpg" alt="Resumen del asunto" width="420"></a> | <a href="docs/res/screenshots/matter-fragments.jpg"><img src="docs/res/screenshots/matter-fragments.jpg" alt="Registros de voz y correo por fecha" width="420"></a> |

### Avatar virtual: escritorio y escenario

El avatar de la esquina inferior derecha narra respuestas y avances. El escenario de pantalla completa ofrece conversación por voz con subtítulos e historial.

<p align="center">
  <a href="docs/res/screenshots/avatar-speaking.png"><img src="docs/res/screenshots/avatar-speaking.png" alt="Avatar de escritorio hablando con subtítulos" width="240"></a><br>
  <em>Avatar de escritorio hablando con subtítulos</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/stage-conversation.jpg"><img src="docs/res/screenshots/stage-conversation.jpg" alt="Escenario de pantalla completa con historial y subtítulos en directo" width="900"></a><br>
  <em>Escenario de pantalla completa con historial y subtítulos en directo</em>
</p>

### Amplía ASR, TTS, VRM y BVH

Añade modelos de reconocimiento de voz, voces sin conexión, avatares y movimientos compatibles a `userData/asr/`, `userData/tts/`, `userData/vrm/` y `userData/bvh/`. Tianlai los detecta sin volver a compilar; consulta las guías de formato más abajo.

<p align="center">
  <a href="docs/res/screenshots/avatar-gallery.jpg"><img src="docs/res/screenshots/avatar-gallery.jpg" alt="Elige un avatar VRM y prueba sus movimientos" width="800"></a><br>
  <em>Elige un avatar VRM y prueba sus movimientos</em>
</p>

| Voces TTS | Motores TTS |
| :---: | :---: |
| <a href="docs/res/screenshots/tts-voices.jpg"><img src="docs/res/screenshots/tts-voices.jpg" alt="Voces TTS" width="420"></a> | <a href="docs/res/screenshots/tts-engines.jpg"><img src="docs/res/screenshots/tts-engines.jpg" alt="Motores TTS" width="420"></a> |

<p align="center">
  <a href="docs/res/screenshots/asr-models.jpg"><img src="docs/res/screenshots/asr-models.jpg" alt="Modelos ASR" width="800"></a><br>
  <em>Modelos ASR</em>
</p>

Haz clic en una imagen para verla a tamaño completo.

## Funciones principales

- **Asistente de productividad integral** — Análisis de datos, presentaciones, vídeos, documentos, búsqueda web y correo electrónico
- **Ejecución local y aislada** — Ejecuta tareas en tu equipo o en una máquina virtual Alpine Linux separada
- **Habilidades integradas** — Documentos Office, búsqueda web, automatización con Playwright, vídeos con Remotion y más
- **Python integrado en Windows** — El paquete incluye el intérprete; las dependencias de las habilidades se instalan cuando hacen falta
- **Tareas programadas** — Crea mediante una conversación o la interfaz resúmenes de noticias, limpieza de correo e informes periódicos
- **Memoria persistente** — Extrae preferencias y datos personales de las conversaciones para usarlos entre sesiones
- **Control móvil por mensajería** — Acceso remoto por Telegram, Discord, DingTalk y Feishu
- **Aprobación de permisos** — Cada invocación de una herramienta requiere autorización explícita antes de ejecutarse
- **Multiplataforma** — macOS (Intel y Apple Silicon), Windows, Linux y acceso móvil por mensajería
- **Datos locales** — Guarda el historial y la configuración en SQLite en tu dispositivo
- **Asistente de voz** — Cambia entre el modo de chat y el de tareas, dicta con un atajo, transcribe reuniones y escucha las respuestas con Piper TTS sin conexión o voces en línea configuradas
- **Asuntos y cronología** — Consulta grabaciones y notas por fecha, agrupa el material relacionado en asuntos resumidos y añade correos archivados
- **Avatar virtual** — El avatar de la esquina inferior derecha narra respuestas y avances; el escenario de pantalla completa permite conversar. VRM admite sincronización labial y movimientos BVH ampliables
- **Extensión de modelos por carpetas** — Añade modelos ASR, voces TTS, personajes VRM, movimientos y mascotas compatibles en sus carpetas; se detectan sin modificar el código

## Cómo funciona

<p align="center">
  <img src="docs/res/architecture_en.png" alt="Arquitectura" width="500">
</p>

## Ampliar los recursos de voz y avatar

Los recursos integrados están en `public/models/` dentro del código fuente. En una instalación local, coloca los recursos nuevos en la carpeta correspondiente de `userData` de Electron. Tianlai examina esas carpetas y vigila los cambios en los recursos añadidos: los modelos compatibles aparecen en Ajustes o en la lista de avatares sin recompilar la aplicación. En Windows, la ubicación predeterminada de `userData` es `%APPDATA%\Tianlai`; tiene prioridad un directorio de datos personalizado elegido en el instalador.

| Recurso | Carpeta del usuario | Archivos mínimos |
| --- | --- | --- |
| Reconocimiento de voz (ASR) | `userData/asr/<id>/` | `tokens.txt` y una estructura transducer compatible (archivos ONNX `encoder`/`decoder`/`joiner`) o CTC (`model*.onnx`); `asr.json` opcional |
| Voz Piper sin conexión (TTS) | `userData/tts/<id>/` | `*.onnx`, `tokens.txt` y `lexicon.txt` o `espeak-ng-data/`; `voice.json` opcional |
| Personaje VRM | `userData/vrm/<id>/` | `*.vrm`; `vrm.json` y `thumb.png` opcionales |
| Movimiento de personaje | `userData/bvh/<id>/` | `*.bvh`; `motion.json` opcional |
| Mascota de sprites | `userData/pets/<id>/` | `pet.json` y la hoja de sprites indicada (normalmente `spritesheet.webp`) |

Consulta las guías de formato de [ASR](public/models/asr/README.md), [TTS](public/models/tts/README.md), [VRM](public/models/vrm/README.md) y [movimientos BVH](public/models/bvh/README.md). Este mecanismo de carpetas sirve para recursos locales de voz y avatar; los LLM en la nube y los proveedores de voces en línea se configuran en Ajustes.

## Inicio rápido

### Requisitos

- **Node.js** 20.17 o posterior
- **npm**

### Instalación y desarrollo

```bash
# Clonar el repositorio
git clone https://github.com/kuan123/tianlai.git
cd tianlai

# Instalar dependencias
npm install

# Iniciar Vite y Electron con recarga automática
npm run electron:dev
```

El servidor de desarrollo usa `http://localhost:5175` de forma predeterminada. Para una instalación reproducible después de confirmar el archivo de bloqueo, usa `npm ci`. Introduce las claves API de los modelos en Ajustes. No confirmes en Git los archivos de proveedores exportados: contienen claves API cifradas. Elige una contraseña única al exportar y utiliza la misma al importar. Las versiones anteriores usaban una contraseña integrada fija; considera expuestas las claves de esas exportaciones y cámbialas.

### Compilación de producción

```bash
npm run build  # Compilación TypeScript y paquete Vite
npm run lint   # Comprobación ESLint
```

## Empaquetado y distribución

[electron-builder](https://www.electron.build/) crea instaladores para cada plataforma en `release/`.

```bash
npm run dist:mac            # macOS .dmg
npm run dist:mac:x64        # macOS Intel
npm run dist:mac:arm64      # macOS Apple Silicon
npm run dist:mac:universal  # macOS Universal
npm run dist:win            # Windows .exe NSIS
npm run dist:linux          # Linux .AppImage / .deb
```

La versión de Windows incluye un entorno Python portátil de `resources/python-win` como recurso `python-win`, de modo que el usuario no necesita instalar Python. Los paquetes Python de las habilidades no vienen preinstalados y pueden instalarse durante la ejecución. Si no se proporciona un archivo preparado, el empaquetado descarga por defecto el Python integrable oficial desde python.org. Para compilaciones sin red, proporciona un archivo local.

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE`: ruta de un archivo local (recomendado para CI/CD sin conexión)
- `LOBSTERAI_PORTABLE_PYTHON_URL`: URL de descarga del archivo
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION` / `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL` / `LOBSTERAI_WINDOWS_GET_PIP_URL`: fuentes opcionales para preparar el entorno en Windows

## Arquitectura

Tianlai separa el proceso principal y el de interfaz mediante IPC. La ventana principal utiliza aislamiento de contexto y sandbox. Algunas ventanas auxiliares antiguas aún usan integración con Node; esto se registra en la [lista de revisión para publicar el código](OPEN_SOURCE_CHECKLIST.md).

### Modelo de procesos

- **Proceso principal** (`src/main/main.ts`): ciclo de vida de las ventanas, SQLite, CoworkRunner que ejecuta Claude Agent SDK, pasarelas DingTalk/Feishu/Telegram/Discord y más de 40 controladores IPC. En la ventana principal, aislamiento de contexto y sandbox activados e integración con Node desactivada.
- **Script preload** (`src/main/preload.ts`): expone la API `window.electron` mediante `contextBridge`, incluido el espacio de nombres `cowork` para sesiones y eventos de transmisión.
- **Proceso de interfaz** (`src/renderer/`): UI y lógica de negocio con React 18, Redux Toolkit y Tailwind CSS; se comunica con el proceso principal exclusivamente por IPC.

### Estructura de directorios

```text
src/main/       # Proceso principal Electron, SQLite, Cowork, mensajería e IPC
src/renderer/   # Interfaz React, tipos, Redux, servicios y componentes
SKILLs/         # skills.config.json y habilidades integradas
```

Entre los archivos principales están `src/main/main.ts`, `preload.ts`, `sqliteStore.ts`, `coworkStore.ts`, `skillManager.ts`, `libs/coworkRunner.ts`, `libs/coworkVmRunner.ts`, `libs/coworkSandboxRuntime.ts` y `libs/coworkMemoryExtractor.ts`. La interfaz contiene `App.tsx`, `types/`, `store/slices/`, `services/` y `components/` (`cowork/`, `artifacts/`, `skills/`, `im/`, `Settings.tsx`). `SKILLs/` incluye, entre otros, `web-search/`, `docx/`, `xlsx/`, `pptx/`, `pdf/`, `remotion/` y `playwright/`.

## Sistema Cowork

Cowork es la función central de Tianlai. Basada en Claude Agent SDK, permite realizar trabajos complejos como análisis de datos, creación de documentos y búsqueda de información.

| Modo | Descripción |
| --- | --- |
| `auto` | Selección automática según el contexto |
| `local` | Ejecución directa en el equipo |
| `sandbox` | Ejecución en una VM Alpine Linux aislada |

Los eventos IPC en tiempo real son `message` (mensaje nuevo), `messageUpdate` (actualización progresiva), `permissionRequest` (solicitud de permiso), `complete` (fin) y `error` (error). El acceso a archivos, los comandos de terminal y las solicitudes de red requieren aprobación explícita en `CoworkPermissionModal`. Se admiten permisos para una sola acción o para toda la sesión.

## Sistema de habilidades

Las habilidades integradas para productividad, creación y automatización se configuran en `SKILLs/skills.config.json`.

| Habilidad | Uso |
| --- | --- |
| `web-search` | Búsqueda e investigación en la web |
| `docx` / `xlsx` / `pptx` / `pdf` | Creación y tratamiento de Word, Excel, PowerPoint y PDF |
| `remotion` | Generación de vídeo con Remotion |
| `pet-creator` | Creación de mascotas de escritorio con arte de píxeles |
| `playwright` | Automatización del navegador y pruebas |
| `canvas-design` / `frontend-design` | Pósteres, gráficos e interfaces web |
| `develop-web-game` | Prototipos de juegos web |
| `scheduled-task` / `weather` / `local-tools` | Tareas programadas, tiempo meteorológico y herramientas locales |
| `create-plan` / `skill-creator` | Planes y creación de habilidades propias |
| `imap-smtp-email` | Envío y recepción de correo |
| `seedance` / `seedream` | Generación de vídeo e imágenes con Volcengine |
| `films-search` / `music-search` | Búsqueda de películas, series, anime y música |
| `technology-news-search` | Noticias de tecnología (desactivada por defecto) |

Puedes crear habilidades propias con `skill-creator` y cargarlas en caliente.

## Tareas programadas

El Agent puede ejecutar trabajos periódicos según un calendario. Pídele, por ejemplo, «recopila noticias tecnológicas cada mañana a las 9», o configura el horario y el contenido en la pantalla de tareas programadas. Sirve para resúmenes de noticias, organización del correo, informes semanales, seguimiento de cambios en sitios web y recordatorios. Las expresiones Cron permiten intervalos por minuto, hora, día, semana y mes. Al dispararse una tarea se inicia una sesión Cowork; el resultado puede consultarse en el escritorio o llegar al teléfono por mensajería.

## Integración de mensajería — control desde el móvil

| Plataforma | Protocolo | Descripción |
| --- | --- | --- |
| DingTalk | DingTalk Stream | Bot empresarial bidireccional |
| Feishu | Lark SDK | Bot de aplicación Feishu |
| Telegram | grammY | Integración con Bot API |
| Discord | discord.js | Integración con bot de Discord |
| NetEase IM | node-nim V2 SDK | Mensajería P2P |
| NetEase Bee | node-nim V2 SDK | Asistente digital personal |

Configura el Token/Secret de cada plataforma en Ajustes. Después podrás enviar instrucciones desde el teléfono, ejecutarlas en el equipo y recibir el resultado.

## Memoria persistente

El sistema de memoria conserva datos personales y preferencias entre sesiones. **Extrae automáticamente** de las conversaciones el nombre, la profesión, el idioma, el formato, el estilo y las herramientas utilizadas. También admite **peticiones explícitas** como «recuerda que prefiero Markdown» y la **gestión manual** de entradas desde Ajustes. Tras cada turno, las entradas se deduplican y combinan antes de incluirse en el contexto del Agent en sesiones posteriores.

| Tipo de extracción | Ejemplo | Confianza |
| --- | --- | --- |
| Perfil personal | Nombre, profesión | Alta |
| Pertenencias y entorno | Mascota, MacBook | Alta |
| Preferencias personales | Estilo conciso, respuestas en inglés | Media-alta |
| Preferencias del asistente | Sin emojis, código en TypeScript | Media-alta |
| Peticiones explícitas | «Recuerda esto» | Máxima |

| Ajuste | Descripción | Valor predeterminado |
| --- | --- | --- |
| Memoria | Activar o desactivar | Activada |
| Captura automática | Extraer recuerdos de las conversaciones | Activada |
| Rigor de captura | Estricto / estándar / relajado | Estándar |
| Máximo de entradas incluidas | De 1 a 60 por sesión | 12 |

## Almacenamiento de datos

Todos los datos se guardan localmente en la base SQLite `tianlai.sqlite` dentro del directorio de datos del usuario. Las tablas son `kv` (configuración), `cowork_config` (directorio de trabajo, prompt de sistema y modo), `cowork_sessions` (metadatos), `cowork_messages` (historial) y `scheduled_tasks` (definiciones de tareas).

## Modelo de seguridad

- **Aislamiento de procesos** — Aislamiento de contexto activo e integración con Node desactivada en la ventana principal
- **Aprobación de permisos** — Se requiere autorización para las llamadas a herramientas
- **Ejecución aislada** — VM Alpine Linux opcional
- **Seguridad del contenido** — Sandbox HTML, DOMPurify y modo estricto de Mermaid
- **Límites del espacio de trabajo** — Operaciones de archivos restringidas al directorio de trabajo indicado
- **Validación IPC** — Comprobación de tipos en llamadas entre procesos

## Tecnologías

Electron 40, React 18, TypeScript, Vite 5, Tailwind CSS 3, Redux Toolkit, Claude Agent SDK (Anthropic), sql.js, react-markdown, remark-gfm, rehype-katex, Mermaid y DOMPurify. La mensajería utiliza dingtalk-stream, @larksuiteoapi/node-sdk, grammY y discord.js.

## Configuración

Los ajustes de la aplicación se almacenan en la tabla SQLite `kv` y se modifican desde Ajustes. La configuración de Cowork incluye el directorio de trabajo del Agent, un prompt de sistema para personalizar su comportamiento y el modo de ejecución (`auto` / `local` / `sandbox`). Actualmente la interfaz de la aplicación admite inglés y chino; se cambian en Ajustes. Esta traducción del README no añade un idioma a la interfaz.

## Reglas de desarrollo

- TypeScript en modo estricto, componentes funcionales React y Hooks
- Sangría de 2 espacios, comillas simples y punto y coma
- Componentes en `PascalCase`, funciones y variables en `camelCase`, slices de Redux terminados en `*Slice.ts`
- Preferir Tailwind CSS frente a CSS personalizado
- Mensajes de commit con formato `type: short imperative summary` (por ejemplo, `feat: add artifact toolbar`)

## Colaborar

1. Crea un fork del repositorio.
2. Crea una rama: `git checkout -b feature/your-feature`.
3. Confirma los cambios: `git commit -m 'feat: add something'`.
4. Sube la rama: `git push origin feature/your-feature`.
5. Abre una Pull Request.

Incluye un resumen, la incidencia relacionada si existe, capturas para los cambios de interfaz y notas sobre los cambios específicos de Electron (IPC, almacenamiento, ventanas).

## Licencias de los modelos

La licencia MIT cubre **únicamente el código fuente** de este repositorio. Los modelos y voces incluidos en `public/models/` siguen las condiciones de sus respectivos autores.

| Recurso | Ubicación | Condiciones |
| --- | --- | --- |
| Voz Piper TTS `zh_CN-xiao_ya-medium` | `public/models/tts/vits-piper-zh_CN-xiao_ya-medium/` | Entrenada con DataBaker BZNSYP; **solo uso no comercial**. Consulta `MODEL_CARD` en esa carpeta |
| Modelos sherpa-onnx ASR (`zipformer-wenetspeech`, `zipformer-small-ctc-zh`) | `public/models/asr/` | [WenetSpeech](https://github.com/wenet-e2e/WenetSpeech) indica condiciones separadas para el conjunto de datos. Aún deben verificarse los derechos de los archivos de pesos y su redistribución |
| Codificador GE2E de verificación de hablante | `public/models/voiceprint/ge2e.onnx` | Exportado de pesos preentrenados del proyecto MIT [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning); herramientas en `docs/ge2e-onnx/` |

Si vas a redistribuir estos recursos o usarlos comercialmente, revisa las condiciones de los conjuntos de datos y obtén las licencias necesarias. Antes de publicar un fork o una versión, ejecuta `npm run check:oss` y revisa la [lista de comprobación para la publicación](OPEN_SOURCE_CHECKLIST.md). El comprobador no puede determinar los derechos de los modelos incluidos, ilustraciones de personajes, tipografías ni el historial anterior de Git.

## Licencia

[Licencia MIT](LICENSE)

## Star History

[![GitHub Stars](https://img.shields.io/github/stars/kuan123/tianlai?style=social)](https://github.com/kuan123/tianlai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=kuan123/tianlai&type=Date)](https://www.star-history.com/#kuan123/tianlai&Date)

---

Derivado de LobsterAI de NetEase Youdao (MIT). Mantenido por la comunidad Tianlai y sus colaboradores.
