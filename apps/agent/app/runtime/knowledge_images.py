"""估算图像消息预算并校验原图格式。"""
import base64
import binascii
import io
import math
import warnings

from PIL import Image

from app.runtime.errors import ModelError


def image_token_budget(data_url: str) -> int:
    try:
        header, encoded = data_url.split(',', 1)
        if header not in {"data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"} or len(encoded) > 14_000_000:
            raise ValueError("invalid image data")
        data = base64.b64decode(encoded, validate=True)
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                width, height = image.size
                if image.format not in {"PNG", "JPEG", "WEBP"} or width * height > 25_000_000:
                    raise ValueError("invalid image dimensions")
        # 按 Qwen 的 28 像素分块估算，附加协议预算；原图字节不重编码或缩放。
        scale = min(1, 3584 / max(width, height))
        return math.ceil(max(56, width * scale) / 28) * math.ceil(max(56, height * scale) / 28) + 1024
    except (ValueError, OSError, binascii.Error, Image.DecompressionBombWarning, Image.DecompressionBombError) as exc:
        raise ModelError("KNOWLEDGE_PROTOCOL_ERROR", "知识库原图格式或尺寸无效", 502) from exc


def budget_messages(messages):
    """Base64 不按文本 token 计费，图片预算由读取尺寸时单独计算。"""
    return [{**message, "content": [({"type": "image_url"} if part.get("type") == "image_url" else part)
                                    for part in message["content"]]} if isinstance(message.get("content"), list) else message
            for message in messages]
