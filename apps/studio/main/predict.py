"""Studio's single, offline MLX worker. Only structured replies go to stdout."""
import ctypes
import json
import os
import signal
import sys
import time

import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.tuner.utils import load_adapters, remove_lora_layers

model, tokenizer = load(sys.argv[1])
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


signal.signal(signal.SIGUSR1, cancel)
for line in sys.stdin:
    try:
        request = json.loads(line)
        cancelled = False
        print('{"started":true}', flush=True)
        start = time.monotonic()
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
        if not request.get("side") and len(tokens) > 3072:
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
