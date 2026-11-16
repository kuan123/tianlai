"""
Load the GE2E speaker encoder (SpeakerEncoder) from the `encoder` package and export it to ONNX.

Input shape:  (batch_size, n_frames, mel_n_channels=40)  -- float32
Output shape: (batch_size, model_embedding_size=256)     -- float32
"""

import os
import sys
import torch

# Ensure the ge2e/ directory is importable so `encoder.*` works
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from encoder.model import SpeakerEncoder  # noqa: E402
import encoder.params_model as _params_model  # noqa: E402,F401  (consumed by model.py via star import)
import encoder.params_data  as _params_data   # noqa: E402,F401  (consumed by model.py via star import)

# Re-export names so the rest of this script can read them as plain attributes
mel_n_channels       = _params_data.mel_n_channels
inference_n_frames   = _params_data.inference_n_frames
model_embedding_size = _params_model.model_embedding_size

WEIGHTS_PATH = os.path.join(SCRIPT_DIR, "encoder.pt")
ONNX_PATH    = os.path.join(SCRIPT_DIR, "encoder.onnx")


def build_model() -> SpeakerEncoder:
    device = torch.device("cpu")
    loss_device = torch.device("cpu")
    model = SpeakerEncoder(device, loss_device)
    checkpoint = torch.load(WEIGHTS_PATH, map_location=device, weights_only=False)
    model.load_state_dict(checkpoint["model_state"])
    model.eval()
    step = checkpoint.get("step", -1)
    print(f"[info] loaded weights: {WEIGHTS_PATH} (step={step})")
    return model


def export_onnx(model: SpeakerEncoder, onnx_path: str) -> None:
    n_frames = int(inference_n_frames)
    batch_size = 1

    dummy = torch.randn(batch_size, n_frames, int(mel_n_channels), dtype=torch.float32)
    print(f"[info] dummy input shape: {tuple(dummy.shape)} (batch=1, n_frames={n_frames}, n_mels={mel_n_channels})")

    # Use `dynamo=False` to fall back to the legacy TorchScript-based ONNX exporter
    # (avoids torch.export / dynamo issues with LSTM cells).
    torch.onnx.export(
        model,
        dummy,
        onnx_path,
        input_names=["mel_spectrogram"],
        output_names=["embedding"],
        dynamic_axes={
            "mel_spectrogram": {0: "batch_size", 1: "n_frames"},
            "embedding":       {0: "batch_size"},
        },
        opset_version=14,
        do_constant_folding=True,
        dynamo=False,
    )
    print(f"[info] exported ONNX model -> {onnx_path}")


def main() -> None:
    model = build_model()
    export_onnx(model, ONNX_PATH)

    size_mb = os.path.getsize(ONNX_PATH) / (1024 * 1024)
    print(f"[info] ONNX size: {size_mb:.2f} MB")
    print(f"[info] expected embedding dim: {model_embedding_size}")


if __name__ == "__main__":
    main()
