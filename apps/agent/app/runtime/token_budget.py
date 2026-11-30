"""预览和执行共用计数；已缓存的官方 tokenizer 不产生运行时网络请求。"""
import json
from functools import lru_cache

from app.runtime.knowledge_images import budget_messages, image_token_budget


@lru_cache(maxsize=8)
def tokenizer(model):
    repo = ('deepseek-ai/DeepSeek-V3' if 'deepseek-v3' in model.lower()
            else 'Qwen/Qwen3-VL-8B-Instruct' if 'qwen3-vl' in model.lower() else None)
    if repo is None:
        return None
    from huggingface_hub import hf_hub_download
    from huggingface_hub.errors import LocalEntryNotFoundError
    from tokenizers import Tokenizer
    try:
        path = hf_hub_download(repo, 'tokenizer.json', local_files_only=True)
    except LocalEntryNotFoundError:
        return None
    return Tokenizer.from_file(path)


def text_tokens(text, model=''):
    encoder = tokenizer(model)
    return len(encoder.encode(text, add_special_tokens=False).ids) if encoder else len(text.encode('utf-8'))


def context_tokens(messages, tools=(), model=''):
    wire_tools = [{'type': 'function', 'function': {'name': t.name, 'description': t.description, 'parameters': t.parameters}} for t in tools]
    text = json.dumps({'messages': budget_messages(messages), 'tools': wire_tools}, ensure_ascii=False)
    images = {part['image_url']['url'] for m in messages if isinstance(m.get('content'), list)
              for part in m['content'] if part.get('type') == 'image_url'}
    return text_tokens(text, model) + sum(image_token_budget(url) for url in images)


def usage_snapshot(messages, tools, model, limit, output, *, source='estimated', actual=None, compressed=False):
    used = actual if actual is not None else context_tokens(messages, tools, model)
    return {'usedTokens': used, 'maxTokens': limit, 'reservedOutputTokens': output,
            'source': source, 'compressed': compressed}
