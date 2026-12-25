"""本机只读的 PPTX 结构检查。只从文件选择器取得输入，绝不接受聊天中给出的路径。"""
import json
import math
import posixpath
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


def bounds(shape):
    tr = shape.find(".//{*}xfrm")
    if tr is not None:
        off, ext = tr.find("{*}off"), tr.find("{*}ext")
        if off is not None and ext is not None:
            return tuple(int(n) for n in (off.get("x"), off.get("y"), ext.get("cx"), ext.get("cy")))
    return (0, 0, 0, 0)


def rel_id(el):
    return next((v for k, v in el.attrib.items() if k.endswith("}id")), None)


class Deck:
    def __init__(self, archive):
        self.z = archive
        self.remaining = 24 * 1024 * 1024
        self.parts = set(archive.namelist())
        if len(self.parts) > 6000 or len(self.parts) != len(archive.infolist()):
            raise ValueError("包结构异常")

    def read(self, name):
        part = self.z.getinfo(name)
        if part.file_size > min(self.remaining, 3 * 1024 * 1024) or part.flag_bits & 1:
            raise ValueError("文件超限或加密")
        self.remaining -= part.file_size
        raw = self.z.read(part)
        if b"\0" in raw or b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
            raise ValueError("不支持的 XML")
        return ET.fromstring(raw)

    def links(self, name, kind):
        folder, file = posixpath.split(name)
        rel = f"{folder}/_rels/{file}.rels"
        if rel not in self.parts:
            return {}
        result = {}
        for r in self.read(rel):
            if r.get("TargetMode", "Internal") != "Internal" or not r.get("Type", "").endswith("/"+kind):
                continue
            part = posixpath.normpath(posixpath.join(folder, r.get("Target", ""))).lstrip("/")
            if part.startswith("ppt/") and part.endswith(".xml") and part in self.parts:
                result[r.get("Id")] = part
        return result

    def slides(self):
        name = "ppt/presentation.xml"
        root = self.read(name)
        size = root.find("{*}sldSz")
        if size is None:
            raise ValueError("无页面尺寸")
        width, height = int(size.get("cx")), int(size.get("cy"))
        refs = self.links(name, "slide")
        ids = root.findall("./{*}sldIdLst/{*}sldId")
        if len(ids) > 150 or min(width, height) <= 0:
            raise ValueError("页面数量或尺寸超限")
        for i, sid in enumerate(ids, 1):
            name = refs[rel_id(sid)]
            page = self.read(name)
            if page.get("show", "1") in ("0", "false"):
                continue
            yield self.inspect(page, name, i, width, height)

    def inspect(self, page, name, number, width, height):
        slide = dict(page=number, morph=page.find(".//{*}transition/{*}morph") is not None,
                     marks={}, rows={}, pictures=[], curves={}, labels=set())
        charts = self.links(name, "chart")
        for shape in page.find(".//{*}spTree"):
            tag = shape.tag.split("}")[-1]
            meta = shape.find(".//{*}cNvPr")
            if tag not in ("sp", "pic", "graphicFrame") or meta is None or meta.get("hidden") in ("1", "true"):
                continue
            x, y, w, h = bounds(shape)
            if w <= 0 or h <= 0 or x+w <= 0 or y+h <= 0 or x >= width or y >= height:
                continue
            label = meta.get("name", "").lstrip("!")[:80]
            slide["labels"].add(label)
            if tag == "pic" and w*h >= width*height*.15:
                slide["pictures"].append(label + meta.get("descr", "")[:100])
            if tag == "sp":
                text = "".join(t.text or "" for t in shape.iter() if t.tag.split("}")[-1]=="t").strip()
                if re.fullmatch(r"\d{1,3}", text):
                    row = round((y+h/2)*50/height)
                    slide["rows"].setdefault(row, []).append((x, int(text), label))
                geo = shape.find(".//{*}prstGeom")
                if (not text and w < width*.14 and h < height*.2 and
                        (re.search("圈|圆环|ring|marker", label, re.I) or (geo is not None and geo.get("prst")=="ellipse"))):
                    slide["marks"][label] = (x+w/2, y+h/2)
            if tag == "graphicFrame":
                chart = shape.find(".//{*}chart")
                if chart is None or rel_id(chart) not in charts:
                    continue
                for series in self.read(charts[rel_id(chart)]).findall(".//{*}lineChart/{*}ser"):
                    points = series.findall("./{*}val//{*}pt")
                    if not 5 <= len(points) <= 500 or any(int(pt.get("idx"))!=j for j,pt in enumerate(points)):
                        continue
                    try:
                        values = tuple(float(pt.findtext("{*}v")) for pt in points)
                    except (TypeError, ValueError):
                        continue
                    if all(math.isfinite(v) and abs(v)<1e7 for v in values):
                        slide["curves"][values] = (x, y, w, h)
        return slide


