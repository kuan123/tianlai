# Tianlai — assistant personnel intelligent tout-en-un

<p align="center">
  <img src="public/logo.png" alt="Tianlai" width="120">
</p>

<p align="center">
  <strong>Un assistant personnel disponible 24 h/24 pour accomplir vos tâches</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="Licence MIT"></a><br>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Mobile-brightgreen?style=for-the-badge" alt="Plateformes"><br>
  <img src="https://img.shields.io/badge/Electron-40-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">中文</a> · <a href="README_ja.md">日本語</a> · <a href="README_ko.md">한국어</a> · Français · <a href="README_ru.md">Русский</a> · <a href="README_es.md">Español</a>
</p>

<p align="center">
  <a href="#aperçu-de-lapplication">Voir la démo</a> · <a href="#démarrage-rapide">Lancer depuis le code source</a> · <a href="https://github.com/kuan123/tianlai">Ajouter une étoile sur GitHub</a>
</p>

---

**Tianlai** est un assistant personnel tout-en-un dérivé du projet libre [LobsterAI](https://github.com/netease-youdao/LobsterAI) de NetEase Youdao et maintenu par la communauté Tianlai. Il aide à analyser des données, créer des présentations et des vidéos, rédiger des documents, chercher sur le Web, envoyer des courriels et programmer des tâches.

Son **mode Cowork** exécute des outils, manipule des fichiers et lance des commandes sur votre machine ou dans un environnement isolé, sous votre supervision. Vous pouvez également lui confier du travail depuis votre téléphone via Telegram, Discord, DingTalk ou Feishu (Lark).

## Aperçu de l'application

### Mode vocal : conversation et tâches

Le mode discussion permet de dialoguer librement ; le mode tâche exécute des demandes avec validation des outils. Choisissez le mode par défaut dans les réglages vocaux et changez-en pendant un appel.

<p align="center">
  <a href="docs/res/screenshots/voice.png"><img src="docs/res/screenshots/voice.png" alt="Choisir le mode discussion ou le mode tâche" width="800"></a><br>
  <em>Choisir le mode discussion ou le mode tâche</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/voice-task-mode.jpg"><img src="docs/res/screenshots/voice-task-mode.jpg" alt="Saisie vocale, exécution et progression affichée par l&#x27;avatar en mode tâche" width="900"></a><br>
  <em>Saisie vocale, exécution et progression affichée par l&#x27;avatar en mode tâche</em>
</p>

| Saisie vocale | Transcription de réunion | Panneau de raccourcis |
| :---: | :---: | :---: |
| <a href="docs/res/screenshots/voice-input.png"><img src="docs/res/screenshots/voice-input.png" alt="Saisie vocale" width="240"></a> | <a href="docs/res/screenshots/meeting.png"><img src="docs/res/screenshots/meeting.png" alt="Transcription de réunion" width="240"></a> | <a href="docs/res/screenshots/feature-hub.png"><img src="docs/res/screenshots/feature-hub.png" alt="Panneau de raccourcis" width="240"></a> |

Le raccourci par défaut du panneau est Win+Alt+H ; vérifiez le raccourci actif dans les paramètres.

### Sujets et chronologie

Les enregistrements vocaux et les notes figurent dans la chronologie. Tianlai regroupe les éléments liés en sujets, auxquels des e-mails archivés peuvent être ajoutés. Chaque sujet conserve un résumé et ses sources dans l'ordre chronologique. Feishu et les autres messageries permettent d'utiliser l'assistant à distance.

<p align="center">
  <a href="docs/res/screenshots/matters-board.jpg"><img src="docs/res/screenshots/matters-board.jpg" alt="Vue des sujets regroupant les travaux liés" width="900"></a><br>
  <em>Vue des sujets regroupant les travaux liés</em>
</p>

| Résumé d'un sujet | Éléments vocaux et e-mails classés par date |
| :---: | :---: |
| <a href="docs/res/screenshots/matter-summary.jpg"><img src="docs/res/screenshots/matter-summary.jpg" alt="Résumé d&#x27;un sujet" width="420"></a> | <a href="docs/res/screenshots/matter-fragments.jpg"><img src="docs/res/screenshots/matter-fragments.jpg" alt="Éléments vocaux et e-mails classés par date" width="420"></a> |

### Avatar virtuel : bureau et scène

L'avatar en bas à droite lit les réponses et l'avancement des tâches. La scène en plein écran permet de dialoguer avec sous-titres et historique.

<p align="center">
  <a href="docs/res/screenshots/avatar-speaking.png"><img src="docs/res/screenshots/avatar-speaking.png" alt="Avatar de bureau parlant avec sous-titres" width="240"></a><br>
  <em>Avatar de bureau parlant avec sous-titres</em>
</p>

<p align="center">
  <a href="docs/res/screenshots/stage-conversation.jpg"><img src="docs/res/screenshots/stage-conversation.jpg" alt="Scène en plein écran avec historique et sous-titres en direct" width="900"></a><br>
  <em>Scène en plein écran avec historique et sous-titres en direct</em>
</p>

### Étendre ASR, TTS, VRM et BVH

Ajoutez des modèles de reconnaissance vocale, des voix hors ligne, des avatars et des mouvements compatibles dans `userData/asr/`, `userData/tts/`, `userData/vrm/` et `userData/bvh/`. Tianlai les détecte sans nouvelle compilation ; les formats sont décrits plus bas.

<p align="center">
  <a href="docs/res/screenshots/avatar-gallery.jpg"><img src="docs/res/screenshots/avatar-gallery.jpg" alt="Choisir un avatar VRM et prévisualiser ses mouvements" width="800"></a><br>
  <em>Choisir un avatar VRM et prévisualiser ses mouvements</em>
</p>

| Voix TTS | Moteurs TTS |
| :---: | :---: |
| <a href="docs/res/screenshots/tts-voices.jpg"><img src="docs/res/screenshots/tts-voices.jpg" alt="Voix TTS" width="420"></a> | <a href="docs/res/screenshots/tts-engines.jpg"><img src="docs/res/screenshots/tts-engines.jpg" alt="Moteurs TTS" width="420"></a> |

<p align="center">
  <a href="docs/res/screenshots/asr-models.jpg"><img src="docs/res/screenshots/asr-models.jpg" alt="Modèles ASR" width="800"></a><br>
  <em>Modèles ASR</em>
</p>

Cliquez sur une image pour l'afficher en taille réelle.

## Fonctionnalités principales

- **Assistant de productivité polyvalent** — Analyse de données, présentations, vidéos, documents, recherche Web et courriel
- **Exécution locale ou isolée** — Tâches exécutées sur votre ordinateur ou dans une machine virtuelle Alpine Linux
- **Compétences intégrées** — Documents Office, recherche Web, automatisation Playwright, vidéos Remotion et plus
- **Python intégré sous Windows** — L'installateur inclut l'interpréteur ; les dépendances Python des compétences s'installent à la demande
- **Tâches planifiées** — Créez par conversation ou par interface des résumés d'actualités, nettoyages de boîte de réception et rapports périodiques
- **Mémoire persistante** — Extrait vos préférences et informations personnelles des conversations pour les réutiliser entre sessions
- **Contrôle mobile par messagerie** — Accès distant via Telegram, Discord, DingTalk et Feishu
- **Validation des permissions** — Chaque appel d'outil requiert l'accord explicite de l'utilisateur avant exécution
- **Multiplateforme** — macOS (Intel et Apple Silicon), Windows, Linux, et accès mobile par messagerie
- **Données locales** — Historique et configuration conservés sur votre appareil dans SQLite
- **Assistant vocal** — Passez du mode discussion au mode tâche, dictez via un raccourci, transcrivez les réunions et écoutez les réponses avec Piper TTS hors ligne ou des voix en ligne configurées
- **Sujets et chronologie** — Retrouvez les enregistrements et notes par date, regroupez-les en sujets résumés et ajoutez des e-mails archivés
- **Avatar virtuel** — L'avatar en bas à droite lit les réponses et l'avancement ; la scène en plein écran permet de dialoguer. Les personnages VRM prennent en charge la synchronisation labiale et les mouvements BVH extensibles
- **Extension des modèles par dossiers** — Ajoutez des modèles ASR, voix TTS, personnages VRM, mouvements et animaux compatibles dans leurs dossiers ; l'application les détecte sans modification du code

## Fonctionnement

<p align="center">
  <img src="docs/res/architecture_en.png" alt="Architecture" width="500">
</p>

## Étendre les ressources vocales et les avatars

Les ressources intégrées se trouvent dans `public/models/` dans le code source. Pour une installation locale, placez les nouvelles ressources dans le dossier correspondant sous `userData` d'Electron. Tianlai parcourt ces dossiers et surveille les ressources ajoutées : les modèles compatibles apparaissent dans les paramètres ou dans la liste des avatars sans nouvelle compilation. Sous Windows, `userData` se trouve par défaut dans `%APPDATA%\Tianlai` ; un répertoire de données choisi dans l'installateur est prioritaire.

| Ressource | Dossier utilisateur | Fichiers requis |
| --- | --- | --- |
| Reconnaissance vocale (ASR) | `userData/asr/<id>/` | `tokens.txt` et une structure transducer compatible (fichiers ONNX `encoder`/`decoder`/`joiner`) ou CTC (`model*.onnx`) ; `asr.json` facultatif |
| Voix Piper hors ligne (TTS) | `userData/tts/<id>/` | `*.onnx`, `tokens.txt` et `lexicon.txt` ou `espeak-ng-data/` ; `voice.json` facultatif |
| Personnage VRM | `userData/vrm/<id>/` | `*.vrm` ; `vrm.json` et `thumb.png` facultatifs |
| Mouvement de personnage | `userData/bvh/<id>/` | `*.bvh` ; `motion.json` facultatif |
| Animal en sprites | `userData/pets/<id>/` | `pet.json` et la planche de sprites référencée (généralement `spritesheet.webp`) |

Consultez les guides de format [ASR](public/models/asr/README.md), [TTS](public/models/tts/README.md), [VRM](public/models/vrm/README.md) et [mouvements BVH](public/models/bvh/README.md). Ce mécanisme concerne les ressources vocales et avatars locaux ; les LLM dans le cloud et les fournisseurs de voix en ligne se configurent dans les Paramètres.

## Démarrage rapide

### Prérequis

- **Node.js** 20.17 ou supérieur
- **npm**

### Installation et développement

```bash
# Cloner le dépôt
git clone https://github.com/kuan123/tianlai.git
cd tianlai

# Installer les dépendances
npm install

# Démarrer Vite et Electron avec rechargement à chaud
npm run electron:dev
```

Le serveur de développement utilise `http://localhost:5175` par défaut. Pour une installation reproductible après validation du fichier de verrouillage, utilisez `npm ci`. Saisissez les clés API des modèles dans les Paramètres. Ne commitez pas les fichiers de fournisseurs exportés : ils contiennent des clés API chiffrées. Choisissez un mot de passe unique à l'exportation et réutilisez-le à l'importation. Les anciennes versions utilisaient un mot de passe intégré fixe pour les exportations ; considérez les clés contenues dans ces fichiers comme compromises et renouvelez-les.

### Compilation de production

```bash
npm run build  # Compilation TypeScript et bundle Vite
npm run lint   # Vérification ESLint
```

## Création des paquets et distribution

[electron-builder](https://www.electron.build/) produit les installateurs de chaque plateforme dans `release/`.

```bash
npm run dist:mac            # macOS .dmg
npm run dist:mac:x64        # macOS Intel
npm run dist:mac:arm64      # macOS Apple Silicon
npm run dist:mac:universal  # macOS Universal
npm run dist:win            # Windows .exe NSIS
npm run dist:linux          # Linux .AppImage / .deb
```

Sous Windows, le paquet inclut un environnement Python portable dans `resources/python-win`, sous la ressource `python-win` : l'utilisateur n'a pas à installer Python. Les paquets Python des compétences ne sont pas préinstallés et peuvent être ajoutés à l'exécution. Sans archive préconstruite, la création du paquet télécharge par défaut la distribution Python intégrable officielle depuis python.org. Pour une compilation hors ligne, fournissez explicitement une archive.

- `LOBSTERAI_PORTABLE_PYTHON_ARCHIVE` : chemin d'une archive locale (recommandé pour la CI/CD hors ligne)
- `LOBSTERAI_PORTABLE_PYTHON_URL` : URL de téléchargement de l'archive
- `LOBSTERAI_WINDOWS_EMBED_PYTHON_VERSION` / `LOBSTERAI_WINDOWS_EMBED_PYTHON_URL` / `LOBSTERAI_WINDOWS_GET_PIP_URL` : sources de démarrage facultatives sous Windows

## Architecture

Tianlai sépare les processus principal et de rendu au moyen d'IPC. La fenêtre principale active l'isolation de contexte et le bac à sable. Certaines anciennes fenêtres utilitaires utilisent encore l'intégration Node ; elles figurent dans la [liste de contrôle pour la publication libre](OPEN_SOURCE_CHECKLIST.md).

### Modèle de processus

- **Processus principal** (`src/main/main.ts`) : cycle de vie des fenêtres, stockage SQLite, CoworkRunner exécutant le Claude Agent SDK, passerelles DingTalk/Feishu/Telegram/Discord et plus de 40 gestionnaires IPC. Pour la fenêtre principale, isolation de contexte et bac à sable activés, intégration Node désactivée.
- **Script preload** (`src/main/preload.ts`) : expose `window.electron` par `contextBridge`, dont l'espace de noms `cowork` pour gérer les sessions et les événements en flux.
- **Processus de rendu** (`src/renderer/`) : interface et logique métier en React 18, Redux Toolkit et Tailwind CSS ; communique exclusivement par IPC avec le processus principal.

### Arborescence

```text
src/main/       # Processus principal Electron, SQLite, Cowork, messagerie et IPC
src/renderer/   # Interface React, types, Redux, services et composants
SKILLs/         # skills.config.json et compétences intégrées
```

Les fichiers principaux comprennent `src/main/main.ts`, `preload.ts`, `sqliteStore.ts`, `coworkStore.ts`, `skillManager.ts`, `libs/coworkRunner.ts`, `libs/coworkVmRunner.ts`, `libs/coworkSandboxRuntime.ts` et `libs/coworkMemoryExtractor.ts`. Côté rendu : `App.tsx`, `types/`, `store/slices/`, `services/` et `components/` (`cowork/`, `artifacts/`, `skills/`, `im/`, `Settings.tsx`). `SKILLs/` contient notamment `web-search/`, `docx/`, `xlsx/`, `pptx/`, `pdf/`, `remotion/` et `playwright/`.

## Système Cowork

Cowork est la fonction centrale de Tianlai. Fondé sur le Claude Agent SDK, il prend en charge des tâches complexes telles que l'analyse de données, la création de documents et la recherche d'informations.

| Mode | Description |
| --- | --- |
| `auto` | Choix automatique selon le contexte |
| `local` | Exécution directe sur l'ordinateur |
| `sandbox` | Exécution dans une VM Alpine Linux isolée |

Les événements IPC en temps réel sont `message` (nouveau message), `messageUpdate` (mise à jour progressive), `permissionRequest` (demande d'autorisation), `complete` (fin) et `error` (erreur). L'accès aux fichiers, les commandes du terminal et les requêtes réseau exigent l'approbation explicite dans `CoworkPermissionModal`. Les autorisations ponctuelles et pour toute la session sont prises en charge.

## Système de compétences

Les compétences intégrées pour la productivité, la création et l'automatisation sont configurées dans `SKILLs/skills.config.json`.

| Compétence | Usage |
| --- | --- |
| `web-search` | Recherche Web et documentation |
| `docx` / `xlsx` / `pptx` / `pdf` | Création et traitement de fichiers Word, Excel, PowerPoint et PDF |
| `remotion` | Création de vidéos avec Remotion |
| `pet-creator` | Création d'animaux de bureau en pixel art |
| `playwright` | Automatisation du navigateur et tests |
| `canvas-design` / `frontend-design` | Affiches, graphiques et interfaces Web |
| `develop-web-game` | Prototypes de jeux Web |
| `scheduled-task` / `weather` / `local-tools` | Planification, météo et outils locaux |
| `create-plan` / `skill-creator` | Plans de projet et nouvelles compétences |
| `imap-smtp-email` | Envoi et réception de courriels |
| `seedance` / `seedream` | Génération de vidéos et d'images avec Volcengine |
| `films-search` / `music-search` | Recherche de films, séries, animés et musique |
| `technology-news-search` | Actualités technologiques (désactivé par défaut) |

Les compétences personnalisées peuvent être créées avec `skill-creator` et chargées à chaud.

## Tâches planifiées

L'Agent peut exécuter des tâches récurrentes selon un calendrier. Demandez-lui, par exemple, « rassemble les actualités technologiques chaque matin à 9 h », ou utilisez l'interface de gestion des tâches planifiées. Les usages comprennent les résumés d'actualités, le tri du courrier, les rapports hebdomadaires, la surveillance de sites et les rappels. Les expressions Cron permettent une fréquence à la minute, à l'heure, au jour, à la semaine ou au mois. Une tâche déclenche une session Cowork ; son résultat s'affiche sur le bureau ou arrive sur le téléphone par messagerie.

## Intégration messagerie — contrôle depuis un téléphone

| Plateforme | Protocole | Description |
| --- | --- | --- |
| DingTalk | DingTalk Stream | Robot d'entreprise bidirectionnel |
| Feishu | Lark SDK | Robot d'application Feishu |
| Telegram | grammY | Intégration Bot API |
| Discord | discord.js | Intégration de bot Discord |
| NetEase IM | node-nim V2 SDK | Messagerie P2P |
| NetEase Bee | node-nim V2 SDK | Assistant numérique personnel |

Configurez le Token/Secret de la plateforme dans les Paramètres. Vous pourrez envoyer des instructions depuis votre téléphone, faire exécuter le travail sur le bureau et recevoir le résultat.

## Mémoire persistante

Le système de mémoire conserve vos informations et préférences entre sessions. Il **extrait automatiquement** des conversations le nom, la profession, la langue, le format, le style ou les outils utilisés. Une **demande explicite** telle que « souviens-toi que je préfère Markdown » est prise en compte avec une confiance plus élevée ; vous pouvez aussi **ajouter, modifier ou supprimer** des entrées dans les Paramètres. Après chaque tour, les éléments sont dédupliqués et fusionnés, puis transmis au contexte de l'Agent lors des sessions suivantes.

| Type d'extraction | Exemple | Confiance |
| --- | --- | --- |
| Profil personnel | Nom, profession | Élevée |
| Possessions et environnement | Animal, MacBook | Élevée |
| Préférences personnelles | Style concis, réponses en anglais | Moyenne à élevée |
| Préférences pour l'assistant | Sans émojis, code en TypeScript | Moyenne à élevée |
| Demandes explicites | « Souviens-toi de ceci » | Maximale |

| Paramètre | Description | Valeur par défaut |
| --- | --- | --- |
| Mémoire | Activer ou désactiver la fonction | Activée |
| Capture automatique | Extraire des souvenirs des conversations | Activée |
| Rigueur de capture | Stricte / standard / souple | Standard |
| Nombre maximal d'éléments injectés | 1 à 60 par session | 12 |

## Stockage des données

Toutes les données sont enregistrées localement dans `tianlai.sqlite`, dans le répertoire des données utilisateur. Les tables sont `kv` (configuration), `cowork_config` (répertoire de travail, prompt système, mode d'exécution), `cowork_sessions` (métadonnées de session), `cowork_messages` (historique) et `scheduled_tasks` (définitions des tâches planifiées).

## Modèle de sécurité

- **Isolation des processus** — Isolation de contexte active et intégration Node désactivée dans la fenêtre principale
- **Validation des permissions** — Approbation requise pour les appels d'outil
- **Exécution isolée** — VM Alpine Linux facultative
- **Protection des contenus** — Bac à sable HTML, DOMPurify et mode strict de Mermaid
- **Limites de l'espace de travail** — Opérations de fichiers restreintes au répertoire de travail désigné
- **Validation IPC** — Vérification des types pour les appels entre processus

## Technologies

Electron 40, React 18, TypeScript, Vite 5, Tailwind CSS 3, Redux Toolkit, Claude Agent SDK (Anthropic), sql.js, react-markdown, remark-gfm, rehype-katex, Mermaid et DOMPurify. La messagerie utilise dingtalk-stream, @larksuiteoapi/node-sdk, grammY et discord.js.

## Configuration

Les paramètres de l'application sont conservés dans la table SQLite `kv` et modifiables dans les Paramètres. La configuration Cowork comprend le répertoire de travail de l'Agent, un prompt système personnalisable et le mode d'exécution (`auto` / `local` / `sandbox`). L'interface de l'application prend actuellement en charge l'anglais et le chinois, sélectionnables dans les Paramètres. Cette traduction du README n'ajoute pas une langue à l'interface.

## Règles de développement

- TypeScript en mode strict, composants fonctionnels React et Hooks
- Indentation de 2 espaces, guillemets simples, points-virgules
- Composants en `PascalCase`, fonctions et variables en `camelCase`, slices Redux nommés `*Slice.ts`
- Privilégier Tailwind CSS aux styles CSS personnalisés
- Messages de commit au format `type: short imperative summary` (par exemple `feat: add artifact toolbar`)

## Contribuer

1. Forkez le dépôt.
2. Créez une branche : `git checkout -b feature/your-feature`.
3. Commitez vos modifications : `git commit -m 'feat: add something'`.
4. Poussez la branche : `git push origin feature/your-feature`.
5. Ouvrez une Pull Request.

Décrivez les changements, liez l'issue concernée le cas échéant, joignez des captures pour les modifications de l'interface et signalez les changements propres à Electron (IPC, stockage, fenêtres).

## Licences des modèles

La licence MIT couvre **uniquement le code source** de ce dépôt. Les modèles et voix livrés dans `public/models/` sont soumis à leurs propres conditions d'origine.

| Ressource | Emplacement | Conditions |
| --- | --- | --- |
| Voix TTS Piper `zh_CN-xiao_ya-medium` | `public/models/tts/vits-piper-zh_CN-xiao_ya-medium/` | Entraînée sur DataBaker BZNSYP ; **usage non commercial uniquement**. Voir `MODEL_CARD` dans ce dossier |
| Modèles ASR sherpa-onnx (`zipformer-wenetspeech`, `zipformer-small-ctc-zh`) | `public/models/asr/` | [WenetSpeech](https://github.com/wenet-e2e/WenetSpeech) renvoie à des conditions distinctes pour les données. Les droits précis sur ces poids et leur redistribution restent à vérifier |
| Encodeur de vérification vocale GE2E | `public/models/voiceprint/ge2e.onnx` | Exporté de poids préentraînés du projet MIT [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning) ; outil dans `docs/ge2e-onnx/` |

Avant de redistribuer ces ressources ou de les utiliser commercialement, consultez les conditions des jeux de données et obtenez les licences nécessaires. Avant de publier un fork ou une version, exécutez `npm run check:oss` et consultez la [liste de contrôle de publication](OPEN_SOURCE_CHECKLIST.md). Cet outil ne peut pas établir les droits sur les modèles, les illustrations de personnages, les polices ou l'ancien historique Git.

## Licence

[Licence MIT](LICENSE)

## Star History

[![GitHub Stars](https://img.shields.io/github/stars/kuan123/tianlai?style=social)](https://github.com/kuan123/tianlai/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=kuan123/tianlai&type=Date)](https://www.star-history.com/#kuan123/tianlai&Date)

---

Dérivé de LobsterAI de NetEase Youdao (MIT). Maintenu par la communauté Tianlai et ses contributeurs.
