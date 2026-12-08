# Tianlai — オールインワンのパーソナルアシスタント Agent

<p align="center">
  <img src="public/logo.png" alt="Tianlai" width="120">
</p>

<p align="center">
  <strong>24 時間いつでも仕事を進めるパーソナルアシスタント Agent</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="MIT License"></a><br>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Mobile-brightgreen?style=for-the-badge" alt="Platform"><br>
  <img src="https://img.shields.io/badge/Electron-40-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">中文</a> · 日本語 · <a href="README_ko.md">한국어</a> · <a href="README_fr.md">Français</a> · <a href="README_ru.md">Русский</a> · <a href="README_es.md">Español</a>
</p>

<p align="center">
  <a href="#アプリのプレビュー">機能を見る</a> · <a href="#はじめに">ソースから試す</a> · <a href="https://github.com/kuan123/tianlai">GitHub でスターを付ける</a>
</p>

---

**Tianlai** は NetEase Youdao が公開した [LobsterAI](https://github.com/netease-youdao/LobsterAI) をベースに、Tianlai コミュニティが保守するパーソナルアシスタント Agent です。データ分析、プレゼンテーションや動画の作成、文書作成、Web 検索、メール送信、タスクの予約など、日常のさまざまな仕事を支援します。

中心となる **Cowork モード** は、利用者の監督のもとでツールの実行、ファイル操作、コマンド実行をローカル環境またはサンドボックス内で行います。Telegram、Discord、DingTalk、Feishu（Lark）から話しかけ、スマートフォンから作業を依頼することもできます。

## アプリのプレビュー

### 音声モード：会話とタスク

チャットモードでは会話を続け、タスクモードでは権限を確認しながらツールを使って依頼を実行します。音声設定で既定のモードを選び、通話中にも切り替えられます。

<p align="center">
  <a href="docs/res/screenshots/voice.png"><img src="docs/res/screenshots/voice.png" alt="音声設定でチャットモードまたはタスクモードを選択" width="800"></a><br>
  <em>音声設定でチャットモードまたはタスクモードを選択</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/voice-task-mode.jpg"><img src="docs/res/screenshots/voice-task-mode.jpg" alt="タスクモードの音声入力、実行状況、デスクトップアバターの進捗表示" width="900"></a><br>
  <em>タスクモードの音声入力、実行状況、デスクトップアバターの進捗表示</em>
</p>

| 音声入力 | 会議の文字起こし | ショートカットパネル |
| :---: | :---: | :---: |
| <a href="docs/res/screenshots/voice-input.png"><img src="docs/res/screenshots/voice-input.png" alt="音声入力" width="240"></a> | <a href="docs/res/screenshots/meeting.png"><img src="docs/res/screenshots/meeting.png" alt="会議の文字起こし" width="240"></a> | <a href="docs/res/screenshots/feature-hub.png"><img src="docs/res/screenshots/feature-hub.png" alt="ショートカットパネル" width="240"></a> |

ショートカットパネルの既定は Win+Alt+H です。実際の設定はアプリ内で確認してください。

### 事項とタイムライン

音声記録とメモはタイムラインに表示されます。関連する記録は事項にまとめられ、アーカイブしたメールも追加できます。事項には要約と時系列の元データが残ります。Feishu などの IM からはアシスタントを遠隔操作できます。

<p align="center">
  <a href="docs/res/screenshots/matters-board.jpg"><img src="docs/res/screenshots/matters-board.jpg" alt="関連する作業をまとめた事項一覧" width="900"></a><br>
  <em>関連する作業をまとめた事項一覧</em>
</p>

| 事項の要約 | 時系列の音声・メール記録 |
| :---: | :---: |
| <a href="docs/res/screenshots/matter-summary.jpg"><img src="docs/res/screenshots/matter-summary.jpg" alt="事項の要約" width="420"></a> | <a href="docs/res/screenshots/matter-fragments.jpg"><img src="docs/res/screenshots/matter-fragments.jpg" alt="時系列の音声・メール記録" width="420"></a> |

### バーチャルアバター：デスクトップとステージ

画面右下のアバターが応答とタスクの進捗を読み上げます。全画面ステージでは字幕と会話履歴を見ながら音声で対話できます。

<p align="center">
  <a href="docs/res/screenshots/avatar-speaking.png"><img src="docs/res/screenshots/avatar-speaking.png" alt="デスクトップアバターの読み上げと字幕" width="240"></a><br>
  <em>デスクトップアバターの読み上げと字幕</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/stage-conversation.jpg"><img src="docs/res/screenshots/stage-conversation.jpg" alt="会話履歴とリアルタイム字幕を表示する全画面ステージ" width="900"></a><br>
  <em>会話履歴とリアルタイム字幕を表示する全画面ステージ</em>
</p>

### ASR・TTS・VRM・BVH を拡張

対応する音声認識モデル、オフライン音声、アバター、モーションを `userData/asr/`、`userData/tts/`、`userData/vrm/`、`userData/bvh/` に追加すると、再ビルドせずに利用できます。形式は以下のガイドを参照してください。

<p align="center">
  <a href="docs/res/screenshots/avatar-gallery.jpg"><img src="docs/res/screenshots/avatar-gallery.jpg" alt="VRM アバターの選択とモーションのプレビュー" width="800"></a><br>
  <em>VRM アバターの選択とモーションのプレビュー</em>
</p>

| TTS 音声 | TTS エンジン |
| :---: | :---: |
| <a href="docs/res/screenshots/tts-voices.jpg"><img src="docs/res/screenshots/tts-voices.jpg" alt="TTS 音声" width="420"></a> | <a href="docs/res/screenshots/tts-engines.jpg"><img src="docs/res/screenshots/tts-engines.jpg" alt="TTS エンジン" width="420"></a> |

<p align="center">
  <a href="docs/res/screenshots/asr-models.jpg"><img src="docs/res/screenshots/asr-models.jpg" alt="ASR モデル" width="800"></a><br>
  <em>ASR モデル</em>
</p>

画像をクリックすると元のサイズで表示できます。

## 主な機能

- **総合的な生産性支援** — データ分析、PPT、動画、文書、Web 検索、メールなどに対応
- **ローカル実行とサンドボックス実行** — PC 上で直接、または独立した Alpine Linux 環境でタスクを実行
- **組み込みスキル** — Office 文書生成、Web 検索、Playwright 自動化、Remotion 動画生成など
- **Windows 向け Python ランタイム** — Windows パッケージに Python インタープリターを同梱し、スキルの依存パッケージは必要に応じて導入
- **定期タスク** — 会話または GUI からニュース要約、受信箱整理、レポート作成などを予約
- **永続メモリ** — 会話から好みや個人情報を抽出し、セッションをまたいで活用
- **IM によるモバイル操作** — Telegram、Discord、DingTalk、Feishu 経由で遠隔操作
- **権限確認** — ツールの呼び出しは実行前に利用者の明示的な承認が必要
- **クロスプラットフォーム** — macOS（Intel / Apple Silicon）、Windows、Linux、IM 経由のモバイル操作
- **ローカルデータ** — チャット履歴と設定を端末上の SQLite に保存
- **音声アシスタント** — チャットモードとタスクモードを切り替え、ショートカットで音声入力や会議の文字起こしを行い、オフライン Piper TTS または設定済みオンライン音声で応答を読み上げ
- **事項とタイムライン** — 音声記録とメモを時系列で確認し、関連情報を要約付きの事項にまとめ、アーカイブしたメールも追加
- **バーチャルアバター** — 画面右下で応答と進捗を読み上げ、全画面ステージでも対話。VRM キャラクターのリップシンクと追加可能な BVH モーションに対応
- **フォルダー単位のモデル拡張** — 対応する ASR モデル、TTS 音声、VRM キャラクター、モーション、ペットを所定のフォルダーに追加でき、アプリのコード変更なしで検出

## 動作の仕組み

<p align="center">
  <img src="docs/res/architecture_en.png" alt="アーキテクチャ" width="500">
</p>

## 音声・アバター素材の拡張

組み込み素材はソースツリーの `public/models/` にあります。インストール後に素材を追加する場合は、Electron の `userData` 内の対応フォルダーに配置してください。Tianlai はこれらのフォルダーを走査し、利用者が追加した素材の変更を監視します。対応モデルはアプリを再ビルドせずに設定画面やアバター一覧に表示されます。Windows の既定の `userData` は `%APPDATA%\Tianlai` ですが、インストーラーで指定したデータディレクトリが優先されます。

| 素材 | 利用者用フォルダー | 必須ファイル |
| --- | --- | --- |
| 音声認識（ASR） | `userData/asr/<id>/` | `tokens.txt` と、対応する transducer（`encoder`/`decoder`/`joiner` の ONNX ファイル）または CTC（`model*.onnx`）構成。`asr.json` は任意 |
| オフライン Piper 音声（TTS） | `userData/tts/<id>/` | `*.onnx`、`tokens.txt`、`lexicon.txt` または `espeak-ng-data/`。`voice.json` は任意 |
| VRM キャラクター | `userData/vrm/<id>/` | `*.vrm`。`vrm.json` と `thumb.png` は任意 |
| キャラクターモーション | `userData/bvh/<id>/` | `*.bvh`。`motion.json` は任意 |
| スプライトペット | `userData/pets/<id>/` | `pet.json` と参照先のスプライトシート（通常は `spritesheet.webp`） |

形式については [ASR](public/models/asr/README.md)、[TTS](public/models/tts/README.md)、[VRM](public/models/vrm/README.md)、[BVH モーション](public/models/bvh/README.md) のガイドを参照してください。このフォルダー方式はローカルの音声・アバター素材向けです。クラウド LLM とオンライン音声プロバイダーは設定画面で構成します。

## はじめに

### 必要な環境

- **Node.js** 20.17 以上
- **npm**

### インストールと開発

```bash
# リポジトリをクローン
git clone https://github.com/kuan123/tianlai.git
cd tianlai

# 依存関係をインストール
npm install

# 開発環境を起動（Vite + ホットリロード対応 Electron）
npm run electron:dev
```

開発サーバーの既定の URL は `http://localhost:5175` です。ロックファイルがコミットされている環境で再現可能なインストールを行うには `npm ci` を使用します。モデルの API キーは設定画面で入力してください。エクスポートしたプロバイダーファイルには暗号化された API キーが含まれるため、リポジトリにコミットしないでください。エクスポート時には固有のパスワードを設定し、インポート時には同じパスワードを入力します。旧バージョンのエクスポートには固定の組み込みパスワードが使われていたため、含まれる API キーを漏えいしたものとして扱い、ローテーションしてください。

### 本番ビルド

```bash
npm run build  # TypeScript のコンパイルと Vite バンドル
npm run lint   # ESLint チェック
```

## パッケージ化と配布

[electron-builder](https://www.electron.build/) を使い、プラットフォーム別のインストーラーを `release/` に出力します。

```bash
npm run dist:mac            # macOS .dmg
npm run dist:mac:x64        # macOS Intel
npm run dist:mac:arm64      # macOS Apple Silicon
npm run dist:mac:universal  # macOS Universal
npm run dist:win            # Windows .exe NSIS
npm run dist:linux          # Linux .AppImage / .deb
```

Windows ビルドには `resources/python-win` のポータブル Python ランタイムを `python-win` リソースとして同梱します。利用者が Python を別途インストールする必要はありません。スキル用 Python パッケージは同梱されず、必要に応じて実行時にインストールできます。既定では、事前ビルド済みアーカイブがない場合、パッケージ化の際に python.org から公式の組み込み向け Python を取得します。オフラインビルドではアーカイブを指定してください。

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE`: ローカルのランタイムアーカイブ（オフライン CI/CD に推奨）
- `LOBSTERAI_PORTABLE_PYTHON_URL`: ランタイムアーカイブの取得 URL
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION` / `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL` / `LOBSTERAI_WINDOWS_GET_PIP_URL`: Windows ホストでのセットアップ元を任意に上書き

## アーキテクチャ

Tianlai はメインプロセスとレンダラープロセスを IPC で分離しています。メインウィンドウでは context isolation と sandbox を有効にしています。以前からある一部の補助ウィンドウでは Node integration がまだ使用されており、[オープンソース公開チェックリスト](OPEN_SOURCE_CHECKLIST.md)で追跡しています。

### プロセス構成

- **メインプロセス**（`src/main/main.ts`）: ウィンドウのライフサイクル、SQLite、Claude Agent SDK を実行する CoworkRunner、DingTalk/Feishu/Telegram/Discord の IM ゲートウェイ、40 以上の IPC ハンドラー。メインウィンドウでは context isolation 有効、Node integration 無効、sandbox 有効。
- **Preload スクリプト**（`src/main/preload.ts`）: `contextBridge` を通して `window.electron` API を公開し、セッション管理とストリームイベント用の `cowork` 名前空間を提供。
- **レンダラープロセス**（`src/renderer/`）: React 18、Redux Toolkit、Tailwind CSS による UI とビジネスロジック。メインプロセスとの通信は IPC のみ。

### ディレクトリ構成

```text
src/main/       # Electron メインプロセス、SQLite、Cowork、IM、IPC
src/renderer/   # React UI、型、Redux、サービス、コンポーネント
SKILLs/         # skills.config.json と組み込みスキル
```

主なファイルは `src/main/main.ts`、`preload.ts`、`sqliteStore.ts`、`coworkStore.ts`、`skillManager.ts`、`libs/coworkRunner.ts`、`libs/coworkVmRunner.ts`、`libs/coworkSandboxRuntime.ts`、`libs/coworkMemoryExtractor.ts` です。レンダラーには `App.tsx`、`types/`、`store/slices/`、`services/`、`components/`（`cowork/`、`artifacts/`、`skills/`、`im/`、`Settings.tsx`）があります。`SKILLs/` には `web-search/`、`docx/`、`xlsx/`、`pptx/`、`pdf/`、`remotion/`、`playwright/` などが含まれます。

## Cowork システム

Cowork は Claude Agent SDK を利用する Tianlai の中核機能です。データ分析、文書生成、情報検索などの複雑な作業を進めます。

| 実行モード | 説明 |
| --- | --- |
| `auto` | 状況に応じて自動選択 |
| `local` | ローカル環境で直接実行 |
| `sandbox` | 独立した Alpine Linux VM で実行 |

IPC によるストリームイベントは `message`（新規メッセージ）、`messageUpdate`（逐次更新）、`permissionRequest`（承認要求）、`complete`（終了）、`error`（エラー）です。ファイル操作、ターミナルコマンド、ネットワーク要求を伴うツール実行には `CoworkPermissionModal` での明示的な承認が必要です。単発とセッション単位の承認に対応します。

## スキルシステム

生産性、制作、自動化向けの組み込みスキルは `SKILLs/skills.config.json` で設定します。

| スキル | 用途 |
| --- | --- |
| `web-search` | Web 検索と調査 |
| `docx` / `xlsx` / `pptx` / `pdf` | Word、Excel、PowerPoint、PDF の作成・処理 |
| `remotion` | Remotion による動画生成 |
| `pet-creator` | ピクセルアートのデスクトップペット作成 |
| `playwright` | ブラウザー自動化とテスト |
| `canvas-design` / `frontend-design` | ポスター、グラフ、フロントエンド UI の設計 |
| `develop-web-game` | Web ゲームのプロトタイプ |
| `scheduled-task` / `weather` / `local-tools` | 定期作業、天気照会、ローカルツール |
| `create-plan` / `skill-creator` | 計画作成、新しいスキルの作成 |
| `imap-smtp-email` | メールの送受信 |
| `seedance` / `seedream` | Volcengine の AI 動画・画像生成 |
| `films-search` / `music-search` | 映画、TV、アニメ、音楽の検索 |
| `technology-news-search` | 技術ニュース検索（既定では無効） |

カスタムスキルは `skill-creator` で作成し、実行中にホットロードできます。

## 定期タスク

Agent は設定したスケジュールで繰り返し作業を実行できます。会話で「毎朝 9 時に技術ニュースを集めて」と依頼するか、定期タスク管理画面で時刻と内容を指定します。ニュース要約、受信箱整理、週次データレポート、Web サイトの変更監視、仕事のリマインダーなどに利用できます。Cron 式により分・時・日・週・月単位の設定が可能です。実行時には Cowork セッションが始まり、結果はデスクトップまたは IM 経由のスマートフォンで確認できます。

## IM 連携 — スマートフォンからの遠隔操作

| プラットフォーム | プロトコル | 概要 |
| --- | --- | --- |
| DingTalk | DingTalk Stream | 企業向け双方向ボット |
| Feishu | Lark SDK | Feishu アプリボット |
| Telegram | grammY | Bot API 連携 |
| Discord | discord.js | Discord ボット連携 |
| NetEase IM | node-nim V2 SDK | P2P メッセージ |
| NetEase Bee | node-nim V2 SDK | パーソナルデジタルアシスタント |

設定画面で各プラットフォームの Token/Secret を設定すると、スマートフォンから指示を送り、デスクトップ上で処理した結果を受け取れます。

## 永続メモリ

メモリ機能は会話をまたいで個人情報や好みを保持します。会話から名前、職業、言語、書式、文体、使用ツールなどを**自動抽出**するほか、「Markdown 形式が好きだと覚えて」のような**明示的な依頼**や、設定画面での**手動追加・編集・削除**にも対応します。各ターンの後に抽出・重複排除・統合し、次のセッションの Agent コンテキストへ渡します。

| 抽出の種類 | 例 | 信頼度 |
| --- | --- | --- |
| プロフィール | 名前、職業 | 高 |
| 所有物・使用環境 | ペット、MacBook | 高 |
| 個人の好み | 簡潔な文体、英語での回答 | 中～高 |
| アシスタントへの好み | 絵文字を使わない、TypeScript で書く | 中～高 |
| 明示的な記憶依頼 | 「これを覚えて」 | 最高 |

| 設定 | 説明 | 既定値 |
| --- | --- | --- |
| メモリ切り替え | メモリ機能の有効・無効 | オン |
| 自動取得 | 会話からの自動抽出 | オン |
| 取得の厳格さ | 厳格 / 標準 / 緩やか | 標準 |
| 注入する最大件数 | 1 セッションあたり 1～60 件 | 12 |

## データ保存

データは端末の利用者データディレクトリにある SQLite データベース `tianlai.sqlite` に保存されます。`kv` はアプリ設定、`cowork_config` は作業ディレクトリ・システムプロンプト・実行モード、`cowork_sessions` はセッション情報、`cowork_messages` はメッセージ履歴、`scheduled_tasks` は定期タスクを保持します。

## セキュリティモデル

- **プロセス分離** — メインウィンドウで context isolation を有効化し、Node integration を無効化
- **権限確認** — ツールの呼び出しには利用者の承認が必要
- **サンドボックス** — 独立した Alpine Linux VM での実行を選択可能
- **コンテンツ保護** — HTML の sandbox、DOMPurify、Mermaid の strict モード
- **作業領域の制限** — ファイル操作は指定された作業ディレクトリに制限
- **IPC 検証** — プロセス間呼び出しを型で検証

## 技術スタック

Electron 40、React 18、TypeScript、Vite 5、Tailwind CSS 3、Redux Toolkit、Claude Agent SDK（Anthropic）、sql.js、react-markdown、remark-gfm、rehype-katex、Mermaid、DOMPurify。IM には dingtalk-stream、@larksuiteoapi/node-sdk、grammY、discord.js を使用します。

## 設定

アプリ設定は SQLite の `kv` テーブルに保存され、設定画面から変更できます。Cowork 設定には Agent の作業ディレクトリ、動作を指定するシステムプロンプト、実行モード（`auto` / `local` / `sandbox`）が含まれます。アプリの UI は現在、英語と中国語に対応し、設定画面で切り替えられます。この README の翻訳は UI 言語の追加を意味しません。

## 開発ガイドライン

- TypeScript strict mode、関数コンポーネントと Hooks
- インデント 2 スペース、シングルクォート、セミコロン
- コンポーネントは `PascalCase`、関数・変数は `camelCase`、Redux スライスは `*Slice.ts`
- Tailwind CSS を優先し、独自 CSS は必要な場合に使用
- コミットメッセージは `type: short imperative summary` 形式（例: `feat: add artifact toolbar`）

## コントリビューション

1. リポジトリをフォークします。
2. 作業ブランチを作成します: `git checkout -b feature/your-feature`
3. 変更をコミットします: `git commit -m 'feat: add something'`
4. ブランチをプッシュします: `git push origin feature/your-feature`
5. Pull Request を作成します。

PR には変更の概要、関連 Issue（あれば）、UI 変更のスクリーンショット、Electron 特有の動作変更（IPC、保存、ウィンドウなど）を記載してください。

## モデルのライセンス

MIT ライセンスの対象はこのリポジトリの**ソースコードのみ**です。`public/models/` に同梱されたモデルと音声素材には、それぞれ上流の条件が適用されます。

| 素材 | 場所 | 条件 |
| --- | --- | --- |
| Piper `zh_CN-xiao_ya-medium` TTS 音声 | `public/models/tts/vits-piper-zh_CN-xiao_ya-medium/` | DataBaker BZNSYP で学習。**非商用利用のみ**。同ディレクトリの `MODEL_CARD` を参照 |
| sherpa-onnx ASR モデル（`zipformer-wenetspeech`、`zipformer-small-ctc-zh`） | `public/models/asr/` | [WenetSpeech](https://github.com/wenet-e2e/WenetSpeech) はデータセットの別条件を示しています。重みファイルの権利と再配布条件は確認が必要です |
| GE2E 話者検証エンコーダー | `public/models/voiceprint/ge2e.onnx` | [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning)（MIT）の事前学習済み重みからエクスポート。ツールは `docs/ge2e-onnx/` |

これらの素材の再配布や商用利用を予定する場合は、リンク先のデータセット条件を確認し、必要なライセンスを取得してください。フォークやリリースの公開前には `npm run check:oss` を実行し、[公開チェックリスト](OPEN_SOURCE_CHECKLIST.md)を確認してください。チェッカーだけでは同梱モデル、キャラクター画像、フォント、過去の Git 履歴の権利を確定できません。

## ライセンス

[MIT License](LICENSE)

## Star History

[![GitHub Stars](https://img.shields.io/github/stars/kuan123/tianlai?style=social)](https://github.com/kuan123/tianlai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=kuan123/tianlai&type=Date)](https://www.star-history.com/#kuan123/tianlai&Date)

---

NetEase Youdao の LobsterAI（MIT）をベースにしています。Tianlai コミュニティとコントリビューターが保守しています。
