"""
Validate the exported GE2E ONNX model:

  1. `onnx.checker.check_model`     - structural validation
  2. `onnxruntime` inference         - numerical sanity
  3. Compare against PyTorch output  - max abs / mean abs error
  4. Check L2 normalization property - ||embedding|| should be ~1
  5. Multi-batch + variable length  - confirm dynamic axes work
"""

import os
import sys
import numpy as np
import onnx
import onnxruntime as ort
import torch

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from encoder.model import SpeakerEncoder  # noqa: E402
import encoder.params_model as _pm  # noqa: E402
import encoder.params_data  as _pd  # noqa: E402

ONNX_PATH = os.path.join(SCRIPT_DIR, "encoder.onnx")
WEIGHTS_PATH = os.path.join(SCRIPT_DIR, "encoder.pt")

torch.manual_seed(0)
np.random.seed(0)


def check_structure() -> None:
    print("=== onnx.checker.check_model ===")
    model = onnx.load(ONNX_PATH)
    onnx.checker.check_model(model)
    print(f"  ir_version={model.ir_version}, opset={model.opset_import[0].version}, producer={model.producer_name}")
    print("  inputs :", [(i.name, [d.dim_value or d.dim_param for d in i.type.tensor_type.shape.dim]) for i in model.graph.input])
    print("  outputs:", [(o.name, [d.dim_value or d.dim_param for d in o.type.tensor_type.shape.dim]) for o in model.graph.output])


def load_torch() -> SpeakerEncoder:
    model = SpeakerEncoder(torch.device("cpu"), torch.device("cpu"))
    ckpt = torch.load(WEIGHTS_PATH, map_location="cpu", weights_only=False)
    model.load_state_dict(ckpt["model_state"])
    model.eval()
    return model


def make_input(batch: int, n_frames: int) -> np.ndarray:
    return np.random.randn(batch, n_frames, _pd.mel_n_channels).astype(np.float32)


def run_torch(model: SpeakerEncoder, x: np.ndarray) -> np.ndarray:
    with torch.no_grad():
        out = model(torch.from_numpy(x))
    return out.numpy()


def run_ort(x: np.ndarray) -> np.ndarray:
    sess = ort.InferenceSession(ONNX_PATH, providers=["CPUExecutionProvider"])
    return sess.run(["embedding"], {"mel_spectrogram": x})[0]


def compare(label: str, a: np.ndarray, b: np.ndarray) -> dict:
    diff = np.abs(a - b)
    return {
        "label":   label,
        "shape":   tuple(a.shape),
        "max_abs": float(diff.max()),
        "mean_abs": float(diff.mean()),
        "torch_norm": float(np.linalg.norm(a, axis=1).mean()),
        "ort_norm":   float(np.linalg.norm(b, axis=1).mean()),
    }


def main() -> None:
    check_structure()

    print("\n=== torch vs onnxruntime comparison ===")
    model = load_torch()

    # Case 1: typical inference shape (B=1, T=80)
    x1 = make_input(1, _pd.inference_n_frames)
    r1 = compare("B=1 T=80", run_torch(model, x1), run_ort(x1))

    # Case 2: typical batched (B=4, T=80)
    x2 = make_input(4, _pd.inference_n_frames)
    r2 = compare("B=4 T=80", run_torch(model, x2), run_ort(x2))

    # Case 3: longer utterance (B=1, T=160 == partials_n_frames)
    x3 = make_input(1, _pd.partials_n_frames)
    r3 = compare("B=1 T=160", run_torch(model, x3), run_ort(x3))

    for r in (r1, r2, r3):
        print(f"  {r['label']:>10s}  shape={r['shape']}  "
              f"max_abs={r['max_abs']:.3e}  mean_abs={r['mean_abs']:.3e}  "
              f"||torch||={r['torch_norm']:.4f}  ||ort||={r['ort_norm']:.4f}")

    # Acceptance: max_abs < 1e-3, ||embedding|| close to 1
    for r in (r1, r2, r3):
        assert r["max_abs"] < 1e-3, f"numerical mismatch: {r}"
        assert abs(r["ort_norm"] - 1.0) < 1e-3, f"not L2-normalized: {r}"

    print("\n[ok] all checks passed: ONNX output matches PyTorch within 1e-3 and is L2-normalized.")


if __name__ == "__main__":
    main()
