#!/usr/bin/env node
// Regression tests for the real spaced-repetition functions in app.js.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const src = fs.readFileSync('app.js', 'utf8');
const from = src.indexOf('const REVIEW_INTERVALS=');
const to = src.indexOf('function orderedGroups(', from);
assert(from >= 0 && to > from, 'Spaced-review functions missing from app.js');

const todayValue = '2026-11-18';
const records = {};
const addDays = (str, n) => {
  const date = new Date(str + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
};
const context = vm.createContext({
  today: () => todayValue,
  addDays,
  record: id => records[id] || {attempts:0,history:[]},
});
vm.runInContext(src.slice(from, to) +
  '\nthis.reviewFns = {isDue, nextReviewDate, reviewedToday, intervals:REVIEW_INTERVALS};', context);
const {isDue, nextReviewDate, reviewedToday, intervals} = context.reviewFns;
assert.deepEqual(Array.from(intervals), [3, 7, 14, 30, 60]);
const item = id => ({id,date:'2026-11-17'});
const asRecord = (id, lastDate, hints, correct, streak, dueDate = null) => {
  records[id] = {attempts:1, streak, lastReviewed:lastDate, nextDue:dueDate,
    history:[{date:lastDate,correct,hintCount:hints,answer:'tested'}]};
};

assert.equal(isDue(item('new')), true, 'Never attempted must be shown');
asRecord('correct-yesterday','2026-11-17',0,true,1,'2026-11-20');
assert.equal(isDue(item('correct-yesterday')),false,'Correct yesterday should not reappear today');
asRecord('correct-due','2026-11-15',0,true,1,'2026-11-18');
assert.equal(isDue(item('correct-due')),true,'First independently correct answer must return after 3 days');
asRecord('correct-not-yet','2026-11-16',0,true,1,'2026-11-19');
assert.equal(isDue(item('correct-not-yet')),false);
for(const [streak,days] of [[1,3],[2,7],[3,14],[4,30],[5,60],[6,60]]){
  const name = 'stage-'+streak;
  asRecord(name,addDays(todayValue,-days),0,true,streak);
  assert.equal(nextReviewDate(records[name]),todayValue,'Missing due date must recover stage '+streak);
  assert.equal(isDue(item(name)),true,'Stage '+streak+' must be due');
}
asRecord('wrong-yesterday','2026-11-17',0,false,0,'2026-11-18');
assert.equal(isDue(item('wrong-yesterday')),true,'Wrong answer returns next day');
asRecord('hinted-yesterday','2026-11-17',3,true,0,'2026-11-18');
assert.equal(isDue(item('hinted-yesterday')),true,'Three hints returns next day');
asRecord('already-checked-today',todayValue,0,true,1,todayValue);
assert.equal(reviewedToday('already-checked-today'),true);
assert.equal(isDue(item('already-checked-today')),false,'Never repeat a checked blank on the same day');
assert.equal(isDue({id:'new',date:todayValue}),false,'Do not show same-day issue');

assert(src.includes('nextDue:addDays(today(),days)'),'checkBlank must save scheduled nextDue');
assert(src.includes('||idsInPassage(p).some(reviewedToday)'),'Checked passages must remain visible on another device');
assert(src.includes('const reviewed=(record(targetId).history||[])'),
  'Recover same-day verdicts from durable review history');

const cloud=fs.readFileSync('cloud-sync.js','utf8');
assert(cloud.includes("const GUEST=new URLSearchParams(location.search).get('guest')==='1';"),
  'Ordinary site visits must save progress, guest=1 must be stateless');
assert(cloud.includes('orderVersion:preferred.orderVersion'),
  'Cloud merge must preserve session ordering metadata');
console.log('Spaced review regression OK: 3/7/14/30/60 days, next-day retry, same-day restore, cloud merge.');

// Today's Practice chooses exactly the newest complete issue through yesterday.
const queueStart=src.indexOf('function latestCompleteGroups(');
const queueEnd=src.indexOf('function labelDue(',queueStart);
assert(queueStart>=0&&queueEnd>queueStart);
const issue=(date,count=7)=>Array.from({length:count},(_,i)=>({id:date+'-'+i,date}));
const requested=issue('2026-12-20'),prior=issue('2026-12-19'),older=issue('2026-12-18'),future=issue('2026-12-21');
const oldId=older[0].id,key='2026-12-21|'+oldId;
const work={session:[oldId],idx:1,entries:{[key]:{feedback:{[oldId]:true}}}};
const queued=vm.createContext({
 today:()=> '2026-12-21',addDays,yesterdayOnly:()=>true,GUEST:false,
 edition:{date:'2026-12-20'}, passages:[...older,...future,...requested,...prior], work,
 explicitReview:false,mistakeRetry:null,session:[],idx:0,idsInPassage:p=>[p.id],reviewedToday:id=>id===oldId,
 passageById:id=>[...older,...future,...requested,...prior].find(p=>p.id===id)
});
vm.runInContext(src.slice(queueStart,queueEnd)+'\nthis.check={dueGroups,refreshPracticeQueue};',queued);
const ids=passages=>passages.map(p=>p.id);
queued.check.refreshPracticeQueue();
assert.equal(queued.idx,0,'A completed old session does not finish today’s edition');
assert.deepEqual(Array.from(queued.session),ids(requested));
assert(work.entries[key].feedback[oldId],'Historical feedback must survive');
queued.edition={date:'2026-12-19'};
queued.passages=[...older,...future,...prior];
queued.check.refreshPracticeQueue();
assert.deepEqual(Array.from(queued.session),ids(prior),'Missing yesterday falls back to the newest complete edition');
queued.passages=[...requested.slice(0,6),...older,...future,...prior];
assert.deepEqual(Array.from(queued.check.dueGroups()),ids(prior),'An incomplete edition never replaces a complete one');
queued.passages=[...future,...requested.slice(0,6),...prior.slice(0,3),...older];
assert.deepEqual(Array.from(queued.check.dueGroups()),ids(older),'Keep looking back through multiple incomplete dates');
console.log('Latest complete issue OK: yesterday first, fallback without mixing, history intact.');

const nodes = {};
const doc={getElementById:id=>nodes[id]??={textContent:'',innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null},querySelectorAll:()=>[]};
const view=vm.createContext({document:doc,window:{location:{search:''},addEventListener(){},scrollTo(){},matchMedia(){return {matches:false}}},URLSearchParams,assert,localStorage:{getItem(){return null},setItem(){throw Error('unexpected storage write during retry')}}});
const setup=src.slice(0,src.indexOf("$('today').textContent="));
vm.runInContext(setup+`
const d=addDays(today(),-1),old=addDays(today(),-3);
edition={date:d};items=['alpha','bravo','charlie'].map((answer,i)=>({id:'q'+i,answer,date:old}));
passages=[{id:'past',date:old,title:'Old report',body:'It was {{q0}}. She said {{q1}}. We saw {{q2}}.'},...Array.from({length:7},(_,i)=>({id:'new'+i,date:d,title:'New',body:'News.'}))];
progress.records={q0:{attempts:2,wrongCount:1,correct:1,nextDue:addDays(today(),5),history:[{date:today(),answer:'alpha',correct:true}]},q2:{attempts:1,wrongCount:1,correct:0,nextDue:today(),history:[]}};
refreshPracticeQueue();const before=JSON.stringify([work,progress]);nav('mistakes');
const view=$('quiz').innerHTML;
assert.equal($('quiz-heading').textContent,'错题复习');
assert(view.includes('It was')&&view.includes('bravo')&&!view.includes('alpha')&&!view.includes('charlie'),'wrong answers hidden in their original context');
assert.equal(view.split('class="single-word-slot"').length-1,2);
const input={value:'alpha'};$('quiz').querySelector=s=>s.includes('q0')?{querySelector:t=>t==='.single-word-slot'?input:{textContent:''}}:null;
assert(checkBlank('q0')&&feedback.q0.correct);
assert.equal(JSON.stringify([work,progress]),before);
activatePassage('past');assert(feedback.q0.correct&&!feedback.q2);
refreshPracticeQueue();nav('quiz');assert(session.length===7&&$('quiz-heading').textContent==='今日填空');
})();`,view);
console.log('Mistakes entry point: passage cloze, fresh grading, isolated history and daily queue.');

const sampleStart=src.indexOf('function sampleMistakeGroups(');
const sampleEnd=src.indexOf('function renderMistakes(',sampleStart);
assert(sampleStart>=0&&sampleEnd>sampleStart);
const sample=vm.runInNewContext(src.slice(sampleStart,sampleEnd)+';sampleMistakeGroups');
const pool=Array.from({length:12},(_,i)=>'story-'+i),saved=pool.slice();
const first=Array.from(sample(pool,()=>0));
const last=Array.from(sample(pool,()=>0.99999));
assert.equal(first.length,7);
assert.equal(new Set(last).size,7);
assert(last.includes('story-11'),'later passages can be selected');
assert.notDeepEqual(first,last);
assert.deepEqual(pool,saved,'cumulative candidates untouched');
assert.deepEqual(Array.from(sample(['a','b'],()=>0.9)).sort(),['a','b']);
assert.equal(sample([],()=>0).length,0);
assert(src.includes('sampleMistakeGroups(orderedGroups(targets))'),'actual mistake entry uses sampled groups');
console.log('Mistake sampling: seven unique original passages, entire pool eligible and retained.');