def curve_issue(a, b, c):
    if b["morph"] or not c["morph"]:
        return
    for s in a["curves"]:
        box = a["curves"][s]
        if b["curves"].get(s) != box or c["curves"].get(s) != box:
            continue
        x, y, w, h = box
        turns = [j for j in range(1, len(s)-1) if (s[j]-s[j-1])*(s[j+1]-s[j])<0]
        if len(turns)!=3:
            continue
        for marker, mid in b["marks"].items():
            end = c["marks"].get(marker)
            if not end or not marker or marker in a["labels"]:
                continue
            if any(x<=px<=x+w and y<=py<=y+h for px,py in a["marks"].values()):
                continue
            # 图表外框含轴标签，位置只能用于粗略核对，不能声称已播放。
            if not (mid[0]<end[0] and all(y<=p[1]<=y+h and abs((p[0]-x)/w-j/(len(s)-1))<.075
                                        for p,j in zip((mid,end), turns[1:]))):
                continue
            vals=" → ".join(f"{s[j]:.6g}" for j in turns)
            return (f"第{a['page']}–{c['page']}页同一折线有三个转折读数 {vals}。"
                    f"第{a['page']}页图内未检出读数圈，第{b['page']}页才出现，第{c['page']}页同名圈平滑移到下一处。"
                    "可检查第一个转折处是否缺少引导，以及两段移动是否连贯。")


def number_issue(a, b, c):
    if c["morph"] or not c["pictures"] or a["pictures"] or b["pictures"]:
        return
    for row, items in b["rows"].items():
        order = sorted(items)
        nums = [v[1] for v in order]
        if not 4<=len(nums)<=32 or nums != list(range(nums[0], nums[0]+len(nums))):
            continue
        if [v[1] for v in sorted(a["rows"].get(row, []))] != nums:
            continue
        # 只使用两种对象都能印证的短类别，绝不转发原始对象名、图片说明或备注。
        nouns = ("柱","桥","塔","站","楼","梁","车","树","窗","门","岛","船","管","桩","墙","道路","房间","设备","建筑","展品")
        kind = next((k for k in nouns if all(k in n for _,_,n in order) and any(k in n for n in c["pictures"])), "")
        if not kind:
            continue
        return (f"第{a['page']}、{b['page']}页都用一排数字 {nums[0]}–{nums[-1]} 表示{kind}的编号，"
                f"第{c['page']}页换成{kind}的大图，未配置平滑转场。"
                "可检查编号与实物的形状、排列及对应关系，观众是否需要重新定位。")


def inspect_file(path):
    path = Path(path)
    if path.suffix.lower()!=".pptx" or path.stat().st_size>128*1024*1024:
        raise ValueError("不支持的文件")
    with zipfile.ZipFile(path) as z:
        pages = list(Deck(z).slides())
    results = []
    for a,b,c in zip(pages,pages[1:],pages[2:]):
        issue = curve_issue(a,b,c) or number_issue(a,b,c)
        if issue and issue not in results:
            results.append(issue)
    return results[:3]


def choose():
    from tkinter import Tk, filedialog
    app = Tk()
    app.withdraw()
    try:
        app.attributes("-topmost", True)
        path = filedialog.askopenfilename(parent=app,title="仅在本机检查，预览后决定是否用于本轮预测",
                                          filetypes=[("PowerPoint 演示文稿", "*.pptx")])
    finally:
        app.destroy()
    if not path:
        return {"cancelled":True}
    return {"findings":inspect_file(path)}


if __name__=="__main__":
    try:
        print(json.dumps(choose()))
    except Exception:
        print(json.dumps({"error":True}))
