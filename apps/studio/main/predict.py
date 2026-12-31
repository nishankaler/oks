"""Studio's single, offline MLX worker. Only structured replies go to stdout."""
import ctypes
import json
import os
import signal
import sys
import time

import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.models.cache import ConcatenateKVCache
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


def rank(request):
    global ranker
    mx.reset_peak_memory()
    if ranker is None:
        ranker = load(os.path.join(os.path.dirname(sys.argv[1]), "reranker"))
    net, codec = ranker
    # Qwen3-Reranker classifies by the last yes/no logits. The pinned
    # checkpoint ties its output weights to the input embeddings.
    labels = net.model.embed_tokens(mx.array([codec.encode(word)[0] for word in ("no", "yes")]))
    query = codec.encode(request["query"])
    if len(query) > 256:
        query = query[:160] + query[-96:]
    prefix = codec.encode(
        '<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the '
        'Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n'
        '<|im_start|>user\n<Instruct>: Retrieve project code relevant to the developer request\n<Query>: '
    ) + query + codec.encode("\n<Document>: ")
    suffix = codec.encode("<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n")
    docs = [codec.encode(doc)[:72] + suffix for doc in request["documents"]]
    # Evaluate the identical question once. Right padding comes after the
    # scored token, so causal attention never includes it in the score.
    cache = [ConcatenateKVCache() for _ in net.layers]
    mx.eval(net.model(mx.array([prefix]), cache=cache))
    if cancelled:
        return dict(scores=[])
    count = len(docs)
    for layer in cache:
        layer.state = tuple(mx.broadcast_to(x, (count, *x.shape[1:])) for x in layer.state)
    width = max(map(len, docs))
    ids = mx.array([doc + [0] * (width - len(doc)) for doc in docs])
    hidden = net.model(ids, cache=cache)[mx.arange(count), mx.array([len(doc)-1 for doc in docs])]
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
        # File ranking needs only the reranker. Load the text model on its own first use.
        if model is None:
            model, tokenizer = load(sys.argv[1])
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
        for step in stream_generate(model, tokenizer, tokens, max_tokens=request["limit"]):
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
