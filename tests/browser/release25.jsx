/* oxlint-disable react/globals, react/only-export-components -- Browser fixture records observations for CDP. */
import React, {StrictMode, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BodyweightAnnouncement} from '../../src/components/DropSetsAnnouncement';
import {parseAppRoute} from '../../src/domain/routing';
import {StrengthFeature, WorkoutForm, SetText} from '../../src/features/strength/StrengthFeature';
import {saveWorkout} from '../../src/features/strength/repository';
import {workoutEditDraft} from '../../src/features/strength/exerciseChange';
import {WeightFeature} from '../../src/features/weight/WeightFeature';
import {AuthContext} from '../../src/lib/authContext';
import {bodyweightRelease} from '../../src/lib/bodyweightRelease';
import '../../src/index.css';

const root = createRoot(document.getElementById('root'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const failures = [];
const check = (value, description) => { if (!value) failures.push(description); };
const auth = {session:null, loading:false, signOut:async()=>{}};
const frame = (content, context=auth) => <StrictMode><AuthContext.Provider value={context}><div className="app-frame"><main className="content">{content}</main></div></AuthContext.Provider></StrictMode>;
const render = async element => { root.render(frame(element)); await wait(140); };
function button(text, scope = document) {
  return [...scope.querySelectorAll('button')].find(node => node.textContent.trim().replace(/^[\u29c9\u2212\u270e]\s*/, '') === text);
}
async function click(text, scope) {
  const node = button(text, scope);
  if (!node) throw Error('Missing button: '+text);
  node.click();
  await wait(90);
}
function input(node, value) {
  if (!node) throw Error('Missing input for '+value);
  const owner = node.ownerDocument.defaultView;
  Object.getOwnPropertyDescriptor(owner.HTMLInputElement.prototype,'value').set.call(node,value);
  node.dispatchEvent(new owner.Event('input',{bubbles:true}));
}
async function keyboard(node, key) {
  node.focus();
  window.__keyboardAction = key;
  for(let i=0;i<100&&window.__keyboardAction;i++) await wait(40);
  check(!window.__keyboardAction, 'browser keyboard '+key);
  await wait(70);
}
async function touch(node) {
  node.scrollIntoView({block:'center'});
  const rect = node.getBoundingClientRect();
  window.__touchAction = {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
  for(let i=0;i<100&&window.__touchAction;i++) await wait(40);
  check(!window.__touchAction, 'browser touch delivered');
  await wait(70);
}
function overflow(label) {
  check(document.documentElement.scrollWidth <= innerWidth, label+' does not overflow');
  for(const node of document.querySelectorAll('.set-controls button')){
    const rect=node.getBoundingClientRect();
    check(rect.left>=0&&rect.right<=innerWidth&&rect.height>=44,label+' action fits and has a 44px target');
  }
}
function query(result) {
  const filters = {};
  const q = {
    select:()=>q, order:()=>q, eq:(key,value)=>{filters[key]=value;return q;},
    gte:(key,value)=>{filters[key]=value;return q;}, lte:()=>q, lt:()=>q, in:()=>q,
    update:()=>q, insert:()=>q, single:()=>{filters.single=true;return q;},
    range:()=>q, then:(resolve,reject)=>Promise.resolve().then(()=>result(filters)).then(resolve,reject),
  };
  return q;
}
function localClock(hour, minute) {
  const NativeDate = window.Date;
  let now = new NativeDate(2026,11,3,hour,minute).valueOf();
  window.Date = class extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  return {set(hour,minute){now = new NativeDate(2026,11,3,hour,minute).valueOf();}, restore(){window.Date=NativeDate;}};
}
const periodButton = doc => [...doc.querySelectorAll('button[aria-labelledby]')].find(node =>
  doc.getElementById(node.getAttribute('aria-labelledby'))?.textContent === 'Morning or Evening');
const weightClient = {from:()=>query(filters=>({data:filters.single ? {id:'reading'} : [],error:null}))};
if (location.pathname === '/weight/new') {
  const clock = localClock(0,59);
  const route = parseAppRoute(location.pathname);
  window.release25AuthUpdate = () => root.render(frame(<WeightFeature client={weightClient} userId="owner" unit="lb" create={route.creating}/>,
    {...auth,session:{user:{id:'owner'}}}));
  window.release25AuthUpdate();
  window.release25Clock = clock;
} else {
  const exercise = {id:'pull',userId:'owner',name:'Pull Up',trackingType:'repetitions',loadMode:'weight_reps',usesBodyweight:true,
    majorMuscleGroups:['Back'],muscleTags:['Lats'],isCompound:true,archived:false,createdAt:'',updatedAt:'',usageCount:0,lastUsedAt:null};
  const exercises = [exercise,{...exercise,id:'weighted',name:'Weighted Chin Up'},
    {...exercise,id:'other',name:'Bench Press',usesBodyweight:false},
    {...exercise,id:'distance',name:'Farmer Carry',trackingType:'distance',usesBodyweight:false}];
  const main = {clientKey:'main',exerciseId:exercise.id,setOrder:1,trackingType:'repetitions',weight:45,reps:8};
  const initial = {date:'2026-12-03',locationId:null,notes:'',exercises:[{key:'block',exercise:null,sets:[]}]};
  let draft, saved, failedLookup=false;
  const strengthClient = {from(table){
    if (table !== 'weigh_ins') throw Error('Unexpected relation '+table);
    return query(filters=>{
      if (failedLookup) return {error:Error('lookup failed')};
      const day = new Date(filters.measured_at).getDate();
      const reading = (period,weight) => ({period,weight,weight_unit:'lb'});
      return {data:day===3?[reading('morning',190),reading('evening',191.25),reading('evening',188)]:
        day===4?[reading('morning',195.5)]:[]};
    });
  }};
  function Lift({restored=false, unit='lb'}){
    const [state,setState] = useState(()=>restored ? workoutEditDraft({
      id:'workout', performedAt:'2026-12-03T15:00:00Z', location:null, notes:null, durationSeconds:null,
      sets:[{...main,id:'stored',exercise,bodyweight:87.125,bodyweightUnit:'kg'}],
    }) : structuredClone(initial));
    const [errors,setErrors] = useState([]);
    draft = state;
    return <WorkoutForm draft={state} setDraft={setState} exercises={exercises} locations={[]} client={strengthClient}
      userId="owner" unit={unit} saving={false} errors={errors} onCancel={()=>{}} onCreateExercise={()=>{}}
      onSave={async()=>{
        try { await saveWorkout({rpc:async(_name,payload)=>{saved=payload;return {error:Error('fixture failure')};}},'owner',state); }
        catch { setErrors(['Fixture save failed']); }
      }}/>;
  }
  const sets = () => draft.exercises[0].sets;
  const bodyField = () => [...document.querySelectorAll('.set-card label')].find(label=>label.textContent.startsWith('Bodyweight ('))?.querySelector('input');
  async function pick(term) {
    input(document.querySelector('input[placeholder^="Search exercises"]'),term);
    await wait(80);
    const option = document.querySelector('[role=option]');
    if (!option) throw Error('No exercise match: '+term);
    option.click();
    await wait(100);
  }
  async function date(day) {
    input(document.querySelector('input[type=date]'),'2026-12-'+day);
    await wait(120);
  }
  async function strength() {
    await render(<Lift/>);
    await pick('Pull Up');
    check(sets()[0].bodyweight===191.25,'latest Evening autofills');
    await date('04');
    check(sets()[0].bodyweight===195.5,'date refreshes unchanged suggestion');
    await date('05');
    check(sets()[0].bodyweight===undefined,'empty day clears suggestion');
    failedLookup=true;
    await date('03');
    check(!!button('retry lookup')&&!!button('Save workout'),'lookup failure is recoverable and non-blocking');
    failedLookup=false;
    await click('retry lookup');
    check(sets()[0].bodyweight===191.25,'lookup retry fills suggestion');
    await keyboard(button('Edit Bodyweight'),'Enter');
    check(document.activeElement===bodyField(),'expansion focuses accessible Bodyweight field');
    input(bodyField(), '192.75');
    await date('04');
    check(sets()[0].bodyweight===192.75,'manual value survives date change');
    await click('Add Drop Set');
    check(!document.querySelector('.drop-set-row label')?.textContent.includes('Bodyweight') &&
      !button('Edit Bodyweight',document.querySelector('.drop-set-row')),'nested sets have one shared main control');
    await click('Duplicate',document.querySelector('.set-card'));
    check(sets().length===2&&sets()[1].bodyweight===192.75,'duplicate carries context');
    await click('Remove',document.querySelectorAll('.set-card')[1]);
    await click('Remove',document.querySelector('.drop-set-row'));
    check(sets()[0].bodyweight===192.75,'removing the last drop keeps context');
    await click('Save workout');
    check(saved.p_sets[0].bodyweight===192.75&&sets()[0].bodyweight===192.75&&!!document.querySelector('[role=alert]'),'save failure preserves context');
    overflow('bodyweight controls');
    await pick('Weighted Chin Up');
    check(sets()[0].bodyweight===192.75,'compatible exercise preserves the value');
    await pick('Bench Press');
    check(document.querySelector('[role=alertdialog]')?.textContent.includes('Bodyweight context will be cleared'),'incompatible change explains what will be cleared');
    await click('Cancel',document.querySelector('[role=alertdialog]'));
    check(sets()[0].bodyweight===192.75,'cancelling preserves context');
    await pick('Farmer Carry');
    await click('Change Exercise',document.querySelector('[role=alertdialog]'));
    check(sets()[0].bodyweight===undefined&&!button('Add Bodyweight'),'distance clears context and hides control');
    await render(<Lift key="restored" restored unit="kg"/>);
    check(sets()[0].bodyweight===87.125&&sets()[0].bodyweightUnit==='kg','persisted decimals and original unit survive lookup');
    await touch(button('Edit Bodyweight'));
    check(bodyField()?.value==='87.125'&&document.activeElement===bodyField(),'touch expands and focuses exact saved kg value');
    await click('Clear Bodyweight');
    check(sets()[0].bodyweight===undefined&&document.activeElement===button('Add Bodyweight'),'clear returns focus to the control');
    await date('04');
    check(sets()[0].bodyweight===undefined,'clear survives another date lookup');
    await render(<SetText set={{...main,bodyweight:87.125,bodyweightUnit:'kg'}} unit="lb"/>);
    check(document.body.textContent.includes('Bodyweight: 87.125 kg'),'history renders saved context in its stored unit');
  }
  async function productionStrength() {
    const owned = [];
    let workout;
    const client = {
      from:table=>query(filters=>{
        const data = table==='exercises' ? owned
          : table==='exercise_muscle_assignments' ? owned.map(row=>({exercise_id:row.id,muscle_tag:'Lats'}))
          : table==='strength_workouts' ? (workout?[workout]:[])
          : table==='strength_sets' && workout ? workout.sets.map(set=>({...set,workout:{
            id:workout.id, performed_at:workout.performed_at, created_at:workout.created_at, location:null,
          }})) : [];
        return {data:filters.single ? data[0] : data, count:data.length};
      }),
      rpc:async(name,payload)=>{
        if(name==='save_strength_exercise'){
          const row = payload.p_exercise;
          if(!row.id) owned.push({...row,id:'custom',archived:false});
          else Object.assign(owned.find(item=>item.id===row.id),row);
          return {data:'custom'};
        }
        if(name==='save_strength_workout'){
          workout={...payload.p_workout,id:'saved-lift',created_at:payload.p_workout.performed_at,location:null,
            sets:payload.p_sets.map(set=>({...set,id:'saved-main',exercise:owned[0],
              drop_sets:(set.drop_sets??[]).map(drop=>({...drop,id:'saved-drop'}))}))};
          return {data:workout.id};
        }
        throw Error('Unexpected RPC: '+name);
      },
    };
    const checkbox = text => [...document.querySelectorAll('[role=dialog] label')].find(label=>label.textContent.trim()===text)?.querySelector('input');
    async function openLibrary() {
      [...document.querySelectorAll('button')].find(node=>node.querySelector('strong')?.textContent==='Exercise Library').click();
      await wait(100);
    }
    await render(<StrengthFeature client={client} userId="owner" weightUnit="kg"/>);
    await openLibrary();
    await click('+ New');
    check(checkbox('Bodyweight-based exercise')?.checked===false,'custom exercise toggle defaults off');
    input(document.querySelector('[role=dialog] input.field-input'),'Fixture Custom Lift');
    await wait(50);
    checkbox('Lats').click();
    await wait(50);
    checkbox('Bodyweight-based exercise').click();
    await click('Save exercise');
    check(owned[0]?.uses_bodyweight===true,'custom exercise creates with metadata enabled');
    await render(<StrengthFeature key="log" client={client} userId="owner" weightUnit="kg" create/>);
    await pick('Fixture Custom');
    input(document.querySelector('.set-card input[inputmode=numeric]'),'8');
    await click('Add Bodyweight');
    input(bodyField(),'84.25');
    await click('Add Drop Set');
    const drop = document.querySelector('.drop-set-row');
    input(drop.querySelector('input[inputmode=decimal]'),'12.5');
    input(drop.querySelector('input[inputmode=numeric]'),'9');
    await click('Save workout');
    check(workout?.sets[0].bodyweight===84.25&&workout.sets[0].bodyweight_unit==='kg','production workout RPC persists context');
    check(document.body.textContent.includes('Bodyweight: 84.25 kg')&&document.body.textContent.includes('Drop Set 1'),'success displays context and saved drops');
    await click('Edit Entry');
    await click('Edit Bodyweight');
    check(bodyField()?.value==='84.25'&&document.querySelector('.drop-set-row input[inputmode=numeric]')?.value==='9',
      'success Edit Entry restores context and drop values');
    const savedWorkout = JSON.stringify(workout);
    await render(<StrengthFeature key="settings" client={client} userId="owner" weightUnit="kg"/>);
    await openLibrary();
    document.querySelector('[aria-label="Edit Fixture Custom Lift"]').click();
    await wait(100);
    check(checkbox('Bodyweight-based exercise')?.checked===true,'editing restores metadata');
    checkbox('Bodyweight-based exercise').click();
    await click('Save exercise');
    check(owned[0].uses_bodyweight===false&&JSON.stringify(workout.sets[0].drop_sets)===JSON.stringify(JSON.parse(savedWorkout).sets[0].drop_sets)
      &&workout.sets[0].bodyweight===84.25,'toggle leaves workout performance and context intact');
  }
  async function weight() {
    const iframe=document.createElement('iframe');
    root.render(null);
    iframe.style.cssText='width:100%;height:570px;border:0';
    iframe.src='/weight/new';
    document.body.append(iframe);
    const ready = async () => {
      for(let i=0;i<100;i++){
        const doc=iframe.contentDocument;
        if(doc&&periodButton(doc)) return doc;
        await wait(50);
      }
      throw Error('Weight route did not initialize');
    };
    let doc=await ready();
    check(periodButton(doc).textContent.includes('Evening'),'direct /weight/new uses the local 12:59 AM default');
    periodButton(doc).click();
    await wait(90);
    const morning = [...doc.querySelectorAll('[role=option]')].find(option=>option.textContent.includes('Morning'));
    if (!morning) throw Error('Missing Morning option');
    morning.click();
    await wait(90);
    iframe.contentWindow.release25Clock.set(13,0);
    iframe.contentWindow.release25AuthUpdate();
    input(doc.querySelector('input[type=time]'),'13:00');
    await wait(80);
    check(periodButton(doc).textContent.includes('Morning'),'manual choice survives form rerenders across a time boundary');
    input(doc.querySelector('input[type=number]'),'190.25');
    await click('Save Bodyweight Entry',doc);
    await click('Edit Entry',doc);
    check(periodButton(doc).textContent.includes('Morning'),'edit restores the saved period');
    await click('Save Bodyweight Entry',doc);
    await click('Log Another',doc);
    check(periodButton(doc).textContent.includes('Evening'),'Log Another evaluates the current local time');
    const loaded = new Promise(resolve=>iframe.addEventListener('load',resolve,{once:true}));
    iframe.contentWindow.location.reload();
    await loaded;
    doc=await ready();
    check(periodButton(doc).textContent.includes('Evening'),'refresh of /weight/new initializes the local default');
    iframe.remove();
  }
  async function announcement() {
    const prefix='fixture-'+new URLSearchParams(location.search).get('width')+'-';
    let account=prefix+'A', fail=true, reads=0;
    const saved=new Set();
    const client={
      auth:{getSession:async()=>({data:{session:{user:{id:account},access_token:account}}})},
      rpc(name,{p_release_id:id}){
        let owner;
        const request=Promise.resolve().then(()=>{
          if(name==='get_release_acknowledgement'){reads++;return {data:saved.has(owner+id)};}
          if(fail)return {error:{code:'42501'}};
          saved.add(owner+id);return {data:null};
        });
        return Object.assign(request,{setHeader(_key,value){owner=value.slice(7);return request;}});
      },
    };
    const show = async (ready=true,key=account) => render(<BodyweightAnnouncement key={key} client={client} userId={account} ready={ready}/>);
    const modal = () => document.querySelector('[role=alertdialog]');
    const first = account;
    for(const id of [prefix+'A',prefix+'B']) localStorage.removeItem(bodyweightRelease.key(id));
    const oldKey='progressive-overload-2.4-drop-sets:'+account;
    localStorage.setItem(oldKey,'synced');
    await show(false);
    check(!modal()&&reads===0,'announcement waits for readiness');
    await show();
    check(reads===1&&document.querySelectorAll('[role=alertdialog]').length===1,'Strict Mode reads once and presents one dialog');
    check(modal().textContent.includes('Progressive Overload 2.5')&&modal().textContent.includes('Smarter Bodyweight Tracking'),'correct release title');
    check(!localStorage.getItem(bodyweightRelease.key(account)),'render does not acknowledge');
    const primary=modal().querySelector('.primary-button');
    const rect=primary.getBoundingClientRect();
    check(rect.top>=0&&rect.bottom<=innerHeight,'announcement action is visible without scrolling');
    check(document.activeElement===primary,'announcement focuses primary action');
    await keyboard(primary,'Tab');
    check(document.activeElement===primary,'announcement traps tab focus');
    primary.click();
    check(localStorage.getItem(bodyweightRelease.key(account))==='pending','dismissal writes locally immediately');
    await show(true,'remount');
    check(!modal(),'failed server sync stays dismissed after remount');
    fail=false;
    window.dispatchEvent(new Event('online'));
    await wait(230);
    check(!modal()&&localStorage.getItem(bodyweightRelease.key(account))==='synced','background retry syncs without reopening');
    account=prefix+'B';
    await show();
    check(!!modal(),'another account sees its own announcement');
    await keyboard(modal().querySelector('.primary-button'),'Escape');
    check(!modal()&&!!localStorage.getItem(bodyweightRelease.key(account)),'Escape follows dismissal policy');
    account=first;
    await show();
    check(!modal()&&localStorage.getItem(oldKey)==='synced','prior release key stays untouched after reauthentication');
    overflow('announcement');
  }
  try {
    await strength();
    await productionStrength();
    await weight();
    await announcement();
    check(!document.querySelector('select'),'no native select');
    document.getElementById('result').textContent=JSON.stringify({failures,checks:'Strength context, Bodyweight route and defaults, account release, focus and viewport'});
  } catch(error) {
    document.getElementById('result').textContent=JSON.stringify({failures,error:String(error),stack:error.stack});
  }
}
