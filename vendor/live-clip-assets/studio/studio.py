"""Local clip builder. Python 3.10+"""
import argparse,base64,contextlib,csv,functools,http.server,json,math,mimetypes,os,re,secrets,shutil,subprocess,threading,time,urllib.parse
from pathlib import Path
from fractions import Fraction
ROOT=Path(__file__).resolve().parent
def read(p):return json.loads(p.read_text('utf-8-sig'))
def save(p,obj):
    tmp=p.with_suffix('.tmp')
    tmp.write_text(json.dumps(obj,ensure_ascii=False,indent=2),'utf8')
    tmp.replace(p)
def probe(f):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(f)]))
def srt(path):
    rows=[]
    for block in re.split(r'\n\s*\n',path.read_text('utf-8-sig').strip()):
        no,span,*lines=block.splitlines()
        def sec(s):
            h,m,t=s.strip().replace(',','.').split(':')
            return int(h)*3600+int(m)*60+float(t)
        a,b=map(sec,span.split('-->'))
        if not lines or not 0<=a<b or (rows and a<rows[-1]['stop']-.001):raise ValueError('无效或重叠字幕 '+no)
        rows.append(dict(id=int(no),start=a,stop=b,raw=''.join(lines)))
    return rows
def sheet(p,d):
    with (p/'storyboard.csv').open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.writer(f)
        w.writerow(['条号','起止秒','口播原文','上层','下层','版式与入场'])
        for c in d['cues']:
            w.writerow(["'"+str(x) if str(x).startswith(('=','+','-','@')) else x for x in [c['id'],f"{c['start']}–{c['end']}",c['raw'],c['upper'],c['caption'],c['style']+' / '+c['motion']]])
def build(p,a):
    info=probe(a.video)
    v=next(i for i in info['streams'] if i['codec_type']=='video')
    if not any(i['codec_type']=='audio' for i in info['streams']):raise ValueError('需要带原声的 MP4')
    dur=float(info['format']['duration'])
    rows=srt(a.srt)
    if rows[-1]['start']>=dur or rows[-1]['stop']>dur+.25:raise ValueError('字幕超出视频')
    from automatic import plan,resources
    cfg=read(a.config) if a.config else {'fonts':resources()}
    terms=cfg.get('terms',{})
    p.mkdir(parents=True,exist_ok=False)
    shutil.copyfile(a.video,p/'video.mp4')
    shutil.copyfile(a.srt,p/'source.srt')
    fonts={}
    for k,f in cfg.get('fonts',{}).items():
        if k not in ['caption','school','upper']:raise ValueError(k)
        shutil.copyfile(a.config.parent/f if a.config else f,p/(k+'.ttf'))
        fonts[k]=k+'.ttf'
    logos={}
    for i,(k,f) in enumerate(cfg.get('logos',{}).items()):
        logos[k]=f'logo{i}.png'
        shutil.copyfile(a.config.parent/f,p/logos[k])
    for i,c in enumerate(rows):
        raw=c['raw']
        end=dur if i==len(rows)-1 else min(rows[i+1]['start'],c['stop']+.12)
        c.update(end=end,upper='',caption=raw,style='plain',motion='still',x=540,y=1427,size=65,ux=540,uy=1240,us=76,highlight='',delay=0,zoom=1)
        matches=sorted((k for k in terms if k and k in raw),key=len,reverse=True)
        if matches:
            k=matches[0]
            kind,label=terms[k]
            if raw==k or raw.endswith(k) and len(raw)-len(k)<=5:
                c.update(upper=label,caption=raw[:-len(k)],style=kind,motion='rise')
            else:c['highlight']=k
        else:
            m=re.search(r'\d+(?:\.\d+)?[%％万亿]?|[一-龥]{2,6}(?:大学|学院)$',raw)
            if m:c['highlight']=m[0]
        c.update(cfg.get('edits',{}).get(str(c['id']),{}))
    if not a.config:
        for i,(name,src) in enumerate(plan(rows,a.video).items()):
            logos[name]=f'logo{i}.png'
            shutil.copyfile(src,p/logos[name])
    d=dict(duration=dur,fps=v['r_frame_rate'],width=v['width'],height=v['height'],revision=0,cues=rows,fonts=fonts,logos=logos,title=cfg.get('title',[]))
    validate(d)
    save(p/'project.json',d)
    sheet(p,d)
    print(len(rows),'条',dur,'秒', '缺少字体 '+','.join(sorted({'school','caption','upper'}-fonts.keys())) if len(fonts)<3 else '已配置三种字体')
