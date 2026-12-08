# Tianlai — универсальный персональный агент-помощник

<p align="center">
  <img src="public/logo.png" alt="Tianlai" width="120">
</p>

<p align="center">
  <strong>Персональный агент-помощник, который выполняет задачи круглосуточно</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="Лицензия MIT"></a><br>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Mobile-brightgreen?style=for-the-badge" alt="Платформы"><br>
  <img src="https://img.shields.io/badge/Electron-40-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">中文</a> · <a href="README_ja.md">日本語</a> · <a href="README_ko.md">한국어</a> · <a href="README_fr.md">Français</a> · Русский · <a href="README_es.md">Español</a>
</p>

<p align="center">
  <a href="#как-выглядит-приложение">Посмотреть демонстрацию</a> · <a href="#быстрый-старт">Запустить из исходного кода</a> · <a href="https://github.com/kuan123/tianlai">Поставить звезду на GitHub</a>
</p>

---

**Tianlai** — универсальный персональный агент-помощник на основе открытого проекта [LobsterAI](https://github.com/netease-youdao/LobsterAI) компании NetEase Youdao. Проект поддерживает сообщество Tianlai. Агент помогает анализировать данные, готовить презентации и видео, писать документы, искать информацию в интернете, отправлять письма и планировать задачи.

В основе приложения — **режим Cowork**. Под контролем пользователя он запускает инструменты и команды, работает с файлами локально или в изолированной среде. Через Telegram, Discord, DingTalk или Feishu (Lark) можно поручать ему работу с телефона.

## Как выглядит приложение

### Голосовой режим: общение и задачи

Режим чата поддерживает диалог, а режим задач выполняет поручения с подтверждением доступа к инструментам. Режим по умолчанию выбирается в настройках голоса; переключаться можно и во время разговора.

<p align="center">
  <a href="docs/res/screenshots/voice.png"><img src="docs/res/screenshots/voice.png" alt="Выбор режима чата или задач в настройках голоса" width="800"></a><br>
  <em>Выбор режима чата или задач в настройках голоса</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/voice-task-mode.jpg"><img src="docs/res/screenshots/voice-task-mode.jpg" alt="Голосовой ввод, выполнение задачи и ход работы у настольного аватара" width="900"></a><br>
  <em>Голосовой ввод, выполнение задачи и ход работы у настольного аватара</em>
</p>

| Голосовой ввод | Расшифровка встречи | Панель быстрых действий |
| :---: | :---: | :---: |
| <a href="docs/res/screenshots/voice-input.png"><img src="docs/res/screenshots/voice-input.png" alt="Голосовой ввод" width="240"></a> | <a href="docs/res/screenshots/meeting.png"><img src="docs/res/screenshots/meeting.png" alt="Расшифровка встречи" width="240"></a> | <a href="docs/res/screenshots/feature-hub.png"><img src="docs/res/screenshots/feature-hub.png" alt="Панель быстрых действий" width="240"></a> |

Панель быстрых действий по умолчанию открывается через Win+Alt+H; действующее сочетание указано в настройках.

### Темы и хронология

Голосовые записи и заметки появляются в хронологии. Связанные записи объединяются в темы; архивные письма также можно добавить к теме. Для каждой темы сохраняются сводка и источники по времени. Feishu и другие мессенджеры дают удалённый доступ к помощнику.

<p align="center">
  <a href="docs/res/screenshots/matters-board.jpg"><img src="docs/res/screenshots/matters-board.jpg" alt="Обзор тем, объединяющих связанные дела" width="900"></a><br>
  <em>Обзор тем, объединяющих связанные дела</em>
</p>

| Сводка по теме | Голосовые записи и письма по времени |
| :---: | :---: |
| <a href="docs/res/screenshots/matter-summary.jpg"><img src="docs/res/screenshots/matter-summary.jpg" alt="Сводка по теме" width="420"></a> | <a href="docs/res/screenshots/matter-fragments.jpg"><img src="docs/res/screenshots/matter-fragments.jpg" alt="Голосовые записи и письма по времени" width="420"></a> |

### Виртуальный аватар: на рабочем столе и сцене

Аватар в правом нижнем углу озвучивает ответы и ход задачи. На полноэкранной сцене можно общаться голосом с субтитрами и историей диалога.

<p align="center">
  <a href="docs/res/screenshots/avatar-speaking.png"><img src="docs/res/screenshots/avatar-speaking.png" alt="Настольный аватар говорит с субтитрами" width="240"></a><br>
  <em>Настольный аватар говорит с субтитрами</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/stage-conversation.jpg"><img src="docs/res/screenshots/stage-conversation.jpg" alt="Полноэкранная сцена с историей диалога и субтитрами" width="900"></a><br>
  <em>Полноэкранная сцена с историей диалога и субтитрами</em>
</p>

### Расширение ASR, TTS, VRM и BVH

Добавьте совместимые модели распознавания речи, локальные голоса, аватары и движения в `userData/asr/`, `userData/tts/`, `userData/vrm/` и `userData/bvh/`. Tianlai обнаружит их без пересборки; форматы описаны ниже.

<p align="center">
  <a href="docs/res/screenshots/avatar-gallery.jpg"><img src="docs/res/screenshots/avatar-gallery.jpg" alt="Выбор аватара VRM и просмотр движений" width="800"></a><br>
  <em>Выбор аватара VRM и просмотр движений</em>
</p>

| Голоса TTS | Движки TTS |
| :---: | :---: |
| <a href="docs/res/screenshots/tts-voices.jpg"><img src="docs/res/screenshots/tts-voices.jpg" alt="Голоса TTS" width="420"></a> | <a href="docs/res/screenshots/tts-engines.jpg"><img src="docs/res/screenshots/tts-engines.jpg" alt="Движки TTS" width="420"></a> |

<p align="center">
  <a href="docs/res/screenshots/asr-models.jpg"><img src="docs/res/screenshots/asr-models.jpg" alt="Модели ASR" width="800"></a><br>
  <em>Модели ASR</em>
</p>

Нажмите на изображение, чтобы открыть его в полном размере.

## Основные возможности

- **Помощник для повседневной работы** — Анализ данных, презентации, видео, документы, поиск в интернете и электронная почта
- **Локальное и изолированное выполнение** — Работа на вашем компьютере или в отдельной среде Alpine Linux
- **Встроенные навыки** — Создание документов Office, поиск, автоматизация с Playwright, видео с Remotion и другое
- **Python в пакете для Windows** — Интерпретатор входит в установщик; зависимости навыков устанавливаются по запросу
- **Задачи по расписанию** — Настраивайте в диалоге или интерфейсе сводки новостей, разбор почты и регулярные отчёты
- **Постоянная память** — Предпочтения и сведения о пользователе извлекаются из диалогов и используются в следующих сеансах
- **Управление с телефона через мессенджеры** — Telegram, Discord, DingTalk и Feishu
- **Подтверждение действий** — Для каждого вызова инструмента требуется явное разрешение пользователя
- **Несколько платформ** — macOS (Intel и Apple Silicon), Windows, Linux; мобильный доступ через мессенджеры
- **Локальное хранение** — История переписки и настройки хранятся на устройстве в SQLite
- **Голосовой помощник** — Переключайтесь между режимами чата и задач, используйте голосовой ввод и расшифровку встреч, слушайте ответы через локальный Piper TTS или настроенные сетевые голоса
- **Темы и хронология** — Просматривайте голосовые записи и заметки по времени, объединяйте связанные материалы в темы со сводками и добавляйте архивные письма
- **Виртуальный аватар** — Аватар в правом нижнем углу озвучивает ответы и ход задачи; на полноэкранной сцене можно общаться. VRM поддерживает синхронизацию губ и расширяемые движения BVH
- **Расширение моделей через папки** — Поддерживаемые модели ASR, голоса TTS, VRM-персонажи, движения и питомцы обнаруживаются в своих папках без изменения кода

## Как это работает

<p align="center">
  <img src="docs/res/architecture_en.png" alt="Архитектура" width="500">
</p>

## Расширение голосовых ресурсов и аватаров

Встроенные ресурсы находятся в `public/models/` исходного дерева. В установленном приложении новые ресурсы нужно размещать в соответствующей папке каталога Electron `userData`. Tianlai сканирует эти папки и следит за добавленными ресурсами: поддерживаемые модели появляются в настройках или списке аватаров без повторной сборки. В Windows каталог `userData` по умолчанию — `%APPDATA%\Tianlai`; путь, выбранный при установке, имеет приоритет.

| Ресурс | Папка пользователя | Необходимые файлы |
| --- | --- | --- |
| Распознавание речи (ASR) | `userData/asr/<id>/` | `tokens.txt` и поддерживаемая схема transducer (файлы ONNX `encoder`/`decoder`/`joiner`) или CTC (`model*.onnx`); `asr.json` необязателен |
| Автономный голос Piper (TTS) | `userData/tts/<id>/` | `*.onnx`, `tokens.txt`, а также `lexicon.txt` или `espeak-ng-data/`; `voice.json` необязателен |
| VRM-персонаж | `userData/vrm/<id>/` | `*.vrm`; `vrm.json` и `thumb.png` необязательны |
| Движение персонажа | `userData/bvh/<id>/` | `*.bvh`; `motion.json` необязателен |
| Спрайтовый питомец | `userData/pets/<id>/` | `pet.json` и указанный в нём лист спрайтов (обычно `spritesheet.webp`) |

Описание форматов: [ASR](public/models/asr/README.md), [TTS](public/models/tts/README.md), [VRM](public/models/vrm/README.md) и [движения BVH](public/models/bvh/README.md). Папки предназначены для локальных голосовых и визуальных ресурсов; облачные LLM и сетевые поставщики голосов настраиваются в приложении.

## Быстрый старт

### Требования

- **Node.js** версии 20.17 или новее
- **npm**

### Установка и разработка

```bash
# Клонировать репозиторий
git clone https://github.com/kuan123/tianlai.git
cd tianlai

# Установить зависимости
npm install

# Запустить Vite и Electron с горячей перезагрузкой
npm run electron:dev
```

Адрес сервера разработки по умолчанию — `http://localhost:5175`. Для воспроизводимой установки после фиксации файла блокировки используйте `npm ci`. Ключи API моделей вводятся в настройках. Не добавляйте в репозиторий экспортированные файлы поставщиков: они содержат зашифрованные ключи API. При экспорте задайте уникальный пароль и используйте его при импорте. В старых версиях применялся фиксированный встроенный пароль; считайте ключи из таких файлов раскрытыми и замените их.

### Сборка для выпуска

```bash
npm run build  # Компиляция TypeScript и сборка Vite
npm run lint   # Проверка ESLint
```

## Упаковка и распространение

[electron-builder](https://www.electron.build/) создаёт установочные пакеты для разных платформ в каталоге `release/`.

```bash
npm run dist:mac            # macOS .dmg
npm run dist:mac:x64        # macOS Intel
npm run dist:mac:arm64      # macOS Apple Silicon
npm run dist:mac:universal  # macOS Universal
npm run dist:win            # Windows .exe NSIS
npm run dist:linux          # Linux .AppImage / .deb
```

Сборка для Windows включает переносимую среду Python из `resources/python-win` как ресурс `python-win`, поэтому пользователю не нужно устанавливать Python. Пакеты Python для навыков не предустановлены и могут устанавливаться по мере необходимости. Если готовый архив не указан, при упаковке загружается официальная встраиваемая среда Python с python.org. Для сборки без сети задайте архив явно.

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE` — путь к локальному архиву (рекомендуется для автономной CI/CD)
- `LOBSTERAI_PORTABLE_PYTHON_URL` — адрес загрузки архива
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION` / `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL` / `LOBSTERAI_WINDOWS_GET_PIP_URL` — необязательные источники для подготовки среды в Windows

## Архитектура

Основной процесс и процесс интерфейса Tianlai взаимодействуют через IPC. Для главного окна включены изоляция контекста и песочница. В некоторых старых служебных окнах всё ещё используется интеграция Node; это отмечено в [контрольном списке публикации](OPEN_SOURCE_CHECKLIST.md).

### Модель процессов

- **Основной процесс** (`src/main/main.ts`): жизненный цикл окон, SQLite, CoworkRunner на основе Claude Agent SDK, шлюзы DingTalk/Feishu/Telegram/Discord и более 40 обработчиков IPC. В главном окне включены изоляция контекста и песочница, интеграция Node отключена.
- **Скрипт preload** (`src/main/preload.ts`): предоставляет API `window.electron` через `contextBridge`, включая пространство имён `cowork` для управления сеансами и потоковыми событиями.
- **Процесс интерфейса** (`src/renderer/`): интерфейс и бизнес-логика на React 18, Redux Toolkit и Tailwind CSS; связь с основным процессом только через IPC.

### Структура каталогов

```text
src/main/       # Основной процесс Electron, SQLite, Cowork, мессенджеры, IPC
src/renderer/   # Интерфейс React, типы, Redux, сервисы и компоненты
SKILLs/         # skills.config.json и встроенные навыки
```

Основные файлы: `src/main/main.ts`, `preload.ts`, `sqliteStore.ts`, `coworkStore.ts`, `skillManager.ts`, `libs/coworkRunner.ts`, `libs/coworkVmRunner.ts`, `libs/coworkSandboxRuntime.ts`, `libs/coworkMemoryExtractor.ts`. В интерфейсе находятся `App.tsx`, `types/`, `store/slices/`, `services/`, `components/` (`cowork/`, `artifacts/`, `skills/`, `im/`, `Settings.tsx`). В `SKILLs/` есть `web-search/`, `docx/`, `xlsx/`, `pptx/`, `pdf/`, `remotion/`, `playwright/` и другие навыки.

## Система Cowork

Cowork — центральная функция Tianlai на основе Claude Agent SDK. Она позволяет выполнять сложные задачи: анализ данных, создание документов и поиск информации.

| Режим | Описание |
| --- | --- |
| `auto` | Автоматический выбор по ситуации |
| `local` | Непосредственное выполнение на компьютере |
| `sandbox` | Выполнение в изолированной VM Alpine Linux |

Для двусторонней связи в реальном времени используются события IPC: `message` (новое сообщение), `messageUpdate` (потоковое обновление), `permissionRequest` (запрос разрешения), `complete` (завершение) и `error` (ошибка). Действия с файлами, команды терминала и сетевые запросы требуют явного подтверждения в `CoworkPermissionModal`. Можно разрешить одно действие или действия в рамках всего сеанса.

## Система навыков

Встроенные навыки для работы, творчества и автоматизации настраиваются в `SKILLs/skills.config.json`.

| Навык | Назначение |
| --- | --- |
| `web-search` | Поиск и изучение информации в интернете |
| `docx` / `xlsx` / `pptx` / `pdf` | Создание и обработка Word, Excel, PowerPoint и PDF |
| `remotion` | Генерация видео с Remotion |
| `pet-creator` | Создание пиксельных питомцев для рабочего стола |
| `playwright` | Автоматизация браузера и тестирование |
| `canvas-design` / `frontend-design` | Плакаты, графики и интерфейсы |
| `develop-web-game` | Прототипы веб-игр |
| `scheduled-task` / `weather` / `local-tools` | Задачи по расписанию, погода и локальные инструменты |
| `create-plan` / `skill-creator` | Планирование и создание собственных навыков |
| `imap-smtp-email` | Отправка и получение писем |
| `seedance` / `seedream` | Генерация видео и изображений с Volcengine |
| `films-search` / `music-search` | Поиск фильмов, сериалов, аниме и музыки |
| `technology-news-search` | Новости технологий (по умолчанию отключён) |

С помощью `skill-creator` можно создать собственный навык и загрузить его без перезапуска.

## Задачи по расписанию

Агент может регулярно выполнять задачи по заданному графику. Попросите в диалоге «каждое утро в 9 собирать новости технологий» или настройте время и содержание в интерфейсе. Примеры: сводки новостей, разбор почты, еженедельные отчёты, отслеживание изменений на сайтах и напоминания. Выражения Cron поддерживают интервалы в минутах, часах, днях, неделях и месяцах. Запуск создаёт сеанс Cowork; результаты доступны в приложении или на телефоне через мессенджер.

## Интеграция с мессенджерами — управление с телефона

| Платформа | Протокол | Описание |
| --- | --- | --- |
| DingTalk | DingTalk Stream | Двусторонний корпоративный бот |
| Feishu | Lark SDK | Бот приложения Feishu |
| Telegram | grammY | Интеграция с Bot API |
| Discord | discord.js | Интеграция с ботом Discord |
| NetEase IM | node-nim V2 SDK | Сообщения P2P |
| NetEase Bee | node-nim V2 SDK | Персональный цифровой помощник |

Укажите Token/Secret нужной платформы в настройках. После этого можно отправлять указания с телефона и получать результаты работы, выполненной на компьютере.

## Постоянная память

Память хранит сведения о вас и ваши предпочтения между сеансами. Система **автоматически извлекает** из диалогов имя, профессию, язык, формат, стиль и используемые инструменты. **Прямая просьба** вроде «запомни, что я предпочитаю Markdown» имеет более высокий приоритет; записи также можно **добавить, изменить или удалить вручную** в настройках. После каждого хода записи объединяются без дубликатов и добавляются в контекст агента при следующих сеансах.

| Тип извлечения | Пример | Уверенность |
| --- | --- | --- |
| Профиль | Имя, профессия | Высокая |
| Имущество и среда | Питомец, MacBook | Высокая |
| Личные предпочтения | Краткий стиль, ответы на английском | Средняя или высокая |
| Предпочтения к ответам агента | Без эмодзи, код на TypeScript | Средняя или высокая |
| Прямой запрос | «Запомни это» | Наивысшая |

| Настройка | Описание | По умолчанию |
| --- | --- | --- |
| Память | Включить или отключить | Включена |
| Автоматическое сохранение | Извлечение из диалогов | Включено |
| Строгость | Строгая / стандартная / мягкая | Стандартная |
| Максимум добавляемых записей | От 1 до 60 за сеанс | 12 |

## Хранение данных

Все данные находятся в локальной базе SQLite `tianlai.sqlite` в каталоге данных пользователя. Таблицы: `kv` (настройки приложения), `cowork_config` (рабочий каталог, системный запрос, режим), `cowork_sessions` (метаданные сеансов), `cowork_messages` (история сообщений) и `scheduled_tasks` (задачи по расписанию).

## Модель безопасности

- **Изоляция процессов** — В главном окне включена изоляция контекста и отключена интеграция Node
- **Подтверждение действий** — Вызовы инструментов требуют разрешения пользователя
- **Изолированное выполнение** — Возможность использовать VM Alpine Linux
- **Защита содержимого** — Песочница HTML, DOMPurify и строгий режим Mermaid
- **Границы рабочей области** — Операции с файлами ограничены выбранным рабочим каталогом
- **Проверка IPC** — Проверка типов межпроцессных вызовов

## Технологии

Electron 40, React 18, TypeScript, Vite 5, Tailwind CSS 3, Redux Toolkit, Claude Agent SDK (Anthropic), sql.js, react-markdown, remark-gfm, rehype-katex, Mermaid и DOMPurify. Для мессенджеров используются dingtalk-stream, @larksuiteoapi/node-sdk, grammY и discord.js.

## Настройка

Настройки приложения хранятся в таблице SQLite `kv` и меняются через интерфейс. Параметры Cowork: рабочий каталог агента, системный запрос для настройки поведения и режим (`auto` / `local` / `sandbox`). Интерфейс приложения сейчас поддерживает английский и китайский языки; переключение находится в настройках. Перевод этого README не добавляет язык интерфейса.

## Рекомендации по разработке

- Строгий режим TypeScript, функциональные компоненты React и Hooks
- Отступ в 2 пробела, одинарные кавычки, точки с запятой
- Компоненты в `PascalCase`, функции и переменные в `camelCase`, срезы Redux с суффиксом `*Slice.ts`
- Предпочитайте Tailwind CSS пользовательским стилям CSS
- Сообщения коммитов в формате `type: short imperative summary` (например, `feat: add artifact toolbar`)

## Участие в проекте

1. Сделайте форк репозитория.
2. Создайте ветку: `git checkout -b feature/your-feature`.
3. Создайте коммит: `git commit -m 'feat: add something'`.
4. Отправьте ветку: `git push origin feature/your-feature`.
5. Откройте Pull Request.

Опишите изменения, добавьте ссылку на задачу при наличии, снимки экрана для изменений интерфейса и сведения об изменениях поведения Electron (IPC, хранение, окна).

## Лицензии моделей

Лицензия MIT распространяется **только на исходный код** этого репозитория. Для моделей и голосовых ресурсов в `public/models/` действуют собственные условия правообладателей.

| Ресурс | Расположение | Условия |
| --- | --- | --- |
| Голос Piper TTS `zh_CN-xiao_ya-medium` | `public/models/tts/vits-piper-zh_CN-xiao_ya-medium/` | Обучен на DataBaker BZNSYP; **только некоммерческое использование**. См. `MODEL_CARD` в папке |
| Модели sherpa-onnx ASR (`zipformer-wenetspeech`, `zipformer-small-ctc-zh`) | `public/models/asr/` | Проект [WenetSpeech](https://github.com/wenet-e2e/WenetSpeech) указывает отдельные условия набора данных. Права на файлы весов и их распространение ещё нужно проверить |
| Энкодер проверки говорящего GE2E | `public/models/voiceprint/ge2e.onnx` | Экспортирован из предварительно обученных весов проекта MIT [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning); инструменты в `docs/ge2e-onnx/` |

Перед распространением этих ресурсов или коммерческим использованием изучите условия наборов данных и получите необходимые разрешения. Перед публикацией форка или версии выполните `npm run check:oss` и изучите [контрольный список публикации](OPEN_SOURCE_CHECKLIST.md). Проверка не может установить права на вложенные модели, изображения персонажей, шрифты или прежнюю историю Git.

## Лицензия

[Лицензия MIT](LICENSE)

## Star History

[![GitHub Stars](https://img.shields.io/github/stars/kuan123/tianlai?style=social)](https://github.com/kuan123/tianlai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=kuan123/tianlai&type=Date)](https://www.star-history.com/#kuan123/tianlai&Date)

---

Основан на LobsterAI от NetEase Youdao (MIT). Поддерживается сообществом Tianlai и участниками проекта.
