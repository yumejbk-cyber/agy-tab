"""离线验证预测原型，无需启动 agy。"""
import json
import sys
import unittest
from unittest.mock import patch
import tempfile
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))
import predictor as p


class Tests(unittest.TestCase):
    def test_prompt_modes(self):
        with tempfile.TemporaryDirectory() as d, patch.object(p, "override", Path(d)/"local.txt"):
            default = (p.PROMPTS/"prompt.txt").read_text("utf8")
            extra = (p.PROMPTS/"adjustments.txt").read_text("utf8")
            self.assertIn("参考用户自己的原话", extra)
            self.assertEqual(p.prompt_for("base"), default)
            self.assertEqual(p.prompt_for(), default)
            self.assertEqual(p.prompt_for("tuned"), default.rstrip()+"\n\n"+extra)
            p.override.write_text("测试原句", encoding="utf8")
            self.assertEqual(p.prompt_for(), "测试原句")
            self.assertEqual(p.prompt_for("base"), "测试原句")
            self.assertEqual(p.prompt_for("tuned"), "测试原句\n\n"+extra)
            with self.assertRaises(ValueError):
                p.prompt_for("../other")

    def test_budget(self):
        msgs = [{"role": r, "text": "字"*999} for r in ["user", "assistant"]*5]
        msgs.append({"role": "tool", "text": "丢弃"})
        data = json.loads(p.pack(msgs))
        self.assertEqual(sum(len(m["text"]) for m in data), 1800)
        self.assertLessEqual(len(data), 6)
        self.assertNotIn("丢弃", str(data))

    def test_style(self):
        msgs = [{"role":"user","text":"啊这，先看看吧~"},{"role":"assistant","text":"旧回复不能模仿"}]
        msgs += [{"role":"user","text":"只看别改"}, {"role":"assistant","text":"我推测是重绘"}]*3
        data = p.context(msgs)
        self.assertIn("啊这，先看看吧~",data)
        self.assertNotIn("旧回复不能模仿",data)
        self.assertIn("只看别改",data)

    def test_samples(self):
        rows = [{"role":"user","text":"这句是自动生成的","assisted":True}]
        rows += [{"role":"user","text":"继续"}, {"role":"assistant","text":"完成"}]*3
        out = p.context(rows, ["那你再试试~","再看看吧","嗯可以","不应超过三条"])
        self.assertNotIn("自动生成",out)
        self.assertIn("那你再试试~",out)
        self.assertNotIn("不应超过",out)

    def test_quota(self):
        for error in [{"code":429},{"code":-1,"message":"RESOURCE_EXHAUSTED"}]:
            with self.assertRaises(p.QuotaError):
                p.check_quota(error)
        p.check_quota({"message":"普通错误"})

    def test_fixed_model(self):
        session = {"configOptions": [{"id": "model", "options": [
            {"name": "Gemini Neon", "value": "neon"}, {"name": "Claude Sonnet 5.5", "value": "sonnet"}]}],
            "models": {"availableModels": [{"modelId": "neon-low"}, {"modelId": "sonnet-high"}]}}
        self.assertEqual(p.resolve_model(session, {"name": "Gemini Neon", "level": "low"}), ("neon", "low"))
        for name in ("Gemini Neon", "未开通的模型"):
            with self.assertRaises(ValueError):
                p.resolve_model(session, {"name": name, "level": "high"})

    def test_answer(self):
        self.assertIsNone(p.parse('{"suggestion":null}'))
        self.assertEqual(p.parse('{"suggestion":"先测一下"}'), "先测一下")
        for s in ["", "a\nb", "字"*241, 42]:
            with self.assertRaises(ValueError):
                p.parse(json.dumps({"suggestion": s}))

    def test_wrapped_reply(self):
        self.assertEqual(p.parse('```json\n{"suggestion": "把草稿发给我看看。"}\n```'), "把草稿发给我看看。")
        self.assertIsNone(p.parse('  ```\r\n{"suggestion": null}\r\n``` '))
        block = '```JSON\n{"suggestion": "晚安喵~"}\n```'
        for text in (block+"解释", block+"\n"+block, "说明\n"+block, block[:-3], block.replace('JSON','python'),
                     block.replace('"}', '","extra":1}')):
            with self.assertRaises(ValueError):
                p.parse(text)

    @patch("predictor.time.sleep")
    def test_delayed_log(self, sleep):
        from unittest.mock import Mock
        log = Mock()
        log.read_text.side_effect = [FileNotFoundError(), "", "Advertising available models"]
        p.check_log(log)
        self.assertEqual(sleep.call_count, 2)
        log.read_text.side_effect = ["Falling back to default Advertising available models"]
        with self.assertRaises(RuntimeError):
            p.check_log(log)
        log.read_text.side_effect = [""] * 4
        with self.assertRaises(RuntimeError):
            p.check_log(log)

    def test_mock(self):
        class Fake:
            def call(self, method, **kw):
                calls.append(method)
                if method == "session/new":
                    return {"sessionId": "a"}, ""
                if method == "session/set_config_option":
                    return {"configOptions": [{"id":"model","currentValue":p.MODEL},
                            {"id":"thought_level","currentValue":"low"}]}, ""
                if method == "session/prompt":
                    prompts.append(kw["prompt"][0]["text"])
                    return {"stopReason":"end_turn"}, '{"suggestion":"先测一下"}'
        class Log:
            def read_text(self, **kw):
                return "Advertising available models"
        calls, prompts = [], []
        self.assertEqual(p.run((Fake(), ".", Log()), "[]")["suggestion"], "先测一下")
        self.assertEqual(calls[-1], "session/close")
        self.assertEqual(calls.count("session/prompt"), 1)
        self.assertEqual(calls.count("session/set_config_option"), 1)
        p.run((Fake(), ".", Log()), "[]", prompt_mode="tuned")
        self.assertEqual(prompts[0], p.prompt_for("base") + "\n\n对话数据：\n[]")
        self.assertEqual(prompts[1], p.prompt_for("tuned") + "\n\n对话数据：\n[]")


if __name__ == "__main__":
    unittest.main()
