"""Studio's single, offline MLX worker. Only structured replies go to stdout."""
import ctypes
import gc
from pathlib import Path
import json
import os
import signal
import sys
import time

import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.models.base import create_attention_mask
from mlx_lm.models.cache import ConcatenateKVCache
from mlx_lm.utils import load_model
from tokenizers import Tokenizer
from mlx_lm.tuner.utils import load_adapters, remove_lora_layers

model = tokenizer = None
mx.set_cache_limit(48 * 1024**2)
system = ctypes.CDLL(None)
personal = False


def select_adapter(enabled):
    # Requests are serialized and each generation has a fresh KV cache.
    # MLX keeps the original linear layers under the LoRA wrappers.
    global personal
    if enabled == personal:
        return
    if enabled:
        try:
            load_adapters(model, sys.argv[2])
            model.eval()
        except Exception:
            remove_lora_layers(model)
            raise
    else:
        remove_lora_layers(model)
    personal = enabled


def memory():
    # macOS rusage_info_v4: footprint includes memory charged for Metal allocations.
    stats = (ctypes.c_uint64 * 64)()
    if system.proc_pid_rusage(os.getpid(), 4, ctypes.byref(stats)) != 0:
        return {}
    return {"bytes": stats[9], "peak": stats[30], "rss": stats[8]}


def cancel(*_):
    global cancelled
    cancelled = True


ranker = None


def hidden_states(net, ids, cache):
    # Evaluate the pinned Qwen3 blocks in small groups. MLX otherwise keeps
    # intermediate allocations for the whole graph alive on unified memory.
    h = net.embed_tokens(ids)
    mask = create_attention_mask(h, cache[0])
    stride = 4 if ids.size <= 192 else 2
    for i, (layer, state) in enumerate(zip(net.layers, cache)):
        h = layer(h, mask, state)
        if (i + 1) % stride == 0:
            mx.eval(h)
    return net.norm(h)


def rank(request):
    global ranker, model, tokenizer, personal
    if model is not None:
        model = tokenizer = None
        personal = False
        gc.collect()
        mx.clear_cache()
    mx.reset_peak_memory()
    if ranker is None:
        root = Path(sys.argv[1]).parent / "reranker"
        # No chat template, automatic special tokens or detokenizer for ranking.
        ranker = load_model(root)[0], Tokenizer.from_file(str(root / "tokenizer.json"))
    net, codec = ranker

    def encode(text):
        return codec.encode(text, add_special_tokens=False).ids
    # Qwen3-Reranker classifies by the last yes/no logits. The pinned
    # checkpoint ties its output weights to the input embeddings.
    labels = net.model.embed_tokens(mx.array([encode(word)[0] for word in ("no", "yes")]))
    query = encode(request["query"])
    if len(query) > 256:
        query = query[:160] + query[-96:]
    prefix = encode(
        '<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the '
        'Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n'
        '<|im_start|>user\n<Instruct>: Retrieve project code relevant to the developer request\n<Query>: '
    ) + query + encode("\n<Document>: ")
    suffix = encode("<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n")
    docs = [encode(doc)[:72] + suffix for doc in request["documents"]]
    # Evaluate the identical question once. Right padding comes after the
    # scored token, so causal attention never includes it in the score.
    cache = [ConcatenateKVCache() for _ in net.layers]
    mx.eval(hidden_states(net.model, mx.array([prefix]), cache))
    if cancelled:
        return dict(scores=[])
    count = len(docs)
    for layer in cache:
        layer.state = tuple(mx.broadcast_to(x, (count, *x.shape[1:])) for x in layer.state)
    width = max(map(len, docs))
    ids = mx.array([doc + [0] * (width - len(doc)) for doc in docs])
    hidden = hidden_states(net.model, ids, cache)[mx.arange(count), mx.array([len(doc)-1 for doc in docs])]
    logits = hidden.astype(mx.float32) @ labels.astype(mx.float32).T
    scores = (logits[:, 1] - logits[:, 0]).tolist()
    return dict(scores=scores, input=len(prefix) * count + sum(map(len, docs)),
                evaluated=len(prefix) + count * width, tokens=0,
                generationMs=round(1000 * (time.monotonic() - start)), mlxPeak=mx.get_peak_memory())


signal.signal(signal.SIGUSR1, cancel)
for line in sys.stdin:
    try:
        request = json.loads(line)
        cancelled = False
        print('{"started":true}', flush=True)
        start = time.monotonic()
        if "documents" in request:
            result = rank(request)
            mx.clear_cache()
            print(json.dumps({**result, **memory()}), flush=True)
            continue
        # Jobs are serialized. Drop the previous model before loading the next.
        if ranker is not None:
            ranker = None
            gc.collect()
            mx.clear_cache()
        if model is None:
            model, tokenizer = load(sys.argv[1])
        if request.get("warm"):
            # Load weights only. No tokenizer input, adapter or generation.
            mx.clear_cache()
            print('{"warmed":true}', flush=True)
            continue
        select_adapter(request["personal"])
        prompt = tokenizer.apply_chat_template(
            request["messages"], add_generation_prompt=True, enable_thinking=False,
            tokenize=False,
        )
        tokens = tokenizer.encode(prompt + request.get("prefix",""), add_special_tokens=False)
        # Bound prefill memory on small Macs. Keep the system instruction and
        # the current question when a long side thread fills the window.
        clipped = request.get("side", False) and len(tokens) > 32768
        if clipped:
            tokens = tokens[:128] + tokens[-32640:]
        if not request.get("side") and len(tokens) > (32768 if request.get("compact") else 3072):
            raise ValueError("Input too long")
        output = ""
        first = None
        mx.reset_peak_memory()
        # Long summaries otherwise allocate a large prompt activation buffer
        # while the editor and project engine are still resident.
        prefill = {"prefill_step_size": 512} if request.get("compact") else {}
        for step in stream_generate(model, tokenizer, tokens, max_tokens=request["limit"], **prefill):
            if cancelled:
                break
            if first is None:
                first = time.monotonic()
            output += step.text
            if request["single"] and "\n" in output.strip("\n "):
                break
        elapsed = time.monotonic() - start
        result = dict(text=output, personal=personal, clipped=clipped, tokens=step.generation_tokens, input=len(tokens),
                      firstMs=round(1000 * ((first or start) - start)),
                      generationMs=round(elapsed * 1000), mlxPeak=mx.get_peak_memory(),
                      truncated=step.finish_reason == "length")
        del step
        mx.clear_cache()
        print(json.dumps({**result, **memory()}), flush=True)
    except Exception as error:
        print(json.dumps({"error": type(error).__name__}), flush=True)
