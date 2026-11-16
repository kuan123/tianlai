# 本地 ASR 模型（sherpa-onnx）

一模型一目录，含模型文件与可选元数据 `asr.json`。注册表由目录扫描动态生成
（`src/main/libs/asrModelService.ts`），增删目录约 1s 内热刷新（设置页模型下拉即时更新）。

## 目录结构

```
public/models/asr/<id>/
├── asr.json                                # 可选：元数据（缺失时按默认值收编）
├── tokens.txt                              # 必需：词表
├── encoder-*.int8.onnx                     # transducer 布局：三件套
│   decoder-*.onnx
│   joiner-*.int8.onnx
└── model.int8.onnx                         # CTC 布局：单文件（文件名 model*.onnx）
```

布局自动识别（无需在 json 声明）：目录含 encoder/decoder/joiner 即 transducer，
含单个 `model*.onnx` 即 CTC；两者必需 `tokens.txt`，缺文件不收编。

## asr.json 字段（宽松解析，不认识的字段忽略）

| 字段 | 类型 | 缺省值 | 说明 |
|------|------|--------|------|
| `name` / `nameEn` | string | 目录名 | 中/英文显示名（设置页模型下拉、时间线记录） |
| `description` / `descriptionEn` | string | 无 | 模型描述（下拉项副标题） |
| `hotwords` | boolean | transducer 为 true，CTC 为 false | 是否显示热词设置区 |

## 用户自定义模型

放入用户目录即可（无需动安装目录），与内置目录同结构：

```
Windows: %APPDATA%/tianlai/asr/<id>/{模型文件, tokens.txt, asr.json?}
macOS:   ~/Library/Application Support/tianlai/asr/<id>/...
Linux:   ~/.config/tianlai/asr/<id>/...
```

- `id` 取目录名（`asr.json` 的 id 字段不参与，目录名即模型 id，进入配置与时间线记录）
- 与内置模型同名目录时用户覆盖内置；删除目录即从列表移除，选中项失效自动回落默认模型
- 建议直接使用 sherpa-onnx 官方发布的 zipformer 系列 onnx 导出（int8 量化版体积小、速度快）

## 内置模型清单

安装包瘦身（models 子模块化）后默认安装只随包分发：

| 目录 | 布局 | 热词 | 说明 |
|------|------|------|------|
| `zipformer-wenetspeech` | transducer | 支持 | 全字词表，生僻字覆盖最好（默认语音输入模型） |
| `zipformer-small-ctc-zh` | CTC | 不支持 | 体量最小、长音频转写最快（默认会议转写模型） |

其余模型（`zipformer-multi-zh-hans` 精度中文、`zipformer-small-bilingual-zh-en`
中英混说）移至 models 子模块 `精选模型/asr/`，随全量包
（`Tianlai-Setup-*-x64-full.exe`）内置；也可手动拷入上方用户目录启用。
