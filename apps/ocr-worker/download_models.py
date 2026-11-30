"""下载既有 OCR Worker 所需的官方 Mobile 模型；启动服务时不下载。"""

import os
import shutil
import tarfile
import tempfile
import urllib.request
from pathlib import Path

from ocr_worker.engine import MODEL_FILES, MODEL_NAMES, validate_models


def main() -> None:
    root = Path(os.environ.get("OCR_MODEL_DIR", str(Path.home() / ".paddlex" / "official_models")))
    root.mkdir(parents=True, exist_ok=True)
    for name in MODEL_NAMES:
        target = root / name
        if all((target / filename).is_file() and (target / filename).stat().st_size for filename in MODEL_FILES):
            print(f"{name}: already installed")
            continue
        url = f"https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/{name}_infer.tar"
        with tempfile.TemporaryDirectory(prefix="minicoze-ocr-") as staging:
            archive = Path(staging) / "model.tar"
            with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as output:
                shutil.copyfileobj(response, output)
            with tarfile.open(archive) as bundle:
                bundle.extractall(Path(staging) / "model", filter="data")
            model = next((Path(staging) / "model").rglob("inference.pdiparams")).parent
            target.mkdir(exist_ok=True)
            for filename in MODEL_FILES:
                shutil.copy2(model / filename, target / filename)
        print(f"{name}: installed")
    validate_models(root)
    print("OCR models ready")


if __name__ == "__main__":
    main()
