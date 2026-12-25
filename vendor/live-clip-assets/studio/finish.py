"""Apply generated display fields to a new project. Never modify the source."""
import argparse,json,shutil,re
from pathlib import Path
from studio import ROOT,read,save,validate,sheet
ALLOWED={'caption','highlight','upper','style','motion','delay','second','ux','uy','us','x','y','size','zoom'}
def finish(p,updates):
    data=read(p/'project.json')
    if data['revision']!=0 or (p/'initial.json').exists():raise ValueError('请只处理新建且未经编辑的初稿')
    draft=read(p/'project.json')
    lookup={str(c['id']):c for c in draft['cues']}
    if len(lookup)!=len(draft['cues']):raise ValueError('SRT 序号重复')
    badges={f.stem:f for f in (ROOT/'crests').glob('*.png')}
    missing=[]
    for no,fields in updates.items():
        if no not in lookup or set(fields)-ALLOWED:raise ValueError(no)
        c=lookup[no]
        if 'upper' in fields:
            for k in ('second',):c.pop(k,None)
            c.update(style='plain',motion='still',delay=0,us=76,uy=1230,caption=c['raw'],highlight='')
        c.update(fields)
        if not c['upper'] and not c['caption']:raise ValueError(f'空屏 {no}')
        if c['style'] not in ('cream','white','yellow','major','plain','group','school','compare','schoolgrid','pair'):raise ValueError(no)
        if c['motion'] not in ('still','pop','rise','fade'):raise ValueError(no)
        if c['highlight'] and c['highlight'] not in c['caption']:raise ValueError('重点词不在下层 '+no)
        if not c['caption'] and c['delay']:raise ValueError('空白起点 '+no)
        n=len(c['upper'].split('|'))
        if (c['style'] in ('compare','pair') and n!=2) or n>4:raise ValueError('列数 '+no)
        if c['style'] in ('school','compare','schoolgrid'):
            for cell in c['upper'].split('|'):
                name=cell.split('^')[0]
                if name not in draft['logos']:
                    if name not in badges:missing.append(name);continue
                    local='logo%d.png'%len(draft['logos'])
                    shutil.copyfile(badges[name],p/local)
                    draft['logos'][name]=local
    validate(draft)
    draft['revision']=1
    save(p/'initial.json',data)
    save(p/'project.json',draft)
    sheet(p,draft)
    print('更新条数',len(updates),'缺图按文字显示',sorted(set(missing)))
if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('project',type=Path)
    ap.add_argument('plan',type=Path)
    a=ap.parse_args()
    finish(a.project,read(a.plan))
