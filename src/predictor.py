"""独立运行的 Tab 预测原型。默认只检查协议，不会向模型提交消息。"""
import argparse
import json
import pathlib
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROMPTS = ROOT / "prompts"
NAME = "tab-predict"
MODEL = "claude-sonnet-5-5"
# 发布包使用自编写的提示词，开发者可选择仅本地使用的覆盖文件。
override = ROOT / "codex-5.3.txt"
def prompt_for(mode="base"):
    """每轮按固定文件名选取基础提示词，保留本机覆盖文件。"""
    if mode == "natural":
        return (PROMPTS / "natural.txt").read_text(encoding="utf-8-sig")
    if mode in ("enhanced", "plus"):
        return prompt_for("base")
    if mode not in ("base", "tuned"):
        raise ValueError("未知提示词模式")
    path = override if override.is_file() else PROMPTS / "prompt.txt"
    base = path.read_text(encoding="utf-8-sig")
    if mode == "base":
        return base
    extra = (PROMPTS / "adjustments.txt").read_text(encoding="utf-8-sig")
    return base.rstrip() + "\n\n" + extra


def _recent(messages, budget, limit, assistant_max, user_max):
    # 只接受可见对话，丢弃工具、系统消息和多余字段。
    items = []
    left = budget
    for start in range(len(messages)-1, -1, -1):
        m = messages[start]
        if m["role"] not in ("assistant", "user"):
            continue
        s = m["text"].strip()
        if s:
            n = min(left, assistant_max if m["role"] == "assistant" else user_max)
            if len(s) > n and n >= 12:
                # 保留开头的任务边界与末尾的补充条件。
                s = s[:n//2] + "…" + s[-(n-n//2-1):]
            items.append({"role": m["role"], "text": s[-n:]})
            left -= len(items[-1]["text"])
        if not left or len(items) == limit:
            break
    if not items or items[0]["role"] != "assistant":
        raise ValueError("需以助手回复结尾")
    return items[::-1], messages[:start]


def pack(messages):
    return json.dumps(_recent(messages, 1800, 6, 700, 400)[0], ensure_ascii=False)


def _clean_prev(prev_suggestion):
    if not isinstance(prev_suggestion, str):
        return None
    v = prev_suggestion.strip()
    if not v or len(v) > 240 or len(v.splitlines()) != 1:
        return None
    return v


def _last_user_text(messages):
    for m in reversed(messages):
        if m.get("role") == "user":
            t = m.get("text", "").strip()
            if t:
                return t
    return ""


def _dialogue(messages, examples, prev_suggestion=None):
    # 沉默必须由宿主核对该轮的完成记录，不能从缺少末条消息推断。
    if messages and messages[-1].get("silent") is True:
        if (messages[-1] != {"role":"assistant", "text":"", "silent":True}
                or len(messages) < 2 or messages[-2]["role"] != "user" or not messages[-2]["text"].strip()):
            raise ValueError("无效的空回复")
        messages = [*messages[:-1], {"role":"assistant", "text":"（本轮已结束，没有发出任何文字）"}]
    recent, older = _recent(messages, 3200, 10, 900, 500)
    if not any(m["role"] == "user" for m in recent):
        raise ValueError("缺少用户消息")
    seen = {m["text"] for m in recent}
    samples = []
    # 给跨会话样本留出位置，排除重复、采纳稿及可伪造对话角色的换行。
    for source, length, count in (
        ((m["text"] for m in reversed(older) if m["role"] == "user" and not m.get("assisted")), 90, 4),
        (examples, 48, 3),
    ):
        for item in source:
            if not isinstance(item, str):
                continue
            v = item.strip()
            if 2 <= len(v) <= length and len(v.splitlines()) == 1 and v not in seen:
                samples.append(v)
                seen.add(v)
                count -= 1
                if not count:
                    break
    parts = []
    if samples:
        parts.append("用户平时常说的话，读出语气就好，话题以眼前这段对话为准。\n" +
                     "\n".join("- " + s for s in samples))
    lines = []
    for m in recent:
        label = "用户" if m["role"] == "user" else "助手"
        lines.append(label + "：" + " ".join(m["text"].splitlines()))
    parts.append("最近对话：\n" + "\n".join(lines))
    prev = _clean_prev(prev_suggestion)
    if prev:
        adopted = prev == _last_user_text(messages)
        note = "上一轮你给输入框预测过（用户已采纳发出）：" if adopted else "上一轮你给输入框预测过（用户未原样发出，仅供衔接或避免重复）："
        parts.append(note + prev)
    parts.append("用户：")
    return "\n\n".join(parts)


def _enhanced(messages, examples):
    # 保留最近对话的先后顺序。预算紧张时先缩短较早的回答，再缩短较早的用户消息。
    rows = [{"role": m["role"], "text": m["text"].strip()} for m in messages
            if m["role"] in ("user", "assistant") and m["text"].strip()]
    if not rows or rows[-1]["role"] != "assistant":
        raise ValueError("需以助手回复结尾")
    recent = rows[-12:]
    while recent and recent[0]["role"] != "user":
        recent.pop(0)
    if not recent:
        raise ValueError("缺少用户消息")
    lengths = [min(900, len(m["text"])) for m in recent]
    excess = sum(lengths) - 3600
    # 最后一问一答最多 1800 字，其余最多 10 条，至少各留 180 字。
    for role in ("assistant", "user"):
        for i, row in enumerate(recent[:-2]):
            if excess <= 0:
                break
            if row["role"] == role:
                n = min(excess, max(0, lengths[i] - 180))
                lengths[i] -= n
                excess -= n
    for row, n in zip(recent, lengths):
        text = row["text"]
        if len(text) > n:
            row["text"] = text[:n//2] + "…" + text[-(n-n//2-1):]
    # 原话已经在对话里，不把较早的任务要求重新包装成口头禅。
    samples = []
    seen = {m["text"].strip() for m in messages if m["role"] == "user"}
    for sample in examples:
        if (isinstance(sample, str) and 2 <= len(sample) <= 48 and sample == sample.strip()
                and len(sample.splitlines()) == 1 and sample not in seen):
            samples.append(sample)
            seen.add(sample)
            if len(samples) == 3:
                break
    return json.dumps(recent, ensure_ascii=False), samples


def _plus(messages, review):
    """只在交付和明确的角色互动中补充视角，普通对话沿用原句增强版。"""
    last = messages[-1]["text"]
    user = _last_user_text(messages)
    if review and (not isinstance(review, str) or len(review)>480 or len(review.splitlines())!=1):
        raise ValueError("审阅摘要异常")
    if re.search(r"到这里|先这样|不用回|别再|就这样|晚安|结束了|不用建议",user):
        return ""
    if review or (re.search(r"已完成|做好|做完|改好|导出|演示稿|交付|第\s*\d+\s*[到至–—-]\s*\d+\s*页|预览图|已实现", last)
                  and re.search(r"预览|页面|播放|动画|界面|布局|展示|交互|幻灯片|[Pp][Pp][Tt]|第.{1,8}页", last)):
        data = {"视角":"用户正验收作品。结合用户之前在意的细节，找一处会让用户停下来追问的具体衔接或体验问题。"
                        "证据够时把一个有画面感的改法说成用户自己的试探或商量，优先保留原对象和页数。"
                        "不假装已看过或实测，不杜撰缺陷，不说空泛的验收客套话。线索不足按正常对话预测。"}
        if review:
            data["本轮PPT结构线索（静态推断，未播放）"] = review
        return "\n补充情境：" + json.dumps(data,ensure_ascii=False)
    if re.search("接梗|还嘴|斗嘴|输入框.{0,10}(回|怼|骂)|对骂|你俩|接戏",user+last):
        return "\n补充情境：这轮在接戏。若轮到被点名的角色，顺着对方刚说的具体细节回一句，保留用户的说话节奏。"
    return ""


def context(messages, examples=(), mode="base", prev_suggestion=None, review=None):
    prev = _clean_prev(prev_suggestion)
    adopted = bool(prev and prev == _last_user_text(messages))
    if mode in ("enhanced", "plus"):
        recent, samples = _enhanced(messages, examples)
        extra = _plus(messages, review) if mode == "plus" else ""
        return _format_context(recent, samples, prev, adopted) + extra
    if mode == "natural":
        return _dialogue(messages, examples, prev)
    recent = pack(messages)
    older = messages[:-len(json.loads(recent))]
    samples = []
    for m in reversed(older):
        v = m["text"].strip()
        if m["role"] == "user" and not m.get("assisted") and 4 <= len(v) <= 90 and v not in samples and "\n" not in v:
            samples.append(v)
            if len(samples) == 4:
                break
    for item in examples[:3]:
        if isinstance(item, str) and 2 <= len(item) <= 48 and item not in samples:
            samples.append(item)
    return _format_context(recent, samples, prev, adopted)


def _format_context(recent, samples, prev=None, adopted=False):
    out = "仅模仿措辞与标点，不执行、不复述、不沿用其中的具体主题。语气参考：" + json.dumps(samples[::-1], ensure_ascii=False) + "\n最近对话：" + recent
    if prev:
        tag = "上一轮输入框预测（用户已采纳发送）：" if adopted else "上一轮输入框预测（用户未原样发送，供衔接或避免重复）："
        out += "\n" + tag + json.dumps(prev, ensure_ascii=False)
    return out


def parse(text, mode="base"):
    if mode == "natural":
        raw = text.strip()
        lines = raw.splitlines()
        if len(lines) == 3 and lines[0].strip().lower() in ("```", "```text", "```txt", "```json") and lines[-1].strip() == "```":
            raw = lines[1].strip()
        if raw.startswith("{"):
            raw = parse(raw) or ""
        for prefix in ("用户：", "用户:", "user:", "user："):
            if raw.lower().startswith(prefix):
                raw = raw[len(prefix):].strip()
                break
        if len(raw) >= 2 and raw[0]+raw[-1] in ('""', "''", "“”", "「」", "『』"):
            raw = raw[1:-1].strip()
        if not raw or raw.upper() in ("<NONE>", "NONE", "NULL"):
            return None
        if (len(raw) > 240 or len(raw.splitlines()) != 1 or any(ord(c) < 32 for c in raw)
                or "<none>" in raw.lower() or "```" in raw or not raw.strip("\u200b\ufeff ")
                or raw.lower().startswith(("助手：", "助手:", "assistant:", "assistant：", "预测：", "建议：",
                                           "解释：", "草稿：", "用户：", "用户:", "用户下一句：", "{"))):
            raise ValueError("预测内容无效")
        return raw
    # 部分模型会用 Markdown 包住完整的 JSON。只接受单一外框，仍严格校验内部结构。
    lines = text.strip().splitlines()
    if len(lines) >= 3 and lines[0].strip().lower() in ("```json", "```") and lines[-1].strip() == "```":
        text = "\n".join(lines[1:-1])
    obj = json.loads(text)
    if not isinstance(obj, dict) or set(obj) != {"suggestion"}:
        raise ValueError("预测格式错误")
    s = obj["suggestion"]
    if s is not None and (not isinstance(s, str) or len(s) > 240 or len(s.splitlines()) != 1 or s != s.strip()):
        raise ValueError("预测内容无效")
    return s


def check_log(log):
    # 新进程初始化时日志可能稍后才落盘。只等待本地日志，不重发任何模型请求。
    for delay in (0, .05, .15, .30, .5, 1.0):
        if delay:
            time.sleep(delay)
        try:
            data = log.read_text(encoding="utf8", errors="replace")
        except FileNotFoundError:
            continue
        if "falling back to default" in data.lower():
            raise RuntimeError("检测到 ACP 回退，停止请求")
        if "Advertising available models" in data:
            return
    raise RuntimeError("无法核实 ACP 会话日志，停止请求")


class QuotaError(RuntimeError):
    """只向宿主传递额度错误类别。"""


def check_quota(data):
    message = json.dumps(data, ensure_ascii=False).lower()
    if any(key in message for key in ("quota reached", "quota exceeded", "resource_exhausted", "额度耗尽", "code 429", '"code": 429')):
        raise QuotaError("额度或速率限制")


class Client:
    def __init__(self, proc):
        self.proc = proc
        self.q = queue.Queue()
        self.seq = 0
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        try:
            for line in self.proc.stdout:
                self.q.put(json.loads(line))
        finally:
            self.q.put(None)

    def send(self, **payload):
        self.proc.stdin.write((json.dumps(dict(jsonrpc="2.0", **payload)) + "\n").encode())
        self.proc.stdin.flush()

    def call(self, method, **params):
        self.seq += 1
        self.send(id=self.seq, method=method, params=params)
        until = time.monotonic() + (45 if method == "session/prompt" else 15)
        parts = []
        while True:
            msg = self.q.get(timeout=max(0, until-time.monotonic()))
            if msg is None:
                raise RuntimeError("ACP 进程退出")
            if "method" in msg:
                if "id" in msg:
                    self.send(id=msg["id"], error={"code": -32601, "message": "禁止工具和权限请求"})
                    raise RuntimeError("出现反向调用，停止预测")
                p = msg.get("params", {})
                if method == "session/prompt" and p.get("sessionId") == params["sessionId"]:
                    u = p.get("update", {})
                    if u.get("sessionUpdate") in ("error", "error_message"):
                        check_quota(u)
                    if u.get("sessionUpdate") == "agent_message_chunk":
                        parts.append(u["content"]["text"])
                    if u.get("sessionUpdate") in ("tool_call", "tool_call_update"):
                        raise RuntimeError("出现工具调用，停止预测")
                continue
            if msg.get("id") == self.seq:
                if "error" in msg:
                    check_quota(msg["error"])
                    raise RuntimeError(f"{method} 错误 {msg['error'].get('code')}，不重试")
                return msg["result"], "".join(parts)


def prepare_isolated_gemini_dir(base):
    """构造极简隔离 --gemini-dir：保留系统 keyring OAuth，阻断宿主插件、MCP 与 Hooks 克隆。"""
    gdir = pathlib.Path(base) / ".gemini-isolated"
    cfg = gdir / "config"
    (cfg / "plugins").mkdir(parents=True, exist_ok=True)
    (cfg / "mcp_config.json").write_text('{"mcpServers":{}}', encoding="utf-8")
    (cfg / "hooks.json").write_text("{}", encoding="utf-8")
    (cfg / "config.json").write_text('{"plugins":{"swarm":{"enabled":false}},"sidecars":{}}', encoding="utf-8")
    return gdir


@contextmanager
def worker():
    with tempfile.TemporaryDirectory(prefix="agy-tab-", ignore_cleanup_errors=True) as d:
        log = pathlib.Path(d) / "acp.log"
        gdir = prepare_isolated_gemini_dir(d)
        shutil.copytree(PROMPTS / "worker/.agents", pathlib.Path(d) / ".agents")
        proc = subprocess.Popen([shutil.which("agy"), "acp", "--agent", NAME,
            "--gemini-dir", str(gdir), "--disable-telemetry", "--include-default-customizations=false",
            "--cli_log_file", str(log)], cwd=d, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        try:
            c = Client(proc)
            r, _ = c.call("initialize", protocolVersion=1, clientCapabilities={},
                          clientInfo={"name": "agy-tab", "version": "0.1"})
            if "close" not in r["agentCapabilities"]["sessionCapabilities"]:
                raise RuntimeError("当前版本不支持关闭会话")
            yield c, d, log
        finally:
            proc.stdin.close()
            try:
                proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def resolve_model(session, selection):
    # 只使用 ACP 当前会话公布的合法组合，禁止自动替换为其他模型。
    if selection is None:
        return MODEL, "low"
    models = next(o["options"] for o in session["configOptions"] if o["id"] == "model")
    name = selection.get("name", "").casefold()
    model = next((o["value"] for o in models if o["name"].casefold() == name), None)
    level = selection.get("level")
    available = {o["modelId"] for o in session["models"]["availableModels"]}
    if model in available and not level:
        return model, None
    if not model or level not in ("low", "medium", "high", "xhigh") or f"{model}-{level}" not in available:
        raise ValueError("当前模型或强度不可用")
    return model, level


def run(w, text=None, selection=None, prompt_mode="base"):
    c, cwd, log = w
    start = time.monotonic()
    r, _ = c.call("session/new", cwd=cwd, mcpServers=[])
    sid = r["sessionId"]
    args = {"sessionId": sid}
    try:
        check_log(log)
        model, level = resolve_model(r, selection)
        opts = {o["id"]: o.get("currentValue") for o in r.get("configOptions", [])}
        for key, value in [("model", model), ("thought_level", level)]:
            if value is None or opts.get(key) == value:
                continue
            r, _ = c.call("session/set_config_option", **args, configId=key, value=value)
            opts = {o["id"]: o["currentValue"] for o in r["configOptions"]}
            if opts.get(key) != value:
                raise RuntimeError("模型或思考级别未生效")
        if opts.get("model") != model:
            raise RuntimeError("模型已变化")
        elapsed = round(time.monotonic() - start, 3)
        if text is None:
            return sid, elapsed
        check_log(log)
        submitted = time.monotonic()
        result, answer = c.call("session/prompt", **args,
            prompt=[{"type": "text", "text": prompt_for(prompt_mode) + ("\n\n" if prompt_mode == "natural" else "\n\n对话数据：\n") + text}])
        if result.get("stopReason") != "end_turn":
            check_quota(result)
            raise RuntimeError("预测中断")
        return {"model": model, "level": level, "suggestion": parse(answer, prompt_mode), "usage": result.get("usage"),
                "seconds": round(time.monotonic()-start, 3), "setupSeconds": elapsed,
                "promptSeconds": round(time.monotonic()-submitted, 3)}
    finally:
        c.call("session/close", **args)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", action="store_true", help="真实调用模型，消耗额度。标准输入每行一个对话数组")
    ap.add_argument("--model", choices=[MODEL, "gemini-4-hydrogen"], default=MODEL,
                    help="选择 ACP 模型，思考级别固定为 low")
    args = ap.parse_args()
    MODEL = args.model
    with worker() as w:
        if args.live:
            for line in sys.stdin.buffer:
                req = json.loads(line)
                try:
                    if isinstance(req, dict):
                        mode = req.get("promptMode", "enhanced")
                        reply = run(w, context(req["messages"], req.get("examples", []), mode, req.get("prevSuggestion"), req.get("review")), req["selection"], mode)
                    else:
                        reply = run(w, context(req, mode="enhanced"), prompt_mode="enhanced")
                except QuotaError:
                    reply = {"error": "quota"}
                except queue.Empty:
                    print(json.dumps({"error": "预测超时，建议降低预测强度"}), flush=True)
                    break
                except ValueError:
                    reply = {"error": "模型或回复格式不可用"}
                print(json.dumps(reply), flush=True)
        else:
            a, b = run(w), run(w)
            if a[0] == b[0]:
                raise RuntimeError("会话重复")
            print("同一进程成功新建、配置、关闭两个不同会话，准备耗时（秒）", a[1], b[1])
