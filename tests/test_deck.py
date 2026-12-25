"""使用临时合成演示稿测试，不读取用户文档。"""
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent/"src"))
import deck
import predictor


def element(name, x, y, w=50, h=50, tag="sp", body=""):
    return (f'<{tag}><cNvPr name="{name}"/><xfrm><off x="{x}" y="{y}"/>'
            f'<ext cx="{w}" cy="{h}"/></xfrm>{body}</{tag}>')


def build(path, bodies, hidden=(), external=False):
    with zipfile.ZipFile(path, "w") as z:
        ids, refs = [], []
        for i, body in enumerate(bodies, 1):
            # 文件名的数值顺序与实际页序相反。
            n = 20-i
            ids.append(f'<sldId r:id="r{i}"/>')
            refs.append(f'<r Type="p/slide" Id="r{i}" Target="slides/slide{n}.xml"/>')
            z.writestr(f'ppt/slides/slide{n}.xml',
                       f'<sld xmlns="p" xmlns:r="r" show="{int(i not in hidden)}"><spTree>{body}</spTree></sld>')
            mode='TargetMode="External"' if external else ''
            z.writestr(f'ppt/slides/_rels/slide{n}.xml.rels',
                       f'<rels><r Type="p/chart" Id="chart" {mode} Target="../charts/sample.xml"/></rels>')
        z.writestr('ppt/presentation.xml','<p xmlns:r="r"><sldSz cx="1000" cy="1000"/><sldIdLst>'
                   +''.join(ids)+'</sldIdLst></p>')
        z.writestr('ppt/_rels/presentation.xml.rels','<rels>'+''.join(refs)+'</rels>')
        series=''.join(f'<pt idx="{i}"><v>{v}</v></pt>' for i,v in enumerate([0,8.7,6,4,5,9.2,1]))
        z.writestr('ppt/charts/sample.xml','<line><lineChart><ser><val>'+series+'</val></ser></lineChart></line>')
        z.writestr('ppt/notesSlides/notesSlide1.xml','不要把备注送进预测')


class SlideTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'临时.pptx'
        self.chart=element("曲线", 0,0,900,900,"graphicFrame",'<chart r:id="chart"/>')
        self.mid=self.chart+element('!!指示圈',425,650)
        self.end=self.chart+element('!!指示圈',725,210)+'<transition><morph/></transition>'
        self.labels=''.join(element(f'!!桥号{i}',i*80,40,body=f'<t>{i}</t>') for i in range(1,7))
        self.pic=element('桥面实景 敏感文本',40,0,700,800,"pic")

    def test_curve_matches_real_order(self):
        build(self.path,['',self.chart,self.mid,self.end])
        finding,=deck.inspect_file(self.path)
        self.assertIn("第2–4页",finding)
        self.assertIn("8.7 → 4 → 9.2",finding)
        self.assertNotIn("备注",finding)

    def test_fixed_or_hidden(self):
        build(self.path,[self.chart+element('起始圈',125,180),self.mid,self.end])
        self.assertFalse(deck.inspect_file(self.path))
        build(self.path,[self.chart,self.mid,self.end], hidden=(2,))
        self.assertFalse(deck.inspect_file(self.path))
        build(self.path,[self.chart,self.mid,self.end], external=True)
        self.assertFalse(deck.inspect_file(self.path))

    def test_numbered_objects(self):
        build(self.path,[self.labels,self.labels,self.pic])
        finding,=deck.inspect_file(self.path)
        self.assertIn("1–6",finding)
        self.assertIn("桥",finding)
        self.assertNotIn("敏感文本",finding)
        for picture in (self.pic.replace('桥面','天空'), self.pic+'<transition><morph/></transition>'):
            build(self.path,[self.labels,self.labels,picture])
            self.assertFalse(deck.inspect_file(self.path))

    def test_invalid_archive(self):
        with zipfile.ZipFile(self.path,'w') as f:
            f.writestr("ppt/presentation.xml",'<!DOCTYPE r><r/>')
        with self.assertRaises(ValueError):
            deck.inspect_file(self.path)
        with patch('tkinter.Tk'), patch('tkinter.filedialog.askopenfilename',return_value=''):
            self.assertEqual(deck.choose(),{"cancelled":True})

    def test_mode_and_boundaries(self):
        self.assertEqual(predictor.prompt_for("plus"),predictor.prompt_for("base"))
        rows=[dict(role="user",text="再看看"),dict(role="assistant",text="好的")]
        plain = predictor.context(rows,mode="plus")
        reviewed = predictor.context(rows,mode="plus",review="文件摘要")
        self.assertTrue(reviewed.startswith(plain))
        self.assertIn("本轮PPT",reviewed)
        self.assertIn("文件摘要",reviewed)
        self.assertNotIn("文件摘要",plain)
        self.assertNotIn("文件摘要",predictor.context(rows,mode="enhanced",review="文件摘要"))
        rows[1]["text"]="做好啦，第4–6页用了同一张图"
        self.assertIn("验收",predictor.context(rows,mode="plus"))
        rows[0]["text"]="今天到这里吧"
        self.assertIn("收尾",predictor.context(rows,mode="plus"))
        with self.assertRaises(ValueError):
            predictor.context(rows,mode="plus",review="两行\n文字")