def validate(d):
    for i,c in enumerate(d['cues']):
        if not 0<=c['start']<c['end']<=d['duration']+.001 or not 0<=c['delay']<c['end']-c['start']:raise ValueError('时序错误 '+str(c['id']))
        if i and d['cues'][i-1]['end']>c['start']+.001:raise ValueError('重叠 '+str(c['id']))
        if not 1<=c['zoom']<=1.35 or min(c['size'],c['us'])<12 or max(c['size'],c['us'])>180:raise ValueError('尺寸错误')
    if d['cues'][-1]['end']!=d['duration']:raise ValueError('末句须留至片尾')
@contextlib.contextmanager
def serve(p,editable):
    key=secrets.token_hex(18)
    files={'':ROOT/'index.html','app.js':ROOT/'app.js','project.json':p/'project.json','video.mp4':p/'video.mp4'}
    for f in p.iterdir():
        if re.fullmatch(r'logo\d+\.png|(school|caption|upper)\.ttf',f.name):files[f.name]=f
    lock=threading.Lock()
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_GET(self):
            f=files.get(urllib.parse.urlsplit(self.path).path.removeprefix('/'+key+'/'))
            if not f or not self.path.startswith('/'+key+'/'):return self.send_error(404)
            with f.open('rb') as src:
                n=f.stat().st_size
                m=re.fullmatch(r'bytes=(\d+)-(\d*)',self.headers.get('Range',''))
                start,end=(int(m[1]),min(n-1,int(m[2] or n-1))) if m else (0,n-1)
                if start>end:return self.send_error(416)
                self.send_response(206 if m else 200)
                if m:self.send_header('Content-Range',f'bytes {start}-{end}/{n}')
                self.send_header('Content-Type',mimetypes.guess_type(f.name)[0] or 'application/octet-stream')
                self.send_header('Cache-Control','no-store')
                self.send_header('Accept-Ranges','bytes')
                self.send_header('Content-Length',str(end-start+1))
                self.end_headers()
                src.seek(start)
                try:
                    while start<=end:
                        buf=src.read(min(262144,end-start+1))
                        if not buf:break
                        self.wfile.write(buf)
                        start+=len(buf)
                except ConnectionError:pass
        def do_POST(self):
            if not editable or self.path!='/'+key+'/save' or self.headers.get('Origin')!=origin:return self.send_error(403)
            size=int(self.headers.get('Content-Length',0))
            if not 0<size<10000000:return self.send_error(413)
            with lock:
                d=read(p/'project.json')
                data=json.loads(self.rfile.read(size))
                if d['revision']!=data['revision']:return self.send_error(409)
                try:
                    if len(data['cues'])!=len(d['cues']):raise ValueError()
                    for c,t in zip(d['cues'],data['cues']):
                        for k in c.keys()-{'id','raw','start','stop','end'}:c[k]=t[k]
                    validate(d)
                except Exception:return self.send_error(400)
                d['revision']+=1
                sheet(p,d)
                save(p/'project.json',d)
                self.send_response(204)
                self.end_headers()
    with http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
        origin='http://127.0.0.1:'+str(server.server_port)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:yield origin+'/'+key+'/'
        finally:server.shutdown()
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('action',choices=['auto','new','edit','render','test','doctor'])
    ap.add_argument('project',type=Path,nargs='?')
    for name in ['video','srt','config']:ap.add_argument('--'+name,type=Path)
    a=ap.parse_args()
    if a.action=='doctor':
        import importlib.util
        for k in ['ffmpeg','ffprobe']:print(k,shutil.which(k))
        for k in ['playwright','PIL','pyJianYingDraft','whisper']:print(k, bool(importlib.util.find_spec(k)))
        from export import browser_path
        print('Browser',browser_path() or 'Playwright Chromium')
        return
    if a.action in ('auto','new'):
        if not a.video:ap.error('需要 --video')
        if not a.srt:a.srt=a.video.with_suffix('.srt')
        if not a.project:a.project=a.video.parent/(a.video.stem+time.strftime('-clip-%Y%m%d-%H%M%S'))
    p=a.project.resolve()
    if a.action=='auto':build(p,a);a.action='render'
    if a.action=='new':return build(p,a)
    with serve(p,a.action!='render') as url:
        if a.action=='edit':
            print(url,flush=True)
            threading.Event().wait()
        else:
            from export import process
            process(p,url,a.action)
if __name__=='__main__':main()
