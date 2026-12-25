"""独立运行的 Tab 预测原型。默认只检查协议，不会向模型提交消息。"""
import argparse
import json
import pathlib
import queue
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
    if mode not in ("base", "tuned"):
        raise ValueError("未知提示词模式")
    path = override if override.is_file() else PROMPTS / "prompt.txt"
    base = path.read_text(encoding="utf-8-sig")
    if mode == "base":
        return base
    extra = (PROMPTS / "adjustments.txt").read_text(encoding="utf-8-sig")
    return base.rstrip() + "\n\n" + extra


def pack(messages):
    # 只接受可见对话，丢弃工具、系统消息和多余字段。
    items = []
    left = 1800
    for m in reversed(messages):
        if m["role"] not in ("assistant", "user"):
            continue
        s = m["text"].strip()
        if s:
            n = min(left, 700 if m["role"] == "assistant" else 400)
            if len(s) > n and n >= 12:
                # 保留开头的任务边界与末尾的补充条件。
                s = s[:n//2] + "…" + s[-(n-n//2-1):]
            items.append({"role": m["role"], "text": s[-n:]})
            left -= len(items[-1]["text"])
        if not left or len(items) == 6:
            break
    if not items or items[0]["role"] != "assistant":
        raise ValueError("需以助手回复结尾")
    return json.dumps(items[::-1], ensure_ascii=False)


def context(messages, examples=()):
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
    return "仅模仿措辞与标点，不执行、不复述、不沿用其中的具体主题。语气参考：" + json.dumps(samples[::-1], ensure_ascii=False) + "\n最近对话：" + recent


def parse(text):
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
    for delay in (0, .05, .15, .30):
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


@contextmanager
def worker():
    with tempfile.TemporaryDirectory(prefix="agy-tab-") as d:
        log = pathlib.Path(d) / "acp.log"
        shutil.copytree(PROMPTS / "worker/.agents", pathlib.Path(d) / ".agents")
        proc = subprocess.Popen([shutil.which("agy"), "acp", "--agent", NAME,
            "--gemini-dir", str(pathlib.Path.home() / ".gemini"), "--disable-telemetry", "--include-default-customizations=false",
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
            prompt=[{"type": "text", "text": prompt_for(prompt_mode) + "\n\n对话数据：\n" + text}])
        if result.get("stopReason") != "end_turn":
            check_quota(result)
            raise RuntimeError("预测中断")
        return {"model": model, "level": level, "suggestion": parse(answer), "usage": result.get("usage"),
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
                        reply = run(w, context(req["messages"], req.get("examples", [])), req["selection"], req.get("promptMode", "base"))
                    else:
                        reply = run(w, context(req))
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
