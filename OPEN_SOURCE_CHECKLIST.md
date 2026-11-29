# Open-source release checklist / 开源发布检查清单

Tianlai is derived from NetEase Youdao LobsterAI. Preserve the upstream MIT copyright notice in `LICENSE` and verify attribution against the exact upstream revision used for the fork. The MIT grant in this repository covers source code; it does not grant rights to every bundled asset.

天籁基于网易有道 LobsterAI。请保留 `LICENSE` 中的上游版权声明，并按实际使用的上游版本核对署名。本仓库的 MIT 授权不自动覆盖随包发布的所有素材。

## Before making the repository or a release public

1. Review **the full Git history**, not just the current tree, for API keys, tokens, passwords, private documents, personal names, internal endpoints, and exported provider configuration. If a credential was ever committed, revoke or rotate it. A later deletion does not erase it from existing clones.
2. Run `npm run check:oss`, `npm run lint`, `npm run build`, and `npm run compile:electron` on a clean checkout. Commit a generated `package-lock.json` and prefer `npm ci` for CI and releases.
3. Verify the right to redistribute each file under `public/models/`, `public/backgrounds/`, `build/icons/`, `SKILLs/`, and bundled fonts. Keep required attribution and license texts with the assets. Remove or replace assets whose provenance cannot be established.
4. In particular, compare the bundled Piper `zh_CN-xiao_ya-medium` voice with its [upstream model card](https://huggingface.co/rhasspy/piper-voices/blob/main/zh/zh_CN/xiao_ya/medium/MODEL_CARD), which names the DataBaker dataset and a non-commercial restriction. For the ASR models, check the [WenetSpeech project](https://github.com/wenet-e2e/WenetSpeech): its repository license applies to project code, while its README directs users to separate dataset terms. Confirm the exact model weights' own provenance and whether source and installer redistribution are allowed.
5. Review character art and names in `public/models/pets/` and VRM files for copyright and trademark permissions. Do not assume that generating or editing a sprite grants rights to a recognizable third-party character.
6. Test a clean install and first launch without private environment files. Check that the default model and voice still work and that local user data is stored outside the repository.
7. Run `npm audit --omit=dev` and triage each remaining production vulnerability. The current `xlsx` spreadsheet preview, `extract-zip`, Electron, and QQ SDK dependency tree still need review; a passing build does not resolve those advisories.
8. Migrate the seven legacy utility windows with `nodeIntegration: true` and `contextIsolation: false` to narrow preload bridges. Until then, avoid rendering untrusted HTML in those windows and keep their navigation and popup guards in place.

## 检查范围说明

`npm run check:oss` 检查当前工作树中部分敏感模式及中英文词条对应关系，不是全面的凭据扫描或法律许可结论。发布前还须人工检查二进制素材、依赖许可、Git 历史和安装包内容。
