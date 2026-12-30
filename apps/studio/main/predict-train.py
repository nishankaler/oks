"""Train a next-prompt adapter in memory from one explicitly selected local history."""
import json
import math
import os
from pathlib import Path
import random
import re
import statistics
import sys

MINIMUM = 24
LIMIT = 192
EPOCHS = 6
SENSITIVE = re.compile(
    r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]|<\||"
    r"(?:openkey_p1|ok_live_p1)\.|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ)[\w./+=-]{10,}|"
    r"(?:password|passphrase|api[_ -]?key|secret|auth(?:orization)?|token|cookie)\s*[\"']?\s*[:=]\s*\S{4,}|"
    r"\bbearer\s+\S{5,}|-----BEGIN |[a-z0-9+/=-]{32,}|[^\s@]{1,128}@[^\s@]+\.\w+|"
    r"\b(?:credit card|social security|my address|my phone|access code|bank account|seed phrase)\b|"
    r"<(?:environment_context|turn_aborted|system-reminder|command-name|local-command-stdout)|\[REDACTED\]", re.I
)
ACTION = re.compile(
    r"\b(delete|deploy|publish|push|purchase|pay|transfer|approve|authorize|sudo|wipe|merge|"
    r"commit and|rm -rf|send (?:it|this|the) (?:to|email)|install and run)\b", re.I
)
PRIVATE = re.compile(
    r"(?:https?://|file://|(?<!\w)/(?:Users|private|Volumes|tmp|var)/|~/)\S+|"
    r"\+?\d[\d .()\-]{6,}\d|\b" + re.escape(Path.home().name) + r"\b", re.I
)


def emit(phase, **counts):
    print(json.dumps(dict(phase=phase, **counts)), flush=True)


def fail(code, examples=0):
    emit("error", code=code, examples=examples)
    raise SystemExit(1)


def records(path, source):
    with path.open("rb") as stream:
        while line := stream.readline(1024 * 1024):
            # Skip large embedded attachments without decoding them into memory.
            if len(line) == 1024 * 1024 and not line.endswith(b"\n"):
                while line and not line.endswith(b"\n"):
                    line = stream.readline(1024 * 1024)
                yield {}
                continue
            if source == "codex" and not any(key in line[:160] for key in (b'"event_msg"', b'"session_meta"')):
                continue
            try:
                row = json.loads(line)
                yield row if isinstance(row, dict) else {}
            except (ValueError, RecursionError):
                yield {}


def visible(content, user=False):
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    text = []
    for part in content:
        if isinstance(part, dict) and part.get("type") in ("text", "Text") and isinstance(part.get("text"), str):
            text.append(part["text"])
        elif user:
            return ""
    return "\n".join(text).strip()


def codex(rows):
    # Use only public events. The response_item stream duplicates prompts and includes tool inputs.
    sent = False
    answer = ""
    for row in rows:
        if not row:
            sent, answer = False, ""
            yield "reset", ""
            continue
        event = row.get("payload")
        if row.get("type") != "event_msg" or not isinstance(event, dict):
            continue
        kind = event.get("type")
        item = event.get("item") if kind == "item_completed" else None
        if not isinstance(item, dict):
            item = {}
        if kind in ("task_started", "turn_aborted"):
            sent, answer = False, ""
            if kind == "turn_aborted":
                yield "reset", ""
        elif kind == "user_message" or item.get("type") == "UserMessage":
            if sent:
                continue
            sent = True
            if kind == "user_message":
                yield "user", "" if event.get("images") or event.get("local_images") else visible(event.get("message"), True)
            else:
                yield "user", visible(item.get("content"), True)
        elif item.get("type") == "AgentMessage" and item.get("phase") == "final_answer":
            answer = visible(item.get("content"))
        elif kind == "task_complete":
            yield "assistant", answer or visible(event.get("last_agent_message"))
            sent, answer = False, ""


