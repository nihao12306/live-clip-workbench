const {test}=require('node:test'),assert=require('node:assert/strict');
const {tokenize,validate,resolveSelection,annotate,selectedText}=require('./text-selection.cjs');
const u=tokenize([{id:'S1',text:'家长朋友们，银行可能适合，对吧？',startMs:0,endMs:1000},{id:'S2',text:'需要比较。',startMs:1000,endMs:2000}]);
test('分词可无损还原原文含标点',()=>{for(const x of u)assert.equal(x.tokens.map(t=>t.text).join(''),x.text)});
test('拒绝越界和逆序范围',()=>{const m=new Map(u.map(x=>[x.id,x]));assert.throws(()=>resolveSelection({id:'S1',ranges:[[0,999]]},m));assert.throws(()=>resolveSelection({id:'S1',ranges:[[2,3],[1,2]]},m));assert.throws(()=>resolveSelection({id:'bad',ranges:[[0,0]]},m))});
test('无高亮口癖仍留在原文',()=>{const a=u[0],i=a.tokens.findIndex(t=>t.text==='银行');assert(i>=0);const html=annotate(a,[{selection:{id:a.id,ranges:[[i,i]]},className:'purple'}]);assert.equal(html.replace(/<[^>]*>/g,''),a.text);assert(html.endsWith('，对吧？'));assert.equal(selectedText({id:a.id,ranges:[[i,i]]},u),'银行')});
test('禁止不保留原位的开头与正文重叠',()=>{const p={titles:[{text:'标题'}],hooks:[{id:'S1',ranges:[[0,1]],repeatInBody:false}],selectedHook:0,body:[{id:'S1',ranges:[[0,2]]}]};assert(validate(p,u).some(x=>x.includes('重复')));p.hooks[0].repeatInBody=true;assert.deepEqual(validate(p,u),[])});
