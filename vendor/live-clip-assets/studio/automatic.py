"""Two-input, local subtitle layout."""
import re,subprocess,array,math,sys
from pathlib import Path
ROOT=Path(__file__).parent
ALIASES=dict(x.split(':') for x in """北大:北京大学 清华:清华大学 复旦:复旦大学 上交大:上海交通大学 上海交大:上海交通大学 浙大:浙江大学 南大:南京大学 中科大:中国科学技术大学 国科大:中国科学院大学 北航:北京航空航天大学 北理工:北京理工大学 北邮:北京邮电大学 北交:北京交通大学 北科大:北京科技大学 北科:北京科技大学 南航:南京航空航天大学 南理工:南京理工大学 武大:武汉大学 华科:华中科技大学 华科大:华中科技大学 西交大:西安交通大学 西工大:西北工业大学 哈工大:哈尔滨工业大学 哈工程:哈尔滨工程大学 大工:大连理工大学 中大:中山大学 中山:中山大学 华工:华南理工大学 华南理工:华南理工大学 川大:四川大学 厦大:厦门大学 南开:南开大学 东南大学:东南大学 同济:同济大学 吉大:吉林大学 山大:山东大学 中南大学:中南大学 湖大:湖南大学 成电:电子科技大学 西电:西安电子科技大学 南邮:南京邮电大学 华师大:华东师范大学 北师大:北京师范大学 华中师大:华中师范大学 北外:北京外国语大学 北林:北京林业大学 中农:中国农业大学 中财:中央财经大学 上财:上海财经大学 西财:西南财经大学 中政:中国政法大学 北化:北京化工大学 郑大:郑州大学 苏大:苏州大学 深大:深圳大学 南科大:南方科技大学 天大:天津大学 重大:重庆大学 东北大:东北大学 中国人大:中国人民大学 兰大:兰州大学 中南财:中南财经政法大学""".split())
for ambiguous in ['中山','重大','天大','东北大','湖大','中大','山大','华工','华师大','北交','北科','南大','上交','北化']:
    ALIASES.pop(ambiguous,None)
MAJORS="""计算机科学与技术 计算机类 计算机 软件工程 人工智能 数据科学与大数据技术 数据科学 大数据 信息安全 网络安全 网络空间安全 电子信息工程 电子信息类 电子信息 微电子科学与工程 微电子 集成电路 电子科学与技术 通信工程 通信 电气工程及其自动化 电气工程 电气 自动化 机器人工程 机器人 智能制造 机械工程 机械设计制造及其自动化 机械类 机械 车辆工程 交通运输 航空航天 飞行器设计 飞行器动力工程 能源与动力工程 新能源 光电信息科学与工程 光电 物联网工程 数学与应用数学 数学 统计学 物理学 化学工程与工艺 化工 材料科学与工程 材料类 材料 生物医学工程 生物工程 生物科学 生物技术 临床医学 临床 口腔医学 口腔 医学类 基础医学 药学 护理学 中医学 法学 法律 金融学 金融工程 金融 会计学 会计 财务管理 审计学 经济学 工商管理 汉语言文学 新闻传播 新闻学 外国语言文学 英语 教育学 心理学 建筑学 土木工程 土木 环境工程 环境科学 农学 地质学 测绘工程 水利工程 船舶与海洋工程 管理科学与工程 工业工程 信息管理与信息系统 工程力学 安全工程 交通工程 经济管理 经济与金融 国际经济与贸易 师范类 公共管理""".split()
TOPICS="""保研率 考研率 升学率 就业率 录取分数线 录取位次 录取分数 最低分 分数线 平均分 最低位次 省排名 省排 排名 位次 学费 薪资 待遇 年薪 月薪 性价比 就业前景 就业方向 就业质量 实习机会 工作机会 选择权 优先级 核心竞争力 竞争力 认可度 含金量 第一志愿 第一学历 本硕博 本硕连读 提前批 中外合作办学 中外合作 中外合办 强基计划 专项计划 综合评价 双一流 双非 选调生 选调 考公 考编 体制内 体制外 公务员 事业单位 央国企 国企 私企 外企 民企 大厂 互联网 新能源 半导体 芯片 制造业 科研院所 研究所 研究生 博士生 硕士生 本科生 本科毕业 硕士毕业 本科 硕士 博士 留学 出国 深造 考研 保研 就业 转专业 调剂 冲稳保 冲一冲 稳一稳 保底 学科评估 学科实力 专业实力 城市选择 城市发展 地理位置 地理优势 校区 平台优势 行业优势 优势专业 王牌专业 国家重点实验室 军工 建议 不建议 不推荐 优先考虑 不值得 值得 不一定 不可能 千万不要 一定要 最重要 最核心 关键在于 主要原因 最大的问题 结论 风险 成本 收益 价格 预算 需求 效率 流量 销量 利润 客户 体验 服务 质量 速度 安全性 稳定性""".split()
NUM=re.compile(r'(?:[约近超]|超过|不到|至少|高达)?\d+(?:[,.，]\d+)*(?:[%％]|万|千|亿)?(?:人|元|名|分|位|年|个月|倍|个|所|块|公里|左右|以上|以下)?')
def lex(words):
    return re.compile('|'.join(map(re.escape,sorted(set(words),key=lambda s:(-len(s),s)))))
