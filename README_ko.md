# Tianlai — 올인원 개인 비서 Agent

<p align="center">
  <img src="public/logo.png" alt="Tianlai" width="120">
</p>

<p align="center">
  <strong>언제든 작업을 처리하는 24시간 개인 비서 Agent</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="MIT License"></a><br>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Mobile-brightgreen?style=for-the-badge" alt="Platform"><br>
  <img src="https://img.shields.io/badge/Electron-40-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">中文</a> · <a href="README_ja.md">日本語</a> · 한국어 · <a href="README_fr.md">Français</a> · <a href="README_ru.md">Русский</a> · <a href="README_es.md">Español</a>
</p>

<p align="center">
  <a href="#앱-미리보기">기능 미리보기</a> · <a href="#빠른-시작">소스에서 실행</a> · <a href="https://github.com/kuan123/tianlai">GitHub에서 스타 누르기</a>
</p>

---

**Tianlai**는 NetEase Youdao가 오픈소스로 공개한 [LobsterAI](https://github.com/netease-youdao/LobsterAI)를 기반으로 Tianlai 커뮤니티가 관리하는 개인 비서 Agent입니다. 데이터 분석, 프레젠테이션 및 동영상 제작, 문서 작성, 웹 검색, 이메일 전송, 작업 예약 등 일상적인 업무를 처리합니다.

핵심인 **Cowork 모드**는 사용자의 감독 아래 로컬 또는 격리된 환경에서 도구 실행, 파일 조작, 명령 실행을 수행합니다. Telegram, Discord, DingTalk, Feishu(Lark)를 통해 휴대전화에서도 Agent에게 작업을 요청할 수 있습니다.

## 앱 미리보기

### 음성 모드: 대화와 작업

채팅 모드는 대화를 이어가고, 작업 모드는 권한 확인 후 도구를 사용해 요청을 수행합니다. 음성 설정에서 기본 모드를 고르고 통화 중에도 전환할 수 있습니다.

<p align="center">
  <a href="docs/res/screenshots/voice.png"><img src="docs/res/screenshots/voice.png" alt="음성 설정에서 채팅 모드 또는 작업 모드 선택" width="800"></a><br>
  <em>음성 설정에서 채팅 모드 또는 작업 모드 선택</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/voice-task-mode.jpg"><img src="docs/res/screenshots/voice-task-mode.jpg" alt="작업 모드의 음성 입력, 실행 상태, 데스크톱 아바타의 진행 안내" width="900"></a><br>
  <em>작업 모드의 음성 입력, 실행 상태, 데스크톱 아바타의 진행 안내</em>
</p>

| 음성 입력 | 회의 기록 | 단축 기능 패널 |
| :---: | :---: | :---: |
| <a href="docs/res/screenshots/voice-input.png"><img src="docs/res/screenshots/voice-input.png" alt="음성 입력" width="240"></a> | <a href="docs/res/screenshots/meeting.png"><img src="docs/res/screenshots/meeting.png" alt="회의 기록" width="240"></a> | <a href="docs/res/screenshots/feature-hub.png"><img src="docs/res/screenshots/feature-hub.png" alt="단축 기능 패널" width="240"></a> |

단축 기능 패널의 기본 단축키는 Win+Alt+H이며 실제 설정은 앱에서 확인할 수 있습니다.

### 사항과 타임라인

음성 기록과 메모는 타임라인에 나타납니다. 관련 기록은 사항으로 묶이고 보관한 이메일도 추가할 수 있습니다. 각 사항에는 요약과 시간순 원본 기록이 남습니다. Feishu 등의 IM에서는 도우미를 원격으로 사용할 수 있습니다.

<p align="center">
  <a href="docs/res/screenshots/matters-board.jpg"><img src="docs/res/screenshots/matters-board.jpg" alt="관련 업무를 모아 보는 사항 목록" width="900"></a><br>
  <em>관련 업무를 모아 보는 사항 목록</em>
</p>

| 사항 요약 | 시간순 음성 및 이메일 기록 |
| :---: | :---: |
| <a href="docs/res/screenshots/matter-summary.jpg"><img src="docs/res/screenshots/matter-summary.jpg" alt="사항 요약" width="420"></a> | <a href="docs/res/screenshots/matter-fragments.jpg"><img src="docs/res/screenshots/matter-fragments.jpg" alt="시간순 음성 및 이메일 기록" width="420"></a> |

### 가상 아바타: 데스크톱과 무대

오른쪽 아래 아바타가 답변과 작업 진행 상황을 읽어 줍니다. 전체 화면 무대에서는 자막과 대화 기록을 보며 음성으로 대화할 수 있습니다.

<p align="center">
  <a href="docs/res/screenshots/avatar-speaking.png"><img src="docs/res/screenshots/avatar-speaking.png" alt="데스크톱 아바타의 음성 안내와 자막" width="240"></a><br>
  <em>데스크톱 아바타의 음성 안내와 자막</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/stage-conversation.jpg"><img src="docs/res/screenshots/stage-conversation.jpg" alt="대화 기록과 실시간 자막이 있는 전체 화면 무대" width="900"></a><br>
  <em>대화 기록과 실시간 자막이 있는 전체 화면 무대</em>
</p>

### ASR, TTS, VRM, BVH 확장

지원되는 음성 인식 모델, 오프라인 음색, 아바타, 동작을 각각 `userData/asr/`, `userData/tts/`, `userData/vrm/`, `userData/bvh/`에 넣으면 다시 빌드하지 않고 사용할 수 있습니다. 형식은 아래 안내를 참고하세요.

<p align="center">
  <a href="docs/res/screenshots/avatar-gallery.jpg"><img src="docs/res/screenshots/avatar-gallery.jpg" alt="VRM 아바타 선택과 동작 미리보기" width="800"></a><br>
  <em>VRM 아바타 선택과 동작 미리보기</em>
</p>

| TTS 음색 | TTS 엔진 |
| :---: | :---: |
| <a href="docs/res/screenshots/tts-voices.jpg"><img src="docs/res/screenshots/tts-voices.jpg" alt="TTS 음색" width="420"></a> | <a href="docs/res/screenshots/tts-engines.jpg"><img src="docs/res/screenshots/tts-engines.jpg" alt="TTS 엔진" width="420"></a> |

<p align="center">
  <a href="docs/res/screenshots/asr-models.jpg"><img src="docs/res/screenshots/asr-models.jpg" alt="ASR 모델" width="800"></a><br>
  <em>ASR 모델</em>
</p>

이미지를 클릭하면 원본 크기로 볼 수 있습니다.

## 주요 기능

- **종합 생산성 도우미** — 데이터 분석, PPT, 동영상, 문서, 웹 검색, 이메일 등 다양한 업무 지원
- **로컬 및 샌드박스 실행** — 내 컴퓨터 또는 격리된 Alpine Linux 환경에서 작업 실행
- **내장 스킬** — Office 문서 생성, 웹 검색, Playwright 자동화, Remotion 동영상 생성 등
- **Windows용 Python 런타임** — Windows 패키지에 Python 인터프리터를 포함하고 스킬 의존성은 필요할 때 설치
- **예약 작업** — 대화나 GUI로 뉴스 요약, 받은편지함 정리, 정기 보고서 등을 예약
- **지속 메모리** — 대화에서 취향과 개인 정보를 추출하고 세션 간에 활용
- **IM을 통한 모바일 제어** — Telegram, Discord, DingTalk, Feishu에서 원격으로 Agent 조작
- **권한 확인** — 모든 도구 호출은 실행 전에 사용자의 명시적 승인이 필요
- **크로스 플랫폼** — macOS(Intel/Apple Silicon), Windows, Linux 및 IM을 통한 모바일 접근
- **로컬 데이터** — 채팅 기록과 설정을 기기의 SQLite에 저장
- **음성 비서** — 채팅 모드와 작업 모드를 전환하고, 단축키 음성 입력과 회의 전사를 사용하며, 오프라인 Piper TTS 또는 설정한 온라인 음성으로 답변을 듣기
- **사항과 타임라인** — 음성 기록과 메모를 시간순으로 보고 관련 내용을 요약된 사항으로 묶으며 보관한 이메일도 추가
- **가상 아바타** — 오른쪽 아래에서 답변과 작업 진행을 읽어 주고 전체 화면 무대에서도 대화 가능. VRM 립싱크와 확장 가능한 BVH 동작 지원
- **폴더 기반 모델 확장** — 지원되는 ASR 모델, TTS 음성, VRM 캐릭터, 동작, 펫을 전용 폴더에 추가하면 코드 변경 없이 인식

## 작동 방식

<p align="center">
  <img src="docs/res/architecture_en.png" alt="아키텍처" width="500">
</p>

## 음성 및 아바타 자산 확장

기본 자산은 소스 트리의 `public/models/`에 있습니다. 설치된 앱에서는 새 자산을 Electron의 `userData` 아래 해당 폴더에 넣으세요. Tianlai는 폴더를 검색하고 사용자가 추가한 자산의 변경을 감시하므로, 지원되는 모델은 앱을 다시 빌드하지 않아도 설정이나 아바타 목록에 나타납니다. Windows의 기본 `userData` 위치는 `%APPDATA%\Tianlai`이며, 설치할 때 선택한 사용자 지정 데이터 디렉터리가 우선합니다.

| 자산 | 사용자 폴더 | 필수 파일 |
| --- | --- | --- |
| 음성 인식(ASR) | `userData/asr/<id>/` | `tokens.txt`와 지원되는 transducer(`encoder`/`decoder`/`joiner` ONNX 파일) 또는 CTC(`model*.onnx`) 구성. `asr.json`은 선택 사항 |
| 오프라인 Piper 음성(TTS) | `userData/tts/<id>/` | `*.onnx`, `tokens.txt`, `lexicon.txt` 또는 `espeak-ng-data/`. `voice.json`은 선택 사항 |
| VRM 캐릭터 | `userData/vrm/<id>/` | `*.vrm`. `vrm.json`과 `thumb.png`는 선택 사항 |
| 캐릭터 동작 | `userData/bvh/<id>/` | `*.bvh`. `motion.json`은 선택 사항 |
| 스프라이트 펫 | `userData/pets/<id>/` | `pet.json`과 참조된 스프라이트 시트(보통 `spritesheet.webp`) |

형식은 [ASR](public/models/asr/README.md), [TTS](public/models/tts/README.md), [VRM](public/models/vrm/README.md), [BVH 동작](public/models/bvh/README.md) 가이드를 참고하세요. 이 폴더 방식은 로컬 음성 및 아바타 자산에 적용됩니다. 클라우드 LLM과 온라인 음성 제공자는 설정 화면에서 구성합니다.

## 빠른 시작

### 요구 사항

- **Node.js** 20.17 이상
- **npm**

### 설치 및 개발

```bash
# 저장소 복제
git clone https://github.com/kuan123/tianlai.git
cd tianlai

# 의존성 설치
npm install

# 개발 환경 실행(Vite + 핫 리로드 Electron)
npm run electron:dev
```

개발 서버의 기본 주소는 `http://localhost:5175`입니다. 잠금 파일이 커밋된 환경에서 재현 가능한 설치를 하려면 `npm ci`를 사용하세요. 모델 API 키는 설정 화면에서 입력합니다. 내보낸 제공자 파일에는 암호화된 API 키가 있으므로 커밋하지 마세요. 내보낼 때 고유한 비밀번호를 정하고 가져올 때 같은 비밀번호를 입력하세요. 이전 버전의 내보내기는 고정된 내장 비밀번호를 사용했으므로 해당 파일의 API 키는 노출된 것으로 간주하고 교체하세요.

### 프로덕션 빌드

```bash
npm run build  # TypeScript 컴파일 및 Vite 번들
npm run lint   # ESLint 검사
```

## 패키징 및 배포

[electron-builder](https://www.electron.build/)로 플랫폼별 설치 프로그램을 생성하며 결과는 `release/`에 저장됩니다.

```bash
npm run dist:mac            # macOS .dmg
npm run dist:mac:x64        # macOS Intel
npm run dist:mac:arm64      # macOS Apple Silicon
npm run dist:mac:universal  # macOS Universal
npm run dist:win            # Windows .exe NSIS
npm run dist:linux          # Linux .AppImage / .deb
```

Windows 빌드는 `resources/python-win`의 휴대용 Python 런타임을 `python-win` 리소스로 포함하므로 사용자가 Python을 따로 설치할 필요가 없습니다. 스킬용 Python 패키지는 미리 설치되지 않으며 필요할 때 설치할 수 있습니다. 사전 빌드된 아카이브를 지정하지 않으면 패키징 시 python.org에서 공식 임베디드 Python 런타임을 내려받습니다. 오프라인 빌드에서는 런타임 아카이브를 지정하세요.

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE`: 로컬 런타임 아카이브(오프라인 CI/CD에 권장)
- `LOBSTERAI_PORTABLE_PYTHON_URL`: 런타임 아카이브 다운로드 URL
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION` / `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL` / `LOBSTERAI_WINDOWS_GET_PIP_URL`: Windows 호스트의 부트스트랩 소스 선택적 재정의

## 아키텍처

Tianlai는 메인 프로세스와 렌더러 프로세스를 IPC로 분리합니다. 메인 창에는 context isolation과 sandbox가 적용됩니다. 일부 이전 유틸리티 창은 아직 Node integration을 사용하며 [오픈소스 릴리스 체크리스트](OPEN_SOURCE_CHECKLIST.md)에서 추적합니다.

### 프로세스 모델

- **메인 프로세스**(`src/main/main.ts`): 창 수명 주기, SQLite 저장소, Claude Agent SDK 실행 엔진 CoworkRunner, DingTalk/Feishu/Telegram/Discord IM 게이트웨이, 40개 이상의 IPC 핸들러. 메인 창의 context isolation은 켜고 Node integration은 끄며 sandbox를 켭니다.
- **Preload 스크립트**(`src/main/preload.ts`): `contextBridge`로 `window.electron` API를 공개하고 세션 및 스트림 이벤트를 위한 `cowork` 네임스페이스를 제공합니다.
- **렌더러 프로세스**(`src/renderer/`): React 18, Redux Toolkit, Tailwind CSS 기반 UI와 비즈니스 로직. 메인 프로세스와는 IPC로만 통신합니다.

### 디렉터리 구조

```text
src/main/       # Electron 메인 프로세스, SQLite, Cowork, IM, IPC
src/renderer/   # React UI, 타입, Redux, 서비스, 컴포넌트
SKILLs/         # skills.config.json 및 내장 스킬
```

주요 파일은 `src/main/main.ts`, `preload.ts`, `sqliteStore.ts`, `coworkStore.ts`, `skillManager.ts`, `libs/coworkRunner.ts`, `libs/coworkVmRunner.ts`, `libs/coworkSandboxRuntime.ts`, `libs/coworkMemoryExtractor.ts`입니다. 렌더러에는 `App.tsx`, `types/`, `store/slices/`, `services/`, `components/`(`cowork/`, `artifacts/`, `skills/`, `im/`, `Settings.tsx`)가 있습니다. `SKILLs/`에는 `web-search/`, `docx/`, `xlsx/`, `pptx/`, `pdf/`, `remotion/`, `playwright/` 등이 있습니다.

## Cowork 시스템

Cowork는 Claude Agent SDK를 사용하는 Tianlai의 핵심 기능으로, 데이터 분석, 문서 생성, 정보 검색 등 복잡한 작업을 수행합니다.

| 실행 모드 | 설명 |
| --- | --- |
| `auto` | 상황에 맞게 자동 선택 |
| `local` | 로컬 컴퓨터에서 직접 실행 |
| `sandbox` | 격리된 Alpine Linux VM에서 실행 |

실시간 양방향 통신에는 `message`(새 메시지), `messageUpdate`(점진적 업데이트), `permissionRequest`(승인 요청), `complete`(완료), `error`(오류) IPC 이벤트를 사용합니다. 파일 시스템 접근, 터미널 명령 또는 네트워크 요청과 관련된 도구 실행은 `CoworkPermissionModal`에서 명시적으로 승인해야 합니다. 일회성 승인과 세션 단위 승인을 지원합니다.

## 스킬 시스템

생산성, 창작, 자동화용 내장 스킬은 `SKILLs/skills.config.json`에서 구성합니다.

| 스킬 | 용도 |
| --- | --- |
| `web-search` | 웹 검색 및 조사 |
| `docx` / `xlsx` / `pptx` / `pdf` | Word, Excel, PowerPoint, PDF 생성 및 처리 |
| `remotion` | Remotion 동영상 생성 |
| `pet-creator` | 픽셀 아트 데스크톱 펫 제작 |
| `playwright` | 브라우저 자동화 및 테스트 |
| `canvas-design` / `frontend-design` | 포스터, 차트, 프런트엔드 UI 디자인 |
| `develop-web-game` | 웹 게임 프로토타입 개발 |
| `scheduled-task` / `weather` / `local-tools` | 예약 작업, 날씨 조회, 로컬 시스템 도구 |
| `create-plan` / `skill-creator` | 계획 작성 및 사용자 지정 스킬 제작 |
| `imap-smtp-email` | 이메일 송수신 |
| `seedance` / `seedream` | Volcengine AI 동영상 및 이미지 생성 |
| `films-search` / `music-search` | 영화, TV, 애니메이션, 음악 검색 |
| `technology-news-search` | 기술 뉴스 검색(기본적으로 비활성화) |

`skill-creator`로 사용자 지정 스킬을 만들고 실행 중에 핫 로드할 수 있습니다.

## 예약 작업

Agent는 정해진 일정에 반복 작업을 수행할 수 있습니다. 대화에서 “매일 아침 9시에 기술 뉴스를 모아 줘”라고 요청하거나 예약 작업 관리 화면에서 시간과 내용을 설정하세요. 뉴스 요약, 받은편지함 정리, 주간 데이터 보고서, 웹사이트 변경 감시, 업무 알림 등에 활용할 수 있습니다. Cron 표현식으로 분·시간·일·주·월 단위를 지원합니다. 작업이 시작되면 Cowork 세션이 생성되고 결과는 데스크톱이나 IM을 통해 휴대전화에서 확인할 수 있습니다.

## IM 통합 — 휴대전화 원격 제어

| 플랫폼 | 프로토콜 | 설명 |
| --- | --- | --- |
| DingTalk | DingTalk Stream | 기업용 양방향 봇 |
| Feishu | Lark SDK | Feishu 앱 봇 |
| Telegram | grammY | Bot API 통합 |
| Discord | discord.js | Discord 봇 통합 |
| NetEase IM | node-nim V2 SDK | P2P 메시지 |
| NetEase Bee | node-nim V2 SDK | 개인 디지털 비서 |

설정 화면에서 각 플랫폼의 Token/Secret을 등록하면 휴대전화에서 지시하고 데스크톱에서 실행된 결과를 받을 수 있습니다.

## 지속 메모리

메모리 기능은 여러 세션에 걸쳐 개인 정보와 취향을 기억합니다. 대화에서 이름, 직업, 언어, 형식, 문체, 사용하는 도구 등을 **자동 추출**합니다. “Markdown 형식을 선호한다고 기억해”와 같은 **명시적 요청** 및 설정 화면에서의 **수동 추가·수정·삭제**도 지원합니다. 매 대화 차례가 끝나면 추출한 내용을 중복 제거·병합하여 이후 Agent의 문맥에 넣습니다.

| 추출 유형 | 예 | 신뢰도 |
| --- | --- | --- |
| 개인 프로필 | 이름, 직업 | 높음 |
| 소유물·사용 환경 | 반려동물, MacBook | 높음 |
| 개인 취향 | 간결한 문체, 영어 답변 | 중간~높음 |
| 비서 응답 선호 | 이모지 금지, TypeScript 코드 | 중간~높음 |
| 명시적 기억 요청 | “이것을 기억해” | 가장 높음 |

| 설정 | 설명 | 기본값 |
| --- | --- | --- |
| 메모리 전환 | 기능 켜기/끄기 | 켜짐 |
| 자동 캡처 | 대화에서 자동 추출 | 켜짐 |
| 캡처 엄격도 | 엄격 / 표준 / 완화 | 표준 |
| 최대 주입 항목 | 세션당 1~60개 | 12 |

## 데이터 저장

모든 데이터는 사용자 데이터 디렉터리의 로컬 SQLite 데이터베이스 `tianlai.sqlite`에 저장됩니다. `kv`에는 앱 설정, `cowork_config`에는 작업 디렉터리·시스템 프롬프트·실행 모드, `cowork_sessions`에는 세션 메타데이터, `cowork_messages`에는 메시지 기록, `scheduled_tasks`에는 예약 작업 정의가 들어갑니다.

## 보안 모델

- **프로세스 격리** — 메인 창에서 context isolation 활성화, Node integration 비활성화
- **권한 확인** — 도구 호출 시 사용자 승인 필요
- **샌드박스 실행** — 격리된 Alpine Linux VM을 선택 가능
- **콘텐츠 보안** — HTML sandbox, DOMPurify, Mermaid strict 모드
- **작업 공간 제한** — 파일 작업을 지정된 작업 디렉터리로 제한
- **IPC 검증** — 프로세스 간 호출의 타입 검사

## 기술 스택

Electron 40, React 18, TypeScript, Vite 5, Tailwind CSS 3, Redux Toolkit, Claude Agent SDK(Anthropic), sql.js, react-markdown, remark-gfm, rehype-katex, Mermaid, DOMPurify를 사용합니다. IM에는 dingtalk-stream, @larksuiteoapi/node-sdk, grammY, discord.js를 사용합니다.

## 구성

앱 설정은 SQLite의 `kv` 테이블에 저장되며 설정 화면에서 수정할 수 있습니다. Cowork 설정에는 Agent의 작업 디렉터리, 동작을 사용자 지정하는 시스템 프롬프트, 실행 모드(`auto` / `local` / `sandbox`)가 포함됩니다. 앱 UI는 현재 영어와 중국어를 지원하며 설정에서 변경할 수 있습니다. 이 README 번역은 UI 언어가 추가되었다는 뜻은 아닙니다.

## 개발 지침

- TypeScript strict 모드, 함수형 컴포넌트와 Hooks
- 들여쓰기 2칸, 작은따옴표, 세미콜론
- 컴포넌트 `PascalCase`, 함수·변수 `camelCase`, Redux 슬라이스 `*Slice.ts`
- Tailwind CSS 우선 사용, 불필요한 사용자 지정 CSS 지양
- 커밋 메시지는 `type: short imperative summary` 형식(예: `feat: add artifact toolbar`)

## 기여 방법

1. 저장소를 포크합니다.
2. 기능 브랜치를 만듭니다: `git checkout -b feature/your-feature`
3. 변경 사항을 커밋합니다: `git commit -m 'feat: add something'`
4. 브랜치를 푸시합니다: `git push origin feature/your-feature`
5. Pull Request를 엽니다.

PR에는 변경 요약, 관련 이슈(있다면), UI 변경 스크린샷, Electron 고유 동작(IPC, 저장, 창 등)의 변경 사항을 적어 주세요.

## 모델 라이선스

MIT 라이선스는 이 저장소의 **소스 코드에만** 적용됩니다. `public/models/`에 포함된 모델과 음성 자산에는 각각의 원본 이용 조건이 적용됩니다.

| 자산 | 위치 | 조건 |
| --- | --- | --- |
| Piper `zh_CN-xiao_ya-medium` TTS 음성 | `public/models/tts/vits-piper-zh_CN-xiao_ya-medium/` | DataBaker BZNSYP 데이터셋으로 학습. **비상업적 사용만 허용**. 해당 폴더의 `MODEL_CARD` 참고 |
| sherpa-onnx ASR 모델(`zipformer-wenetspeech`, `zipformer-small-ctc-zh`) | `public/models/asr/` | [WenetSpeech](https://github.com/wenet-e2e/WenetSpeech)는 별도 데이터셋 조건을 안내합니다. 가중치 파일의 권리와 재배포 조건은 추가 확인이 필요합니다 |
| GE2E 화자 검증 인코더 | `public/models/voiceprint/ge2e.onnx` | MIT 프로젝트 [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning)의 사전 학습 가중치에서 내보냈으며 도구는 `docs/ge2e-onnx/`에 있습니다 |

이 자산을 재배포하거나 상업적으로 이용하려면 연결된 데이터셋 조건을 검토하고 필요한 라이선스를 취득하세요. 포크나 릴리스를 공개하기 전에 `npm run check:oss`를 실행하고 [공개 체크리스트](OPEN_SOURCE_CHECKLIST.md)를 검토하세요. 검사기만으로는 포함된 모델, 캐릭터 그림, 글꼴, 이전 Git 기록의 권리를 확정할 수 없습니다.

## 라이선스

[MIT License](LICENSE)

## Star History

[![GitHub Stars](https://img.shields.io/github/stars/kuan123/tianlai?style=social)](https://github.com/kuan123/tianlai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=kuan123/tianlai&type=Date)](https://www.star-history.com/#kuan123/tianlai&Date)

---

NetEase Youdao의 LobsterAI(MIT)를 기반으로 합니다. Tianlai 커뮤니티와 기여자가 관리합니다.
