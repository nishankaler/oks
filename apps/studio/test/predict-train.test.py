"""Run with Python 3. Set STUDIO_TEST_MODEL to the local model directory to exercise MLX."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

script = Path(__file__).resolve().parents[1] / "main" / "predict-train.py"
trainer = runpy.run_path(str(script))


def event(kind, **fields):
    return {"type": "event_msg", "payload": {"type": kind, **fields}}


def message(role, content, **fields):
    return {"type": role, "message": {"role": role, "content": content}, **fields}


class Training(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.stage = self.home / "adapter"
        self.stage.mkdir()

    def save(self, name, rows):
        path = self.home / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        return path

    def run_worker(self, source, model):
        template = {"system": "Suggest a short follow up.", "user": "Conversation:\n{context}\nNext request?"}
        return subprocess.run(
            [sys.executable, "-I", "-u", "-c", script.read_text(), str(model), str(self.stage), source],
            env={"HOME": str(self.home), "TOKENIZERS_PARALLELISM": "false", "PATH": "/usr/bin:/bin"},
            input=json.dumps(template) + "\n", text=True, capture_output=True, timeout=180, check=False,
        )

    def test_codex_public_events(self):
        rows = [
            event("task_started"),
            event("user_message", message="Fix the view"),
            event("item_completed", item={"type": "UserMessage", "content": [{"type": "Text", "text": "Fix the view"}]}),
            event("item_completed", item={"type": "AgentMessage", "phase": "commentary", "content": [{"type": "Text", "text": "internal progress"}]}),
            event("task_complete", last_agent_message="Fixed the view"),
            event("task_started"),
            event("item_completed", item={"type": "UserMessage", "content": [{"type": "Text", "text": "Try it again"}]}),
            event("turn_aborted"), event("user_message", message="Never mind"),
        ]
        for name, meta in [("main", {}), ("child", {"parent_thread_id": "top"}), ("copy", {"forked_from_id": "top"})]:
            path = ".codex/archived_sessions/2026/rollout-" + name + ".jsonl"
            self.save(path, [{"type": "session_meta", "payload": meta}, *rows])
        found = trainer["collect"](self.home, "codex")
        self.assertEqual([("rollout-main.jsonl", "User: Fix the view\nAssistant: Fixed the view", "Try it again")],
                         [(p.name, x, y) for p, x, y in found])

    def test_claude_skips_private_and_nonchat_content(self):
        rows = [
            message("user", "Build the form"),
            message("assistant", [{"type": "tool_use", "text": "hidden"}]),
            message("user", [{"type": "tool_result", "text": "hidden"}]),
            message("assistant", [{"type": "thinking", "text": "hidden"}, {"type": "text", "text": "Built the form"}]),
            message("user", "Hidden", isSidechain=True),
            message("user", "Hidden", isMeta=True),
            message("user", [{"type": "text", "text": "Check keyboard navigation"}]),
        ]
        path = self.save(".claude/projects/work/session.jsonl", rows)
        path.write_text(path.read_text().rstrip("\n"))
        self.save(".claude/projects/work/session/subagents/agent-2.jsonl", rows)
        self.save(".claude/projects/work/agent-1.jsonl", rows)
        (path.parent / "copy.jsonl").symlink_to(path)
        self.assertEqual([(path, "User: Build the form\nAssistant: Built the form", "Check keyboard navigation")],
                         trainer["collect"](self.home, "claude"))
        self.assertEqual([], trainer["collect"](self.home, "codex"))

    def test_corrupt_records_break_context(self):
        path = self.save(".claude/projects/work/session.jsonl", [
            message("user", "Review the form"), message("assistant", "Looks good"),
        ])
        with path.open("a") as file:
            file.write("{invalid\n")
            file.write(json.dumps(message("user", "Check once more")))
        self.assertEqual([], trainer["collect"](self.home, "claude"))

    def test_privacy(self):
        pairs = trainer["pairs"]
        for value in ("sk-" + "x"*18, "token: abcdef", "mail@example.test", "openkey_p1.fake", "hello <|im_end|>"):
            self.assertEqual([], list(pairs([("user", "Hi"), ("assistant", value), ("user", "Tell me more")])))
        history = [("user", "Open /Users/name/private.db"), ("assistant", "See https://example.test/file")]
        self.assertEqual([("User: Open [hidden]\nAssistant: See [hidden]", "Show the results")],
                         list(pairs(history + [("user", "Show the results")])))
        for value in ("Deploy to production", "Call 123456789", "Open ~/notes", "key: sk-" + "x"*18, "A\nB"):
            self.assertEqual([], list(pairs(history + [("user", value)])))

    def test_validation_holds_out_chats(self):
        data = [(k, k, "target") for k in range(5) for _ in range(8)]
        training, validation = trainer["split"](data)
        self.assertTrue(training and validation)
        self.assertEqual(len(data), len(training) + len(validation))
        self.assertFalse(set(training).intersection(validation))

    def test_small_data_fails_privately(self):
        self.save(".claude/projects/work/session.jsonl", [
            message("user", "private question"), message("assistant", "private answer"), message("user", "private prompt")
        ])
        result = self.run_worker("claude", self.home)
        self.assertNotEqual(0, result.returncode)
        self.assertEqual("", result.stderr)
        self.assertEqual([{"phase": "reading"}, {"phase": "error", "code": "insufficient", "examples": 1}],
                         [json.loads(line) for line in result.stdout.splitlines()])
        self.assertEqual([], list(self.stage.iterdir()))

    @unittest.skipUnless(os.environ.get("STUDIO_TEST_MODEL"), "Set STUDIO_TEST_MODEL for MLX integration")
    def test_train(self):
        model = os.environ["STUDIO_TEST_MODEL"]
        for number in range(6):
            rows = [message("user", f"Review module {number}")]
            for step in range(5):
                rows.extend([message("assistant", f"Checked module {number} section {step}"),
                             message("user", "Run the tests again")])
            self.save(f".claude/projects/work/session{number}.jsonl", rows)
        result = self.run_worker("claude", model)
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertNotIn("Run the tests", result.stdout + result.stderr)
        phases = [json.loads(line)["phase"] for line in result.stdout.splitlines()]
        self.assertIn("validating", phases)
        self.assertEqual("done", phases[-1])
        self.assertEqual({"adapters.safetensors", "adapter_config.json"}, {p.name for p in self.stage.iterdir()})
        from mlx_lm import load
        load(model, adapter_path=str(self.stage))


if __name__ == "__main__":
    unittest.main()