def resources():
    fonts=ROOT/'fonts'
    roles={'caption':'caption.ttf','upper':'upper.ttf','school':'school.ttf'}
    return {k:str((fonts/v).resolve()) for k,v in roles.items() if (fonts/v).is_file()}
def energy(video):
    p=subprocess.run(['ffmpeg','-v','error','-i',str(video),'-vn','-ar','4000','-ac','1','-f','s16le','-'],stdout=subprocess.PIPE,check=True)
    x=array.array('h',p.stdout)
    return [sum(abs(v) for v in x[i:i+80])/80 for i in range(0,len(x),80)]
def onset(env,c,offset):
    t=c['start'];duration=c['end']-t
    expect=t+duration*offset/max(1,len(c['raw']))
    lo=max(round(t*50),round(expect*50)-4)
    hi=min(len(env),round(expect*50)+5)
    if lo>=hi:return 0
    i=max(range(lo,hi),key=lambda j:env[j]-env[max(j-2,0)]*.65)
    return round(max(0,min(duration-.46,i/50-t)),3)
def plan(rows,video):
    pictures={p.stem:p for p in (ROOT/'crests').glob('*.png')}
    schools={k:k for k in pictures}
    schools.update(ALIASES)
    corpus=' '.join(c['raw'] for c in rows)
    for alias,full in [('北交','北京交通大学'),('北科','北京科技大学'),('华工','华南理工大学'),('华师大','华东师范大学'),('山大','山东大学'),('湖大','湖南大学'),('重大','重庆大学'),('天大','天津大学'),('中大','中山大学')]:
        if full in corpus:schools[alias]=full
    if '川大山大' in corpus or '山大川大' in corpus:schools['山大']='山东大学'
    if '北交' in corpus and '北科' in corpus:schools.update(北交='北京交通大学',北科='北京科技大学')
    schools.pop('成电',None)
    schools.update(电子科大='电子科技大学',上外='上海外国语大学',中国政法='中国政法大学',对外经贸='对外经济贸易大学',西南财大='西南财经大学',中南财大='中南财经政法大学',华东理工='华东理工大学',华北电力='华北电力大学',中海洋='中国海洋大学',北工业='北京工业大学')
    if '中南大学' in corpus:schools['中南']='中南大学'
    sch,maj,top=map(lex,(schools,MAJORS,TOPICS))
    env=energy(video)
    used=set()
    holds=0
    prev=None
    last=-20
    for i,c in enumerate(rows):
        raw=c['raw'];text=raw.strip('，。！？、,.!? ')
        dur=c['end']-c['start']
        start=c['start']
        ss=[]
        for m in sch.finditer(text):
            token=m[0]
            left=text[:m.start()];right=text[m.end():]
            if len(token)<=3:
                if token=='山大' and left.endswith(('中','佛','乐','燕','黄','井冈','昆','鞍','唐','泰','鲁','青')):continue
                if token in ('重大','天大','中大','湖大','北外','中南') and text!=token and not (right.startswith(('的','是','和','跟','与','比','、','在','大学','学院','这','里','有','专业')) or left.endswith(('对于','报考','就读','选择','读','去','比如','包括','和','跟','与','、','至于','选'))):continue
                if token=='中南' and right.startswith(('财','林','民','部','海')):continue
                if token=='北科' and left.endswith(('西','东','华','河','湖')):continue
                if token=='北大' and left.endswith(('东','西','华','河','湖','陕','南','山','中','江','科')):continue
                if token=='电子科大' and left.endswith('西安'):continue
            ss.append(m)
        ms=[m for m in maj.finditer(text) if not text[m.end():].startswith(('所','研究所','大学','学院')) and not any(m.start()<s.end() and s.start()<m.end() for s in ss)]
        ts=list(top.finditer(text))
        numbers=list(NUM.finditer(text))
        c.update(highlight='',size=min(65,max(47,round(920/max(1,len(text))))))
        choices=[m for m in numbers if not m[0].isdigit() or len(m[0])>=2]+ms+ts+ss
        if choices:c['highlight']=choices[0][0]
        prev_ok=prev and start-prev['stop']<.32 and prev['upper']
        def put(kind,label,pos=0,sz=70,y=1230,motion='rise'):
            nonlocal holds,last
            same=prev_ok and prev['upper']==label and prev['style']==kind
            c.update(style=kind,upper=label,us=sz,uy=y,motion='still' if same else motion,delay=0 if same else onset(env,c,pos))
            if dur<.34 and not same:c['motion']='still'
            if text==label or text in label.split('|') or (kind=='school' and text in schools and schools[text]==label):
                c.update(caption='',delay=0)
            if c['highlight'] and (c['highlight'] in label or schools.get(c['highlight']) in label.split('|')):c['highlight']=''
            holds=0;last=start
        if ss and (dur>=.48 or (text in schools and dur>=.10)):
            names=list(dict.fromkeys(schools[m[0]] for m in ss))[:2]
            if len(names)==1 and prev_ok and prev['raw'].strip('，、。与和跟及/') in schools and prev['style']=='school' and text.strip('和跟及与还有、') in schools and prev['upper']!=names[0]:
                names.insert(0,prev['upper'])
            used.update(names)
            if len(names)==2:
                put('compare','|'.join(names),ss[0].start(),56,1240)
                if len(ss)>1 and c['motion']!='still':
                    c['second']=min(max(0,dur-.26),max(.18,onset(env,c,ss[1].start())))
                if text in schools or (len(ss)==2 and not sch.sub('',text).strip('和与及跟、，,还有/')): c['caption']='';c['delay']=0
            else:put('school',names[0],ss[0].start(),66,1225)
        elif ms and dur>=.42 and (len(text)<=10 or text.endswith(ms[-1][0]) or len(ms)>1):
            vals=list(dict.fromkeys(m[0] for m in ms))[:4]
            if prev_ok and prev['style'] in ('major','group') and len(text)<=7 and len(prev['upper'].split('|'))<4:
                vals=list(dict.fromkeys(prev['upper'].split('|')+vals))[:4]
            if len(vals)>1:
                put('group','|'.join(vals),ms[0].start(),62,1120,'still' if prev_ok and prev['style']=='group' else 'rise')
                if not maj.sub('',text).strip('和与及跟、，,还有'):c['caption']='';c['delay']=0
            else:put('major',vals[0],ms[0].start(),73,1235,'pop')
        elif dur>=.58 and len(text)<=12 and re.search(r'^(?:答案是|最重要的是|结论是|最关键的是|原因是|重点是|最核心的是).{2,7}$',text):
            put('plain',text,0,80,1310,'pop')
        elif prev_ok and not ss and holds<2 and start-last<2.8 and prev['style'] in ('school','compare','group','major') and not re.match('但是|那么|接下来|另外|然后|第二|第三|再看|请问|所以|比如说',text):
            for k in ['upper','us','uy','style']:c[k]=prev[k]
            if c['highlight'] in c['upper']:c['highlight']=''
            holds+=1
        elif dur>=.62 and len(text)<=10 and re.search('怎么选|怎么办|为什么|值不值|好不好|能不能|选哪个|[？?]$',raw):
            put('plain',text,0,83,1310,'pop')
        elif ts and dur>=.58 and (text==ts[0][0] or (start-last>=2.5 and len(ts[0][0])>=3 and len(text)<=14)):
            key=ts[0][0]
            if key not in ['建议','值得','不一定','一定要','不可能','不建议','不值得','不推荐'] and not re.search(r'[没不无非未别]',text[:ts[0].start()]):
                put('cream',key,ts[0].start(),73,1230,'fade')
        elif numbers and dur>=.58 and text==numbers[0][0] and len(text)>=3 and text not in ['985','211']:
            put('plain',text,0,94,1315,'pop')
        if c['upper'] and c['caption'] and c['upper'] in text and text.startswith(c['upper']) and len(text)-len(c['upper'])>=3 and c['delay']<.14:
            c['caption']=text[len(c['upper']):].lstrip('，,：:')
        if c['upper'] and c['style'] in ('major','school','cream') and text.endswith(c['upper']) and len(text)>len(c['upper']) and c['delay']<dur-.32:
            c['caption']=text[:-len(c['upper'])]
        if c['style']=='group' and ms and text.endswith(ms[-1][0]) and len(ms)==1 and c['caption']:
            c['caption']=text[:-len(ms[-1][0])]
        if c['caption'] and c['style']=='school' and ss and text.startswith(ss[0][0]) and len(text)-len(ss[0][0])>=3 and c['delay']<=.1 and c['upper']==schools[ss[0][0]]:
            c['caption']=text[len(ss[0][0]):].lstrip('，,：:')
        if not c['caption'] and not c['upper']:c['caption']=raw
        if not c['caption']:c['delay']=0
        if c['highlight'] not in c['caption']:c['highlight']=''
        prev=c
    # Preserve the full metric including qualifying words and units.
    metric=re.compile(r'^(?:的)?((?:平均|本科|整体|本科生)?(?:保研率|就业率|升学率|录取率|深造率|考研率|留学率))((?:超过|达到|约|接近|只有|不到|高达|是)?[0-9.]+[%％](?:以上|左右|以下)?)?$')
    last_metric=None
    for i,c in enumerate(rows):
        if c['style']!='school':continue
        m=sch.match(c['raw'])
        if not m:continue
        value=metric.fullmatch(c['raw'][m.end():].strip('，。'))
        if not value:continue
        extra=not value[2] and i+1<len(rows) and re.fullmatch(r'(?:超过|达到|约|接近|只有|不到|高达|是)?[0-9.]+[%％](?:以上|左右|以下)?',rows[i+1]['raw'])
        if not value[2] and not extra:continue
        school=c['upper']
        left=''
        if last_metric and last_metric[0]==value[1] and i-last_metric[1]<=2 and last_metric[2]!=school:
            left=last_metric[3]+'|'
        for j in range(i,i+1+int(bool(extra))):
            data=school+'^'+value[1]+'^'+(value[2] or (rows[j]['raw'] if j!=i else ''))
            rows[j].update(upper=left+data,style='compare',caption='',highlight='',delay=0,uy=1240,us=57,motion='still' if left or j!=i else 'fade')
        last_metric=value[1],j,school,data
    # Collapse consecutive lists without repeating earlier animations.
    for i,c in enumerate(rows):
        if c['style'] not in ('compare','school') or '^' in c['upper']:continue
        label=c['raw'].strip('，、。与和跟及/')
        if label not in schools:continue
        seq=[]
        for k in range(i,max(-1,i-4),-1):
            key=rows[k]['raw'].strip('，、。与和跟及/')
            if key not in schools or (k<i and rows[k+1]['start']-rows[k]['stop']>.28):break
            seq.insert(0,schools[key])
        if len(set(seq))<3:continue
        seq=list(dict.fromkeys(seq))
        c.update(style='schoolgrid',upper='|'.join(seq),uy=1135,us=52,caption='',highlight='',motion='fade',delay=0)
        used.update(seq)
        for follow in rows[i+1:i+3]:
            if follow['style']!='school' or follow['upper']!=seq[-1] or follow['motion']!='still':break
            follow.update(style='schoolgrid',upper=c['upper'],uy=1135,us=52)
    return {k:pictures[k] for k in sorted(used) if k in pictures}
