# Builds the Recipe page's model (recipe-finder.js, recipe-worker.js) from OpenCLIP's ViT-B/32, taught on LAION-2B
# (laion2b_e16, MIT), as two ONNX files and a list:
#
#   recipe1-eyes.onnx    a picture (1 x 3 x 224 x 224, as OpenCLIP prepares it) -> 512 numbers, its weights in 8 bits
#   recipe1-words.onnx   a phrase's 77 word pieces -> 512 numbers, its weights in 4 bits (their table in 8)
#   recipe1-pieces.txt   the word pieces' merges, a line each (OpenAI's CLIP's, MIT; recipe-core.js's Pieces reads them)
#
# and the first two again in parts of 8 MB (<name>.part1, ...), which phones and the website download. All of it goes on
# the recipe-models-1 release; sentry-models.js names each file with its size and SHA-256, which this prints.
#
# Needs Python 3 with: open_clip_torch==4.3.0 torch==2.16.0 onnx==1.24.0 onnxruntime==1.32.0 onnxscript
#   python scripts/build-recipe-models.py OUT_DIR
#
# Tried on one real cooking video (3.5 minutes, 6 steps; 2026-12-28), a picture every 2 s: five steps of six found, the same
# as before it was made smaller. ViT-B/16 found all six whole, five made as small, and takes four times as long a picture.
# In 4 bits the eyes would be 32 MB less, but take three times as long in ONNX Runtime's WebAssembly build.
import gzip, hashlib, os, sys, tempfile, urllib.request

import onnx
import open_clip
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

WEIGHTS = "https://github.com/mlfoundations/open_clip/releases/download/v0.2-weights/vit_b_32-laion2b_e16-af8dbd0c.pth"
WEIGHTS_SHA256 = "af8dbd0c4bf1654db018a2a70fd839c3a6e79d2fdac33303f06d0d8aae16a65c"
PART = 8 * 1024 * 1024


class Meaning(torch.nn.Module):
    def __init__(self, model, way):
        super().__init__()
        self.model, self.way = model, way

    def forward(self, x):
        return torch.nn.functional.normalize(getattr(self.model, self.way)(x), dim=-1)


def main(out):
    os.makedirs(out, exist_ok=True)
    with tempfile.TemporaryDirectory() as work:
        weights = os.path.join(work, "weights.pth")
        urllib.request.urlretrieve(WEIGHTS, weights)
        with open(weights, "rb") as f:
            if hashlib.sha256(f.read()).hexdigest() != WEIGHTS_SHA256:
                sys.exit("OpenCLIP's weights aren't the ones this was written for.")
        model, _, _ = open_clip.create_model_and_transforms("ViT-B-32", pretrained=weights, weights_only=False)
        model.eval()
        for p in model.parameters():
            p.requires_grad_(False)
        whole = {k: os.path.join(work, f"{k}.onnx") for k in ("eyes", "words", "table")}
        kind = dict(output_names=["meaning"], opset_version=17, dynamo=False)
        torch.onnx.export(Meaning(model, "encode_image"), (torch.zeros(1, 3, 224, 224),), whole["eyes"], input_names=["picture"], **kind)
        torch.onnx.export(Meaning(model, "encode_text"), (torch.zeros(1, 77, dtype=torch.long),), whole["words"], input_names=["pieces"], **kind)
        quantize_dynamic(whole["eyes"], os.path.join(out, "recipe1-eyes.onnx"), weight_type=QuantType.QUInt8,
                         op_types_to_quantize=["MatMul", "Gather", "Gemm"], extra_options={"MatMulConstBOnly": True})
        quantize_dynamic(whole["words"], whole["table"], weight_type=QuantType.QUInt8, op_types_to_quantize=["Gather"])
        small = MatMulNBitsQuantizer(onnx.load(whole["table"]), bits=4, block_size=32, is_symmetric=True, accuracy_level=4)
        small.process()
        small.model.save_model_to_file(os.path.join(out, "recipe1-words.onnx"), False)
    merges = gzip.open(os.path.join(os.path.dirname(open_clip.__file__), "bpe_simple_vocab_16e6.txt.gz")).read().decode("utf-8").split("\n")
    with open(os.path.join(out, "recipe1-pieces.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(merges[1:49152 - 256 - 2 + 1]) + "\n")
    for name in ("recipe1-eyes.onnx", "recipe1-words.onnx", "recipe1-pieces.txt"):
        with open(os.path.join(out, name), "rb") as f:
            data = f.read()
        print(name, len(data), hashlib.sha256(data).hexdigest())
        if name.endswith(".onnx"):
            for i in range(0, len(data), PART):
                with open(os.path.join(out, f"{name}.part{i // PART + 1}"), "wb") as f:
                    f.write(data[i:i + PART])


if __name__ == "__main__":
    main(sys.argv[1])
