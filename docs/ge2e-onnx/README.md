# GE2E 说话人编码器 (ONNX)

来自 [CorentinJ/Real-Time-Voice-Cloning](https://github.com/CorentinJ/Real-Time-Voice-Cloning) 的 GE2E (Generalized End-to-End) 说话人编码器，源自论文 [*Generalized End-To-End Loss for Speaker Verification*](https://arxiv.org/pdf/1710.10467.pdf)。

## 文件清单

| 文件              | 大小     | 说明                                                                  |
| ----------------- | -------- | --------------------------------------------------------------------- |
| `encoder.onnx`    | ~5.4 MB  | **主交付物**：转换后的 ONNX 模型 (opset 14)                           |
| `export_onnx.py`  | -        | PyTorch → ONNX 导出脚本                                               |
| `verify_onnx.py`  | -        | ONNX 验证脚本（结构检查 + 数值对比 + L2 归一化校验）                  |
| `encoder/`        | -        | 模型定义源码 (`model.py`, `params_model.py`, `params_data.py`, ...)   |

原始 PyTorch 权重 `encoder.pt`（~17 MB）不入库，导出时按下方「复现 / 下载源」自行下载。

## 模型规格

- **输入** `mel_spectrogram`: `(batch_size, n_frames, 40)`，`float32`
  - `batch_size` 与 `n_frames` 为动态维度
  - 典型 `n_frames=80`（对应 800ms 语音片段，16 kHz 采样率）
- **输出** `embedding`: `(batch_size, 256)`，`float32`，已 L2 归一化 (`||e|| ≈ 1`)
- **结构**：`LSTM(40→256, 3 layers) → Linear(256→256) → ReLU → L2-normalize`
- **opset**: 14
- **IR version**: 7
- **生产者**: PyTorch 2.12.1

## 使用示例

```python
import numpy as np
import onnxruntime as ort

sess = ort.InferenceSession("encoder.onnx", providers=["CPUExecutionProvider"])
mel = np.random.randn(1, 80, 40).astype(np.float32)   # (B, T, n_mels)
emb = sess.run(["embedding"], {"mel_spectrogram": mel})[0]
print(emb.shape)  # (1, 256), ||emb[0]|| ≈ 1.0
```

## 验证结果（`verify_onnx.py`）

```
B=1 T=80   shape=(1, 256)   max_abs=3.65e-07   ||torch||=1.0000   ||ort||=1.0000
B=4 T=80   shape=(4, 256)   max_abs=6.11e-07   ||torch||=1.0000   ||ort||=1.0000
B=1 T=160  shape=(1, 256)   max_abs=9.09e-07   ||torch||=1.0000   ||ort||=1.0000
```

数值误差 < 1e-6，L2 归一化属性保留（`||embedding|| ≈ 1.0`）。

## 重新生成

```bash
cd ge2e
python3 export_onnx.py     # 生成 encoder.onnx
python3 verify_onnx.py     # 验证 ONNX 数值一致性
```

## 复现 / 下载源

- 权重：`https://hf-mirror.com/CorentinJ/SV2TTS/resolve/main/encoder.pt`
- 模型定义：`https://github.com/CorentinJ/Real-Time-Voice-Cloning/tree/master/encoder`