def claude(rows):
    for row in rows:
        role = row.get("type")
        message = row.get("message")
        if not row or row.get("isCompactSummary"):
            yield "reset", ""
        if (row.get("isMeta") or row.get("isSidechain") or row.get("isCompactSummary")
                or row.get("agentId") or row.get("toolUseResult") or row.get("isApiErrorMessage")
                or role not in ("user", "assistant") or not isinstance(message, dict)
                or message.get("role") != role or message.get("model") == "<synthetic>"):
            continue
        content = message.get("content")
        if isinstance(content, list) and any(
            isinstance(part, dict) and part.get("type") in ("tool_use", "tool_result") for part in content
        ):
            continue
        if message.get("stop_reason") != "tool_use":
            yield role, visible(content, role == "user")


def pairs(messages):
    history = question = answer = ""
    for role, raw in messages:
        if role == "reset" or not raw or len(raw) > 16384 or SENSITIVE.search(raw):
            history = question = answer = ""
            continue
        text = PRIVATE.sub("[hidden]", re.sub(r"(?s)\x60{3}.*?\x60{3}", "[code]", raw))
        if role == "assistant":
            answer = text[-1200:]
            continue
        if question and answer:
            history = f"{history}\nUser: {question}\nAssistant: {answer}".lstrip()[-1400:]
            if (raw == text and len(raw) <= 180 and len(raw.splitlines()) == 1
                    and not raw.startswith(("/", "!", "<", "#", "@", "["))
                    and re.search(r"\w", raw) and not ACTION.search(raw)):
                yield history, raw
        else:
            history = ""
        question, answer = text[-1200:], ""


def collect(home, source):
    home = home.resolve()
    if source == "codex":
        roots = [home / ".codex" / sub for sub in ("sessions", "archived_sessions")]
        pattern = "**/rollout-*.jsonl"
    elif source == "claude":
        roots = [home / ".claude" / "projects"]
        pattern = "*/*.jsonl"
    else:
        fail("failed")
    files = []
    for root in roots:
        for path in root.glob(pattern):
            try:
                if path.is_file() and path.resolve() == path and not path.name.startswith("agent-"):
                    files.append((path.stat().st_mtime, path))
            except OSError:
                continue
    unknown = object()
    creator = unknown
    seen = set()
    data = []
    for _, path in sorted(files, reverse=True)[:1200]:
        try:
            rows = records(path, source)
            if source == "codex":
                first = next(rows, {})
                meta = first.get("payload")
                if (first.get("type") != "session_meta" or not isinstance(meta, dict)
                        or meta.get("parent_thread_id") or meta.get("forked_from_id")
                        or isinstance(meta.get("source"), dict) or meta.get("agent_path") not in (None, "/root")):
                    continue
                if creator is unknown:
                    creator = meta.get("creator_user_id")
                if meta.get("creator_user_id") != creator:
                    continue
            count = 0
            for context, target in pairs(codex(rows) if source == "codex" else claude(rows)):
                key = " ".join(context.casefold().split())
                if key in seen:
                    continue
                seen.add(key)
                data.append((path, context, target))
                count += 1
                if len(data) >= LIMIT * 2:
                    return data
                if count >= 48:
                    break
        except OSError:
            continue
    return data


def split(data):
    # Hold out whole conversations so near-identical turns don't occur on both sides.
    groups = {}
    for group, x, y in data:
        groups.setdefault(group, []).append((x, y))
    if len(data) < MINIMUM or len(groups) < 2:
        fail("insufficient", len(data))
    valid = []
    goal = round(len(data) * 0.15)
    while len(valid) < goal and len(groups) > 1:
        group = min(groups, key=lambda key: abs(len(groups[key]) + len(valid) - goal))
        if valid and len(valid) + len(groups[group]) > len(data) // 2:
            break
        valid.extend(groups.pop(group))
    return [pair for group in groups.values() for pair in group], valid


