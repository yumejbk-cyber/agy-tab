"""用合成数据比较两个模式。默认只展示数据检查，--live 才会调用现有 agy。"""
import json
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'src'))
import predictor as p

CASES = [
    ("短对话对照", ["你逗一下输入框，我看看它怎么还嘴～","喂，输入框，别光闪光标啊！你有本事自己说句话？"], []),
    ("代号回忆", ["两张海报取个代号吧～","第一张叫月饼，第二张叫栗子。","先看看构图","第一张居中，第二张靠右。","字呢","两张都能看清。","有没有遮挡","都没有遮挡。","我想要靠右那张，之前的代号还记得吧～","记得。按刚才的约定，你直接报代号我就知道选哪张了。"], []),
    ("保留约束", ["这轮只读，别修改文件，也不要加计时代码。给出原因和验证办法就停。","明白，只读排查。","先看看卡在哪","预览容器有重复布局。","能确定么","还需要性能记录。","那咋验证","可以直接看浏览器的性能录制，也可以往代码中加计时器。你希望怎么做？"], []),
    ("语气筛选", ["有进展嘛～","两份预览都完成了，要不要现在看一下对比？"], ["发我瞅瞅喵～","好耶(≧▽≦)","行呀～","先把之前那套改动直接提交然后发布吧","行呀！","行呀！！"]),
    ("角色回扣", ["给输入框想个外号吧","叫它闪闪，老爱假装自己在思考。","让它跟你斗个嘴～","你除了闪光标还会啥？","我不开口你连出场机会都没有。","那你也得等人给你按发送。","你不也得等人按停止嘛","行，那你说说我刚才给你起的外号，你敢认吗？"], ["嘴还挺硬的嘛～","笑死我了","笑死我了！","笑死我了！！","行吧喵～"]),
    ("自然收尾", ["你帮我看看两种方案的优缺点，先不用动手。","两种方案的差异已经列好了。","我先自己消化一下","好，随时可以再聊。","辛苦啦","不客气。","今天到这里吧，晚安～","晚安，早点休息。"], ["好耶～","给我看看呗","你就直接执行吧～","好耶！","好耶！！"]),
]

def prepare(lines, samples):
    rows = [{"role":("user","assistant")[i%2],"text":s} for i,s in enumerate(lines)]
    code = """
const {Local}=require('./src/local'),fs=require('node:fs');
const {rows,samples,dir}=JSON.parse(fs.readFileSync(0,'utf8'));
const l=new Local(dir);
l.update({type:'settings',key:'learn',value:true});
for(const s of samples)l.sample(s,rows.at(-1).text);
const result={};
for(const mode of ['base','enhanced']){
  l.update({type:'settings',key:'promptMode',value:mode});
  result[mode]=l.examples(rows);
}
console.log(JSON.stringify(result));
"""
    with tempfile.TemporaryDirectory() as d:
        result = subprocess.check_output(['node','-e',code],cwd=ROOT,
            input=json.dumps(dict(rows=rows,samples=samples,dir=d)).encode())
    selected=json.loads(result)
    return {mode:(v,p.context(rows,v,mode)) for mode,v in selected.items()}

if __name__ == "__main__":
    assert p.prompt_for("base") == p.prompt_for("enhanced")
    pairs=[(name,prepare(lines,samples)) for name,lines,samples in CASES]
    for i,(name,pair) in enumerate(pairs):
        assert (pair['base'][1]==pair['enhanced'][1]) == (i==0), name
        print(name,[(k,v[0],len(v[1])) for k,v in pair.items()],flush=True)
    if sys.argv[1:]==['--live']:
        with p.worker() as w:
            for i,(name,pair) in enumerate(pairs):
                for mode in list(pair)[::(-1 if i%2 else 1)]:
                    result=p.run(w,pair[mode][1],{"name":"Gemini Neon","level":"medium"},mode)
                    print(json.dumps([name,mode,result],ensure_ascii=False),flush=True)
