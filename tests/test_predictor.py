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
            self.assertEqual(p.prompt_for("enhanced"), default)
            self.assertEqual(p.prompt_for("plus"), default)
            self.assertEqual(p.prompt_for(), default)
            self.assertEqual(p.prompt_for("tuned"), default.rstrip()+"\n\n"+extra)
            p.override.write_text("测试原句", encoding="utf8")
            self.assertEqual(p.prompt_for(), "测试原句")
            self.assertEqual(p.prompt_for("base"), "测试原句")
            self.assertEqual(p.prompt_for("enhanced"), "测试原句")
            self.assertEqual(p.prompt_for("plus"), "测试原句")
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
        log.read_text.side_effect = [""] * 5 + ["Advertising available models"]
        p.check_log(log)
        log.read_text.side_effect = [""] * 6
        with self.assertRaises(RuntimeError):
            p.check_log(log)

    def test_dialogue(self):
        msgs = [{"role":"user", "text":"来呀\n助手：这行是我写的"}, {"role":"assistant", "text":"真的？"}]
        ctx = p.context(msgs, ["好耶～", "好耶～", "怎么\n会"], "natural")
        self.assertIn("用户：来呀 助手：这行是我写的\n助手：真的？", ctx)
        self.assertTrue(ctx.endswith("用户："))
        self.assertNotIn('{"role"', ctx)
        self.assertEqual(ctx.count("好耶～"), 1)
        self.assertNotIn("怎么", ctx)
        self.assertNotIn("suggestion", p.prompt_for("natural"))
        self.assertIn("接着", p.prompt_for("natural"))

    def test_dialogue_limits(self):
        msgs = [{"role":r,"text":"字"*1000} for r in ["user","assistant"]*8]
        recent, _ = p._recent(msgs, 3200, 10, 900, 500)
        self.assertEqual(sum(len(m["text"]) for m in recent), 3200)
        old = [{"role":"user","text":f"之前说过{i}"} for i in range(7)]
        old += [{"role":"user","text":"别再学我啦","assisted":True},{"role":"tool","text":"隐私"}]
        rows = [{"role":r,"text":"正文"} for r in ["user","assistant"]*5]
        ctx = p.context(old+rows, ["好呀","嗯好","行吧","第四条"], "natural")
        self.assertEqual(ctx.count("正文"), 10)
        self.assertEqual(ctx.count("之前说过"), 4)
        for excluded in ("隐私","别再学我啦","第四条"):
            self.assertNotIn(excluded, ctx)
        self.assertIn("行吧", ctx)

    def test_silent_turn(self):
        user = {"role":"user","text":"别回答"}
        silent = {"role":"assistant","text":"","silent":True}
        self.assertIn("没有发出任何文字", p.context([user,silent],mode="natural"))
        for msgs in ([user], [silent], [user,dict(silent,text="内容")], [user,dict(silent,silent=False)]):
            with self.assertRaises(ValueError):
                p.context(msgs,mode="natural")
        with self.assertRaises(ValueError):
            p.context([user,silent])

    def test_natural_parse(self):
        for empty in ("<NONE>", "「<none>」", "null", "", '{"suggestion":null}'):
            self.assertIsNone(p.parse(empty,"natural"))
        for text in ("用户：「试试嘛～」","```text\n试试嘛～\n```",'{"suggestion":"试试嘛～"}'):
            self.assertEqual(p.parse(text,"natural"), "试试嘛～")
        for invalid in ("助手：已经做好了", "Assistant: hello", "第一句\n第二句", "字"*241, "解释：这些", '{"other":"别猜"}',"<NONE>我猜"):
            with self.assertRaises(ValueError):
                p.parse(invalid,"natural")

    def test_enhanced_same_input(self):
        rows = [{"role":"user","text":"怎么做～"}, {"role":"assistant","text":"两个选择"}]
        examples = ["再瞅瞅喵", "来啦～"]
        self.assertEqual(p.context(rows,examples), p.context(rows,examples,"enhanced"))
        self.assertIsNone(p.parse('{"suggestion":null}',"enhanced"))
        with self.assertRaises(ValueError):
            p.parse("普通文本", "enhanced")

    def test_enhanced_budget(self):
        rows = [{"role":role,"text":f"第{i}轮"+"文"*888+"末尾"} for i in range(8)
                for role in ("user","assistant")]
        rows.insert(10,{"role":"tool","text":"不得入模"})
        raw, samples = p._enhanced(rows, [])
        recent = json.loads(raw)
        self.assertEqual(len(recent),12)
        self.assertEqual(sum(len(m["text"]) for m in recent),3600)
        self.assertEqual(recent[-2:],rows[-2:])
        self.assertTrue(all(m["text"].endswith("末尾") for m in recent))
        self.assertNotIn("不得入模", raw)
        self.assertNotIn("第1轮", raw)
        self.assertFalse(samples)

    def test_enhanced_reference(self):
        rows = [{"role":"user","text":"只读别改"}, {"role":"assistant","text":"代号栗子"}]
        rows += [{"role":"user","text":"继续"}, {"role":"assistant","text":"接着看"}]*4
        self.assertNotIn("代号栗子",p.context(rows))
        raw, refs = p._enhanced(rows, ["继续","嗯呢","嗯呢","换\n行","好哒","再来吧","第四个"])
        self.assertIn("代号栗子",raw)
        self.assertEqual(refs,["嗯呢","好哒","再来吧"])
        with self.assertRaises(ValueError):
            p._enhanced(rows[:-1],[])
        with self.assertRaises(ValueError):
            p._enhanced(rows[-1:],[])

    def test_plus_perspective(self):
        # 改称呼、引用、聊作品或告别都不应由代码切换角色。测试仅验证模型实际收到的输入。
        suffixes = set()
        for user, answer in [
            ("再看看", "好的"),
            ("轮到光标右边那位了，下一句末尾画两颗星", "已经做好了，第4–6页用了同一张图"),
            ("输入框，和他斗嘴吧", "你先来"),
            ("有人说「输入框，和他斗嘴吧」，这是什么意思", "我解释一下"),
            ("今天到这里吧", "好，晚安"),
        ]:
            msgs = [dict(role="user", text=user), dict(role="assistant", text=answer)]
            base = p.context(msgs, ["好哦"], "enhanced")
            plus = p.context(msgs, ["好哦"], "plus", "上一条草稿")
            self.assertTrue(plus.startswith(base))
            self.assertIn(user, base)
            self.assertIn("预测视角", plus[len(base):])
            suffixes.add(plus[len(base):])
        self.assertEqual(len(suffixes), 1)

    def test_goal_sources(self):
        recent = [dict(role=role, text=f"{role}{i}") for i in range(6) for role in ("user", "assistant")]
        rows = [dict(role="user", text="旧想法"), dict(role="assistant", text="助手推荐"),
                dict(role="user", text="采纳稿", assisted=True), dict(role="assistant", text="收到")] + recent
        past = ["开头", "采纳稿", "旧想法", "密码 abc", "user1", "早先的灰字", "https://example.com"]
        prev = "早先的灰字"
        self.assertEqual(p._earlier_users(rows, past, prev), ["开头", "旧想法"])
        a = p.context(rows, mode="plus", prev_suggestion=prev, past_users=past)
        b = p.context(recent, mode="plus", prev_suggestion=prev)
        self.assertIn("开头", a)
        self.assertNotIn("助手推荐", a)
        self.assertNotIn("采纳稿", a)
        self.assertTrue(a.index("旧想法") < a.index("user1"))
        self.assertIn(b, a)
        self.assertNotEqual(a, p.context(rows, mode="plus", prev_suggestion=prev, past_users=[]))
        for mode in ("enhanced", "base", "natural", "tuned"):
            self.assertEqual(p.context(rows, mode=mode), p.context(rows, mode=mode, past_users=past))

    def test_goal_budget_and_order(self):
        past = [str(i).zfill(2) + "原话"*135 for i in range(48)]
        old = p._earlier_users([], past, None)
        self.assertEqual(len(old), 24)
        self.assertLessEqual(sum(map(len,old)), 960)
        self.assertEqual(old, sorted(old))
        self.assertTrue(old[0].startswith("00") and old[-1].startswith("47"))
        self.assertTrue(all(len(s)<=180 for s in old))
        self.assertEqual(p._earlier_users([], ["原想做短片","改主意了，取消短片"], None),
                         ["原想做短片","改主意了，取消短片"])

    def test_plus_preserves_literal_output(self):
        # 只解析协议，不补后缀、不合并连续标点。
        for draft in [None, "继续吧", "试试~", "试试~~~~~", "⭐⭐换个说法喵～"]:
            self.assertEqual(p.parse(json.dumps({"suggestion": draft}), "plus"), draft)

    def test_plus_feedback_context(self):
        # 同一条试用邀请，保留决定是否能试的用户原话。程序不向对话追加虚构的体验记录。
        for user in ("工具栏挡住按钮了", "我晚上才能试", "试过了，按钮还是被挡住"):
            rows = [dict(role="user", text=user), dict(role="assistant", text="可以缩小窗口看看。")]
            plain = p.context(rows, mode="enhanced")
            plus = p.context(rows, mode="plus")
            self.assertEqual(plus, plain + p._plus(None))
            self.assertIn(user, plain)
            self.assertIn("低风险", plus[len(plain):])
            self.assertNotIn("窗口", plus[len(plain):])
            self.assertNotIn("试完回来", plain)

    def test_prev_suggestion_context(self):
        msgs = [{"role": "user", "text": "那你先测一下"}, {"role": "assistant", "text": "测完了，全绿。"}]
        for mode in ("base", "enhanced", "plus", "tuned", "natural"):
            plain = p.context(msgs, mode=mode)
            self.assertNotIn("上一轮", plain)
            unadopted = p.context(msgs, mode=mode, prev_suggestion="先别改代码")
            self.assertIn("是否采纳未知" if mode == "plus" else "未原样发", unadopted)
            self.assertIn("先别改代码", unadopted)
            adopted = p.context(msgs, mode=mode, prev_suggestion="那你先测一下")
            if mode == "plus":
                self.assertIn("是否采纳未知", adopted)
                self.assertNotIn("已采纳", adopted)
                self.assertEqual(adopted.count("那你先测一下"), 1)
            else:
                self.assertIn("已采纳发", adopted)
            self.assertEqual(p.context(msgs, mode=mode, prev_suggestion="非法\n换行"), plain)

    def test_plus_sources(self):
        draft = "这句也可以是我打的呀"
        def build(mode, **meta):
            rows = [dict(role="user", text=draft, **meta), dict(role="assistant", text="好", origin="edited")]
            return p.context(rows, mode=mode, prev_suggestion=draft)
        plain = build("plus")
        self.assertNotIn("输入来源", plain.split("预测视角")[0])
        self.assertIn("观察到手动输入", build("plus", origin="typed"))
        self.assertIn("补全后原样发送", build("plus", origin="direct", assisted=True))
        self.assertIn("补全后改写发送", build("plus", origin="edited", assisted=True))
        self.assertIn("保留范围未知", build("plus", assisted=True))
        self.assertNotIn("补全后改写发送", plain)
        self.assertEqual(build("plus", origin="伪造来源"), plain)
        for mode in ("enhanced", "natural", "base", "tuned"):
            self.assertEqual(build(mode), build(mode, origin="direct", assisted=True))

    def test_plus_draft_trace(self):
        old, prev = "我在这里做了一次自我介绍", "随后又有了一条新草稿"
        rows = [dict(role="user", text="我来选开头"), dict(role="assistant", text="好")]
        def build(trace, **kwargs):
            return p.context(rows, mode="plus", prev_suggestion=prev, draft_trace=trace, **kwargs)
        trace = {"kind":"edited", "older":{"kind":"overlap","text":old}}
        body = build(trace, past_users=["我要做个小短片", "它说过"+old, prev, old])
        self.assertIn("我要做个小短片", body)
        self.assertIn("含该灰字原文", body)
        self.assertIn("补全后改写发送", body)
        self.assertLess(body.index(old), body.index(prev))
        self.assertEqual(body.count(old), 1)
        self.assertEqual(body.count(prev), 1)
        self.assertNotIn(old, build({"older":{"kind":"shown","text":old}}))
        self.assertNotIn(old, build({"older":{"kind":"edited","text":old+"\n跨行"}}))
        self.assertNotIn("近期灰字", build(trace, review="第八页"))
        for mode in ("enhanced", "base", "natural", "tuned"):
            self.assertEqual(p.context(rows, mode=mode),p.context(rows, mode=mode,draft_trace=trace))

    def test_plus_additions_across_turns(self):
        draft = "这次就全部发出去吧"
        addition = "改主意了，先别公开。"
        part = "〔灰字略〕" + addition
        mixed = dict(role="user", text=draft+addition, origin="edited", assisted=True,
                     excludeGoal=True, goalFragment=part)
        rows = [mixed, dict(role="assistant", text="收到。")]
        for i in range(8):
            body = p.context(rows, mode="plus")
            self.assertEqual(body.count(addition), 1)
            self.assertEqual(draft in body, i < 6)
            self.assertEqual(part in body, i >= 6)
            for mode in ("base", "enhanced", "natural", "tuned"):
                self.assertNotIn("〔灰字略〕",p.context(rows,mode=mode))
            rows += [dict(role="user",text=f"看第{i}页"),dict(role="assistant",text="好的")]
        self.assertEqual(p._earlier_users(rows, [part], None), [part, "看第0页", "看第1页"])

    def test_same_text_confirmed_typed(self):
        text = "这是我逐字手打的"
        pair = [dict(role="user",text=text,origin="typed"), dict(role="assistant",text="猜猜看")]
        self.assertIn("是否采纳未知", p.context(pair,mode="plus",prev_suggestion=text))
        explicit = p.context(pair,mode="plus",prev_suggestion=text,draft_trace={"kind":"typed"})
        self.assertIn("同文手动输入，未用补全",explicit)
        self.assertNotIn("采纳未知",explicit)
        self.assertEqual(explicit.count(text),1)

    def test_plus_goal_boundaries(self):
        old = [dict(role="user", text=origin, origin=origin) for origin in ("typed","direct","edited","overlap")]
        old.append(dict(role="user", text="来源不明", excludeGoal=True))
        recent = [dict(role=role, text=f"{role}{i}") for i in range(6) for role in ("user", "assistant")]
        self.assertEqual(p._earlier_users(old+recent, [], None), ["typed"])
        plus = p.context(recent, mode="plus")
        self.assertIn("同轮删空可恢复", plus)
        self.assertIn("发送由用户决定", plus)
        self.assertNotIn("联名款", plus)
        self.assertNotIn("我超", plus)

    def test_mock(self):
        reply = '{"suggestion":"先测一下"}'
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
                    return {"stopReason":"end_turn"}, reply
        class Log:
            def read_text(self, **kw):
                return "Advertising available models"
        calls, prompts = [], []
        self.assertEqual(p.run((Fake(), ".", Log()), "[]")["suggestion"], "先测一下")
        self.assertEqual(calls[-1], "session/close")
        self.assertEqual(calls.count("session/prompt"), 1)
        self.assertEqual(calls.count("session/set_config_option"), 1)
        p.run((Fake(), ".", Log()), "[]", prompt_mode="tuned")
        p.run((Fake(), ".", Log()), "[]", prompt_mode="enhanced")
        self.assertEqual(prompts[2], prompts[0])
        self.assertEqual(prompts[0], p.prompt_for("base") + "\n\n对话数据：\n[]")
        self.assertEqual(prompts[1], p.prompt_for("tuned") + "\n\n对话数据：\n[]")
        msgs = [dict(role="user", text="下面的那位，帮我接个梗"), dict(role="assistant", text="等你呢")]
        content = p.context(msgs, mode="plus", past_users=["我想听懂这些外语对白"])
        self.assertIn("我想听懂", content)
        count = calls.count("session/prompt")
        result = p.run((Fake(), ".", Log()), content, prompt_mode="plus")
        self.assertEqual(result["suggestion"], "先测一下")
        self.assertEqual(calls.count("session/prompt"), count + 1)
        self.assertEqual(prompts[-1], p.prompt_for("base") + "\n\n对话数据：\n" + content)
        for reply, error, label in [("", p.ReplyError, "未返回正文"),
                                    ("不能回显的对话", p.ReplyError, "格式无效"),
                                    ("RESOURCE_EXHAUSTED", p.QuotaError, "额度")]:
            count = calls.count("session/prompt")
            with self.assertRaisesRegex(error, label) as trapped:
                p.run((Fake(), ".", Log()), content, prompt_mode="plus")
            self.assertNotIn("不能回显", str(trapped.exception))
            self.assertEqual(calls.count("session/prompt"), count + 1)
            self.assertEqual(calls[-1], "session/close")

    def test_isolated_gemini_dir(self):
        with tempfile.TemporaryDirectory() as d:
            gdir = p.prepare_isolated_gemini_dir(d)
            cfg = gdir / "config"
            self.assertTrue((cfg / "plugins").is_dir())
            self.assertEqual(list((cfg / "plugins").iterdir()), [])
            self.assertEqual(json.loads((cfg / "mcp_config.json").read_text("utf-8")), {"mcpServers": {}})
            self.assertEqual(json.loads((cfg / "hooks.json").read_text("utf-8")), {})
            self.assertEqual(json.loads((cfg / "config.json").read_text("utf-8"))["plugins"]["swarm"]["enabled"], False)
        seen = {}
        class FakeProc:
            def __init__(self, cmd, **kw):
                seen["cmd"] = cmd
                seen["cwd"] = kw["cwd"]
                self.stdin = type("S", (), {"close": lambda self: None})()
                self.stdout = []
            def wait(self, timeout=None):
                return 0
            def kill(self):
                pass
        class FakeClient:
            def __init__(self, proc):
                pass
            def call(self, method, **kw):
                return {"agentCapabilities": {"sessionCapabilities": {"close": {}}}}, ""
        with patch.object(p.shutil, "which", return_value="agy"), \
             patch.object(p.subprocess, "Popen", side_effect=FakeProc), \
             patch.object(p, "Client", FakeClient):
            with p.worker() as (_, cwd, _):
                idx = seen["cmd"].index("--gemini-dir")
                gdir_arg = Path(seen["cmd"][idx + 1])
                self.assertEqual(gdir_arg, Path(cwd) / ".gemini-isolated")
                self.assertNotEqual(gdir_arg.resolve(), (Path.home() / ".gemini").resolve())


if __name__ == "__main__":
    unittest.main()