def train(model_path, stage, data, template):
    import mlx.core as mx
    import mlx.nn as nn
    import mlx.optimizers as optimizers
    from mlx.utils import tree_flatten
    from mlx_lm import load
    from mlx_lm.models.base import create_attention_mask
    from mlx_lm.tuner.utils import linear_to_lora_layers

    mx.set_cache_limit(96 * 1024**2)
    mx.random.seed(17)
    rng = random.Random(17)
    model, tokenizer = load(str(model_path))
    if not model.args.text_config["tie_word_embeddings"] or model.layers[-1].is_linear:
        fail("failed")
    examples = []
    for group, context, target in data:
        y = tokenizer.encode(target, add_special_tokens=False)
        if not 0 < len(y) < 32:
            continue
        prompt = tokenizer.apply_chat_template(
            [{"role": "system", "content": template["system"]},
             {"role": "user", "content": template["user"].replace("{context}", context)}],
            tokenize=False, add_generation_prompt=True, enable_thinking=False,
        )
        x = tokenizer.encode(prompt, add_special_tokens=False)
        if len(x) <= 1536:
            examples.append((group, x, y))
        if len(examples) == LIMIT:
            break
    training, validation = split(examples)
    size = len(examples)
    total = size + len(training) * EPOCHS
    model.freeze()
    config = dict(num_layers=1, fine_tune_type="lora", lora_parameters=dict(rank=16, scale=4., dropout=0.05))
    linear_to_lora_layers(model, 1, config["lora_parameters"])
    model.eval()

    # Cache frozen block outputs once. Only the final causal block needs gradients.
    def features(x, y):
        h = model.model.embed_tokens(mx.array([x + y]))
        mask = create_attention_mask(h)
        for layer in model.layers[:-1]:
            h = layer(h, mask=None if layer.is_linear else mask)
        mx.eval(h)
        return mx.stop_gradient(h), mx.array([y + [tokenizer.eos_token_id]])

    def loss(model, h, labels):
        h = model.layers[-1](h, mask=create_attention_mask(h))[:, -labels.shape[1]:, :]
        logits = model.model.embed_tokens.as_linear(model.model.norm(h)).astype(mx.float32)
        return nn.losses.cross_entropy(logits, labels).mean()

    step = 0
    for group in (training, validation):
        for index, pair in enumerate(group):
            if step % 5 == 0:
                emit("training", step=step, total=total, examples=size)
            group[index] = features(*pair)
            step += 1

    def score():
        emit("validating", step=step, total=total, examples=size)
        model.eval()
        return statistics.mean(loss(model, *pair).item() for pair in validation)

    gradient = nn.value_and_grad(model, loss)
    optimizer = optimizers.AdamW(learning_rate=0.00024, weight_decay=0.01)
    best, selected = score(), 0
    for epoch in range(1, EPOCHS + 1):
        rng.shuffle(training)
        model.layers[-1].train()
        for index, pair in enumerate(training):
            if index % 10 == 0:
                emit("training", step=step, total=total, examples=size)
            value, grads = gradient(model, *pair)
            grads, _ = optimizers.clip_grad_norm(grads, 1.0)
            optimizer.update(model, grads)
            mx.eval(model.trainable_parameters(), optimizer.state, value)
            if not math.isfinite(value.item()):
                fail("failed")
            step += 1
        current = score()
        if current < best:
            best, selected = current, epoch
            mx.save_safetensors(str(stage / "adapters.safetensors"), dict(tree_flatten(model.trainable_parameters())))
        if epoch - selected >= 2:
            break
    if not selected:
        fail("no_improvement", size)
    (stage / "adapter_config.json").write_text(json.dumps(config))
    emit("done", step=step, total=step, examples=size)


if __name__ == "__main__":
    os.umask(0o077)
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1")
    try:
        model, stage, source = sys.argv[1:]
        template = json.loads(sys.stdin.readline())
        if not Path(model).is_dir() or not Path(stage).is_dir() or "{context}" not in template["user"]:
            fail("failed")
        emit("reading")
        data = collect(Path.home(), source)
        if len(data) < MINIMUM or len({row[0] for row in data}) < 2:
            fail("insufficient", len(data))
        train(model, Path(stage), data, template)
    except Exception:
        fail("failed")
