import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { t, setLocale } from '../examples/web/i18n.js';
import { compactionRows, summarizeSession, describeContextBudget } from '../examples/web/session-overview.js';
test('populated session overview translates headings, thresholds and hints', () => {
 const source=readFileSync(new URL('../examples/web/app.js',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('function renderSessionOverview('),source.indexOf('\nasync function ',source.indexOf('function renderSessionOverview(')));
 const strings:string[]=[];
 const element=()=>({dataset:{},textContent:'',disabled:false,hidden:false,title:'',setAttribute(_k:string,v:string){strings.push(v);},replaceChildren(){},append(...nodes:any[]){for(const n of nodes) strings.push(n.textContent);}});
 const data={session:{id:'id',model:'model'},workspace:{path:'test'},messages:[{role:'user',content:'你好'}],runs:[],compactionStats:{recent:[{reason:'threshold',tokensBefore:100,tokensAfter:20}]},contextBudget:{estimatedInputTokens:8000,contextWindow:131072,contextWindowSource:'default'}};
 try {setLocale('en');runInNewContext(`${block};renderSessionOverview(data)`,{data,dom:{contextBudget:element(),sessionOverview:element()},document:{createElement:element},state:{},t,getLocale:()=> 'en',compactionRows,summarizeSession,describeContextBudget});assert.ok(strings.includes('Current context'));assert.ok(strings.includes('Recent compactions'));assert.ok(strings.includes('Threshold'));assert.ok(strings.includes('Below warning threshold'));assert.ok(!strings.some(s=>/\p{Script=Han}/u.test(s)));}finally{setLocale('zh-CN');}
});
