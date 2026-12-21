import test from 'node:test';
import assert from 'node:assert/strict';
import {project, merge, sortGarments, archivedGarments, wardrobeActivity} from '../web/model.js';
const garment={id:'g',type:'garment',name:'Blue',group:'Merino'};
const wear=(id,q=1)=>({id,type:'wear',garmentId:'g',quantity:q,wornOn:null});
test('a wash clears only observed wears; delayed offline wear survives',()=>{const records=[garment,wear('a',2),{id:'wash',type:'wash',wearIds:['a']},wear('b')];assert.equal(project(records)[0].count,1);assert.equal(project([records[0],records[3],records[2],records[1]])[0].count,1);});
test('undo wash restores wears and undo wear removes it',()=>{const records=[garment,wear('a',3),{id:'w',type:'wash',wearIds:['a']},{id:'u',type:'undo',eventIds:['w']}];assert.equal(project(records)[0].count,3);records.push({id:'v',type:'undo',eventIds:['a']});assert.equal(project(records)[0].count,0);});
test('retry merge is idempotent and keeps local pending actions',()=>{const a=wear('a'),b=wear('b');const records=merge([garment,a],[a,b]);assert.equal(records.length,3);assert.equal(project(records)[0].count,2);});

test('garment sorting uses dates, current wear counts, and named garments first', () => {
 const garments = [
  {id:'a', name:'Wool 10', count:3, recordedAt:'2026-11-18T10:00:00+02:00'},
  {id:'b', name:'', count:0, recordedAt:'2026-11-18T08:30:00Z'},
  {id:'c', name:'wool 2', count:3, recordedAt:'2026-11-18T09:00:00Z'}
 ];
 const ids = order => sortGarments(garments, order).map(garment => garment.id);
 assert.deepEqual(ids('oldest'), ['a', 'b', 'c']);
 assert.deepEqual(ids('newest'), ['c', 'b', 'a']);
 assert.deepEqual(ids('least'), ['b', 'a', 'c']);
 assert.deepEqual(ids('most'), ['a', 'c', 'b']);
 assert.deepEqual(ids('name'), ['c', 'a', 'b']);
 assert.deepEqual(garments.map(garment => garment.id), ['a', 'b', 'c']);
});

import {validateRecord} from '../web/schema.js';
test('a zero-wear wash clears observed care, retains garment notes and supports undo',()=>{
 const base={garmentId:'g',recordedAt:'2026-11-18T01:00:00Z'};
 const care=validateRecord({...base,id:'c',type:'care',ready:true,stained:true,stainNote:'Oil'});
 const note=validateRecord({...base,id:'n',type:'note',text:'Small hole'});
 const wash={id:'wash',type:'wash',wearIds:['c']};
 const records=[garment,care,note,wash];
 const [clean]=project(records);
 assert.equal(clean.ready,false);
 assert.equal(clean.stainNote,'');
 assert.equal(clean.note,'Small hole');
 const [restored]=project([...records,{type:'undo',eventIds:['wash']}].reverse());
 assert.equal(restored.stainNote,'Oil');
 assert.equal(restored.ready,true);
 assert.equal(restored.count,0);
 assert.throws(()=>validateRecord({...care,stained:false}));
 assert.throws(()=>validateRecord({...note,text:'x'.repeat(501)}));
});
test('light wears stay separate and count half only for sorting',()=>{
 const light=validateRecord({...wear('l',3),light:true,recordedAt:'2026-11-18T00:00:00Z',wornOn:'2026-11-16'});
 const [g]=project([garment,light,wear('a'),{...wear('b'),wornOn:'2026-11-13'}]);
 assert.equal(g.count,2);
 assert.equal(g.light,3);
 assert.equal(g.last,'2026-11-16');
 const other={...g,id:'other',count:3,light:0};
 assert.deepEqual(sortGarments([g,other],'least'),[other,g]);
 assert.equal(project([garment,light,{type:'wash',wearIds:['l']}])[0].light,0);
});

test('undo deletion restores the garment and note undo reveals the previous note',()=>{
 const before={type:'note',garmentId:'g',text:'Hem',id:'before',recordedAt:'2026-01-01T00:00:00Z'};
 const records=[garment,wear('a'),before,{...before,text:'Cuff',id:'after',recordedAt:'2026-01-02T00:00:00Z'},{id:'d',type:'delete',garmentId:'g'}];
 assert.equal(project(records).length,0);
 const [restored]=project([...records,{type:'undo',eventIds:['d','after']}]);
 assert.equal(restored.note,'Hem');
 assert.equal(restored.count,1);
});

test('unknown totals preserve individual wears and a wash resets date and uncertainty',()=>{
 const mark=validateRecord({type:'unknown',garmentId:'g',id:'trip',recordedAt:'2026-12-21T13:00:00Z'});
 const known={...wear('known'),wornOn:'2026-12-18'};
 const trip=[garment,known,mark];
 const [before]=project(trip);
 assert.equal(before.count,1);
 assert.equal(before.unknown,true);
 assert.equal(project([garment,mark])[0].count,0);
 const wash={type:'wash',id:'wash',wearIds:before.current.map(r=>r.id)};
 const [fresh]=project([...trip,wash]);
 assert.equal(fresh.unknown,false);
 assert.equal(fresh.last,undefined);
 assert.equal(fresh.count,0);
 const [undo]=project([...trip,wash,{type:'undo',eventIds:['wash']}]);
 assert.equal(undo.unknown,true);
 assert.equal(undo.last,known.wornOn);
 assert.equal(project([...trip,{type:'undo',eventIds:['trip']}])[0].unknown,false);
 assert.throws(()=>validateRecord({...mark,garmentId:null}));
});

test('edits merge by field and undo independently across archive and restore',()=>{
 const base={type:'edit',id:'rename',garmentId:'g',recordedAt:'2026-11-18T12:00:00Z'};
 for(const patch of [{},{group:' '},{name:1},{photoHash:'invalid'}])assert.throws(()=>validateRecord({...base,...patch}));
 const records=[validateRecord({...base,name:'Slate'}),garment,wear('w'),
  validateRecord({...base,id:'group',group:'Wool'}),
  validateRecord({...base,id:'hide',type:'archive'})];
 assert.equal(project(records).length,0);
 assert.equal(archivedGarments(records)[0].name,'Slate');
 records.push({type:'undo',id:'restore',eventIds:['hide','rename']});
 const [item]=project(records);
 assert.deepEqual([item.name,item.group,item.count],['Blue','Wool',1]);
 assert.deepEqual(archivedGarments(records),[]);
});

test('activity presents a shared wash once with each affected garment',()=>{
 const records=[garment,{...garment,id:'other',group:'Cotton'},wear('a'),wear('b'),
  {...wear('c'),garmentId:'other'},{type:'wash',id:'wash',wearIds:['a','b','c']}];
 const washes=()=>wardrobeActivity(records).filter(row=>row.event.type==='wash');
 assert.deepEqual(washes().map(row=>row.items.map(g=>g.id)),[['g','other']]);
 records.push({type:'undo',id:'undo',eventIds:['wash']});
 assert.deepEqual(washes(),[]);
 assert.deepEqual(project(records).map(g=>g.count),[2,1]);
});
