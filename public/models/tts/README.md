# Piper 离线 TTS 音色（sherpa-onnx VITS）

一音色一目录，含模型文件与可选元数据 `voice.json`。注册表由目录扫描动态生成
（`src/main/libs/piperVoiceService.ts`），增删目录约 1s 内热刷新（设置页音色网格、
角色音色下拉即时更新）。

## 目录结构

```
public/models/tts/<dir>/
├── voice.json          # 可选：元数据（缺失时按默认值收编，voiceId 回落目录名）
├── *.onnx              # 必需：VITS 模型（目录内唯一 .onnx）
├── tokens.txt          # 必需：词表
├── lexicon.txt         # 二选一：拼音前端（lexicon 体系音色）
└── espeak-ng-data/     # 二选一：espeak 前端（如 huayan）
```

lexicon.txt 与 espeak-ng-data 均缺失的目录不收编。

## voice.json 字段（宽松解析，不认识的字段忽略）

| 字段 | 类型 | 缺省值 | 说明 |
|------|------|--------|------|
| `voiceId` | string | 目录名 | 音色唯一 id（**限字母数字下划横线**；建议 `piper_` 前缀以正确路由离线引擎） |
| `name` / `nameEn` | string | 目录名 | 中/英文显示名 |
| `description` / `descriptionEn` | string | 无 | 音色描述（设置页卡片副标题） |
| `gender` | `male` \| `female` \| `child` | 无 | 性别徽标 |

## 用户自定义音色

放入用户目录即可（无需动安装目录），与内置目录同结构：

```
Windows: %APPDATA%/tianlai/tts/<dir>/{*.onnx, tokens.txt, lexicon.txt|espeak-ng-data/, voice.json?}
macOS:   ~/Library/Application Support/tianlai/tts/<dir>/...
Linux:   ~/.config/tianlai/tts/<dir>/...
```

- 同 `voiceId` 的用户音色覆盖内置；删除目录即从列表移除，全局选中音色失效自动回落默认音色
  （角色级引用由合成报错与引擎校验自然兜底）
- FST 文本规整（手机号/日期/数字读法）无需自带：音色目录缺 `*.fst` 时自动借用
  同根目录其他音色，再兜底借用内置根目录
- 模型可从 Piper 官方 release 下载（zh_CN 系列即本布局），或用 piper 训练/微调导出

## 内置音色清单

安装包瘦身（models 子模块化）后默认安装只随包分发：

| 目录 | voiceId | 前端 | 说明 |
|------|---------|------|------|
| `vits-piper-zh_CN-xiao_ya-medium` | `piper_xiaoya` | lexicon | 女声，自然亲和（默认） |

其余音色（`vits-piper-zh_CN-chaowen-medium` 超文、`vits-piper-zh_CN-huayan-medium`
Huayan）移至 models 子模块 `精选模型/tts/`，随全量包
（`Tianlai-Setup-*-x64-full.exe`）内置；也可手动拷入上方用户目录启用。
