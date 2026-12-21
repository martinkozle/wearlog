import qrcode from './qrcode.js?v=build-59e068c74b33';
import {createUpdater} from './updates.js?v=build-59e068c74b33';
import {project, sortGarments, activeRecords, deletedGarments, archivedGarments, wardrobeActivity} from './model.js?v=build-59e068c74b33';
import {validateRecord, photoHash, normalizeInviteCode} from './schema.js?v=build-59e068c74b33';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dateLabel = s => new Date(s).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const blankState = () => ({records: [], outbox: [], cursor: 0});
let db, state = blankState(), profile, activeId, scope, switching = false, inviteInProgress = false;
let syncTask, pendingSaves = 0, busy=false, queue=Promise.resolve(), syncError='', authRequired=false, toastTimer, syncTimer, retryDelay=2000, gridKey='', groupsKey='';
const updater=createUpdater({version:document.querySelector('meta[name="app-version"]').content,beforeReload:()=>queue,onAvailable:()=>{$('app-update').hidden=false;}});
async function updateApp(button,message){
 button.disabled=true;message.textContent='Downloading app update…';
 try{await updater.apply();}catch(error){message.textContent=error.message;button.disabled=false;}
}
$('install-update').onclick=()=>void updateApp($('install-update'),$('app-update').querySelector('span'));
function load(key) {
 return new Promise((resolve, reject) => {
  const request = db.transaction('state').objectStore('state').get(key);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
 });
}
function writeState(update) {
 return new Promise((resolve, reject) => {
  const tx = db.transaction('state', 'readwrite');
  const store = tx.objectStore('state');
  tx.oncomplete = resolve;
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Could not save locally'));
  update(store);
 });
}
function wardrobeScope(account, id) {
 return `wardrobe:${account}:${id}`;
}
function mutate(fn, key = scope) {
 if (!key) return Promise.reject(new Error('Choose a wardrobe first.'));
 const task = queue.then(async () => {
  let next;
  await writeState(store => {
   const request = store.get(key);
   request.onsuccess = () => {
    next = request.result || blankState();
    fn(next);
    store.put(next, key);
   };
  });
  if (key === scope) {
   state = next;
   render();
  }
 });
 queue = task.catch(() => {});
 return task;
}
async function adoptLegacy(account) {
 const key = wardrobeScope(account, 'legacy');
 await writeState(store => {
  const old = store.get('main');
  old.onsuccess = () => {
   if (!old.result) return;
   const current = store.get(key);
   current.onsuccess = () => {
    const previous = old.result;
    const saved = current.result || blankState();
    const all = new Map((current.result ? previous.outbox : previous.records).map(record => [record.id, record]));
    for (const record of saved.records) all.set(record.id, record);
    const pending = new Map(previous.outbox.map(record => [record.id, all.get(record.id) || record]));
    for (const record of saved.outbox) pending.set(record.id, record);
    store.put({...saved, records: [...all.values()], outbox: [...pending.values()], lastGroup: saved.lastGroup ?? previous.lastGroup}, key);
    store.delete('main');
   };
  };
 });
}
function record(type, fields) {
 return {
  id: crypto.randomUUID(), type, recordedAt: new Date().toISOString(), ...fields,
  actor: {id: profile.account, name: profile.name}
 };
}
async function add(records, key = scope) {
 pendingSaves++;
 renderStatus();
 try {
  await mutate(saved => {
   saved.records.push(...records);
   saved.outbox.push(...records);
   const garment = records.find(record => record.type === 'garment');
   if (garment) saved.lastGroup = garment.group;
  }, key);
  void sync();
 } finally {
  pendingSaves--;
  renderStatus();
 }
}
function notify(message, undoIds=[]) {clearTimeout(toastTimer);$('toast').hidden=false;$('toast').replaceChildren(document.createTextNode(message));if(undoIds.length){const key=scope;const b=document.createElement('button');b.textContent='Undo';b.onclick=async()=>{try{if(key!==scope)return;await add([record('undo',{eventIds:undoIds})]);notify('Undone');}catch(e){notify(e.message);}};$('toast').append(b);}toastTimer=setTimeout(()=>$('toast').hidden=true,7000);}
const shirtIcon='<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m16 9-5 3-7 9 8 6 4-5v18h16V22l4 5 8-6-7-9-5-3c0 8-16 8-16 0Z" stroke-linejoin="round"/></svg>';
function renderStatus() {
 $('signin').hidden=!authRequired;
 const pending=state.outbox.length;
 const offline=navigator.onLine===false;
 $('status').dataset.state=authRequired?'auth':(busy||pendingSaves)?'syncing':syncError?(offline||syncError.startsWith('Connection')?'offline':'error'):pending?'pending':'saved';
 $('status').textContent=authRequired?(pending?`${pending} pending`:'Sign-in needed'):pendingSaves?'Saving…':busy?'Syncing…':syncError?(pending?`${pending} pending · saved locally`:'Offline'):pending?`${pending} pending`:'Saved';
 $('status').title=syncError||'Changes sync automatically';
}
function cardPositions(){
 const positions=new Map();
 if(!gridKey || !allowMotion() || !Element.prototype.animate)return positions;
 for(const button of $('grid').querySelectorAll('[data-detail]')){
  const card=button.closest('.card');
  positions.set(button.dataset.detail,{rect:card.getBoundingClientRect(),ready:!!card.querySelector('.badge')});
 }
 return positions;
}
function moveCards(previous){
 if(!previous.size)return;
 const curve='cubic-bezier(.2,.78,.22,1)';
 let changed=false;
 const cards=[...$('grid').querySelectorAll('[data-detail]')].map(button=>{
  const card=button.closest('.card');
  return {card,rect:card.getBoundingClientRect(),old:previous.get(button.dataset.detail)};
 });
 for(const {card,rect,old} of cards){
  const crossing=old && old.ready!==!!card.querySelector('.badge');
  if(crossing)changed=true;
  if(rect.bottom<0 || rect.top>innerHeight)continue;
  const dx=old?old.rect.left-rect.left:0;
  const dy=old?old.rect.top-rect.top:0;
  if(!old || Math.abs(dy)>innerHeight){
   card.animate([{opacity:0,transform:'translateY(12px) scale(.96)'},{opacity:1,transform:'none'}],{duration:240,easing:curve});
  }else if(dx || dy || crossing){
   const frames=[{transform:`translate(${dx}px,${dy}px)`,opacity:1}];
   if(crossing)frames.push({transform:`translate(${dx*.55}px,${dy*.55}px) scale(.9)`,opacity:.65,offset:.45});
   frames.push({transform:'none',opacity:1});
   card.animate(frames,{duration:crossing?440:330,easing:curve});
  }
 }
 if(changed)for(const count of $('grid').querySelectorAll('.rack span')){
  count.animate([{transform:'scale(1)'},{transform:'scale(1.4)',offset:.45},{transform:'scale(1)'}],{duration:420});
 }
}

// A temporary, non-interactive top-layer image can cross the dialog's clipping edge.
let flight;
function movePhoto(opening,duration=310){
 flight?.();
 if(!allowMotion() || !HTMLElement.prototype.showPopover || !Element.prototype.animate)return;
 const detail=sheet.querySelector('.detail-photo');
 if(!detail)return;
 const id=detail.closest('[data-garment]').dataset.garment;
 const thumb=$('grid').querySelector('[data-detail="'+id+'"] img');
 if(!thumb || thumb.src!==detail.src)return;
 const gridRect=thumb.getBoundingClientRect();
 if(gridRect.top<0 || gridRect.bottom>innerHeight)return;
 const photo=detail.getBoundingClientRect();
 if(opening){
  const transform=getComputedStyle(sheet).transform;
  if(transform!=='none')photo.y-=new DOMMatrixReadOnly(transform).m42;
 }
 const from=opening?gridRect:photo, to=opening?photo:gridRect;
 if(!from.width || !to.width)return;
 const copy=thumb.cloneNode();
 copy.popover='manual';
 copy.className='flying-photo';
 copy.alt='';
 copy.setAttribute('aria-hidden','true');
 Object.assign(copy.style,{left:from.x+'px',top:from.y+'px',width:from.width+'px',height:from.height+'px'});
 document.body.append(copy);
 try{copy.showPopover();}catch{copy.remove();return;}
 detail.style.visibility='hidden';
 const finish=()=>{
  detail.style.visibility='';
  copy.remove();
  if(flight===finish)flight=null;
 };
 flight=finish;
 const animation=copy.animate([{transform:'none'},{
  transform:`translate(${to.x-from.x}px,${to.y-from.y}px) scale(${to.width/from.width})`
 }],{duration,easing:'cubic-bezier(.22,.76,.21,1)',fill:'forwards'});
 animation.onfinish=animation.oncancel=finish;
}
function render() {
 renderStatus();
 const active = profile?.wardrobes.find(wardrobe => wardrobe.id === activeId);
 $('wardrobe-content').hidden = !active;
 $('onboarding').hidden = !profile || Boolean(active);
 $('open-wardrobes').disabled = !profile || switching;
 $('first-wardrobe').disabled = switching;
 $('activity').hidden=$('archived').hidden=!active;
 const list = $('wardrobe-list');
 const menuKey = JSON.stringify([profile?.wardrobes, activeId]);
 if (list.dataset.key !== menuKey) {
  list.replaceChildren(...(profile?.wardrobes || []).map(({id, name}) => {
   const button = document.createElement('button');
   button.type = 'button';
   button.className = 'wardrobe-option';
   button.textContent = name;
   button.dataset.wardrobe = id;
   if (id === activeId) button.setAttribute('aria-current', 'true');
   button.onclick = () => closeDrawer(()=>selectWardrobe(id));
   const manage = document.createElement('button');
   manage.type = 'button';
   manage.className = 'quiet wardrobe-manage';
   manage.dataset.manageWardrobe = id;
   manage.setAttribute('aria-label', 'Manage ' + name);
   manage.textContent = 'Manage';
   manage.onclick = () => closeDrawer(()=>manageWardrobe(id));
   const row = document.createElement('div');
   row.className = 'wardrobe-menu-row';
   row.append(button, manage);
   return row;
  }));
  list.dataset.key = menuKey;
 }
 if (!active) return;
 $('wardrobe-title').textContent = active.name;
 const garments=project(state.records);
 let filter=$('filter').value;
 const groups=[...new Set(garments.map(g=>g.group))].sort();
 const nextGroups=JSON.stringify(groups);
 if(groupsKey!==nextGroups){$('filter').innerHTML='<option value="">All groups</option>'+groups.map(g=>`<option>${esc(g)}</option>`).join('');$('filter').value=groups.includes(filter)?filter:'';groupsKey=nextGroups;}
 filter=$('filter').value;
 const worn=garments.filter(g=>g.unknown||g.wears.length>0).length;
 $('total').textContent=garments.length?`${garments.length} ${garments.length===1?'garment':'garments'} · ${worn} worn`:'Add your clothes to get started';
 const sort = $('sort');
 sort.value = state.sort || 'oldest';
 const shown = sortGarments(garments.filter(g => !filter || g.group === filter), sort.value);
 const nextKey=JSON.stringify([today(),filter,shown.map(g=>[g.id,g.name,g.group,g.count,g.light,g.unknown,g.last,g.ready,g.stained,g.stainNote,g.note,g.photoHash,Boolean(g.photo)])]);
 if(gridKey===nextKey)return;
 const previous=cardPositions();
 gridKey=nextKey;
 $('grid').innerHTML=shown.length?[false,true].map(ready=>{
  const items=shown.filter(g=>g.ready===ready);
  if(!items.length && ready)return '';
  return `<h2 class="rack">${ready?'Ready for wash':'Available'} <span>${items.length}</span></h2>`+items.map(card).join('');
 }).join(''):`<div class="empty">${shirtIcon}<h2>${filter?'No garments in this group':'No garments yet'}</h2><p>Add a photo, choose a wash group, and start counting wears.</p><button class="primary" id="empty-add">Add garment</button></div>`;
 moveCards(previous);
 $('empty-add')?.addEventListener('click',addDialog);
 document.querySelectorAll('[data-notes]').forEach(b=>b.onclick=()=>detailDialog(b.dataset.notes));
 document.querySelectorAll('[data-care]').forEach(b=>b.onclick=async()=>{
  b.disabled=true;
  const g=shown.find(item=>item.id===b.dataset.care);
  const rect=b.getBoundingClientRect();
  const stain=b.dataset.action==='stain';
  const r=careRecord(g,stain||!g.ready,stain&&!g.stained);
  try{
   await add([r]);
   if(r.ready)celebrate('ready',rect);
   notify(stain?(r.stained?'Stain flagged':'Stain cleared'):r.ready?'Ready for wash':'Available again',[r.id]);
  }catch(e){b.disabled=false;notify(e.message);}
 });
 document.querySelectorAll('[data-wear]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const rect=b.getBoundingClientRect();const r=record('wear',{garmentId:b.dataset.wear,light:b.hasAttribute("data-light"),quantity:1,wornOn:today()});await add([r]);celebrate(r.light?'light':'wear',rect);notify(r.light?'Light wear saved':'Wear saved',[r.id]);}catch(e){notify('Could not save: '+e.message);b.disabled=false;}});
 document.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>detailDialog(b.dataset.detail));
}
function scheduleSync(delay=30000) {
 clearTimeout(syncTimer);
 if(!db||document.hidden||authRequired||navigator.onLine===false)return;
 syncTimer=setTimeout(()=>void sync(),delay);
}
function jpegBytes(dataURL) {
 const raw=atob(dataURL.split(',')[1]);return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
async function checkedFetch(url,options={}) {
 const response=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(20000)});
 if(response.type==='opaqueredirect'||[301,302,303,307,308,401].includes(response.status)){authRequired=true;throw new Error('AUTH_REQUIRED');}
 if(!response.ok){let message='Sync failed. Please retry.';try{message=(await response.json()).error||message;}catch{}throw Object.assign(new Error(message), {status: response.status});}
 return response;
}
function apiHeaders(account, wardrobe, headers = {}) {
 return {...headers, 'X-Wearlog-Account': account, ...(wardrobe ? {'X-Wearlog-Wardrobe': wardrobe} : {})};
}
async function api(path, {account = profile?.account, wardrobe, body} = {}) {
 const options = body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)};
 options.headers = apiHeaders(account, wardrobe, body === undefined ? {} : {'Content-Type': 'application/json'});
 return (await checkedFetch(path, options)).json();
}
async function hydrate(records, localRecords, headers) {
 const local = new Map(localRecords.map(record => [record.id, record]));
 for (const record of records) {
  if (!record.photoHash) continue;
  const existing = local.get(record.id);
  if (existing?.photo && existing.photoHash === record.photoHash) {
   record.photo = existing.photo;
   continue;
  }
  const response = await checkedFetch('/api/photos/' + record.photoHash, {headers});
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (await photoHash(bytes) !== record.photoHash) throw new Error('Photo verification failed');
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  record.photo = 'data:image/jpeg;base64,' + btoa(binary);
 }
 return records;
}
async function setActive(nextProfile, id) {
 const key = id ? wardrobeScope(nextProfile.account, id) : null;
 const task = queue.then(async () => {
  if (key !== scope || profile?.account !== nextProfile.account) {
   const saved = key ? await load(key) : null;
   if ($('dialog').open) $('dialog').close();
   if (drawer.open) interruptDrawer();
   $('toast').hidden = true;
   state = saved || blankState();
   scope = key;
   gridKey = groupsKey = '';
   $('filter').value = '';
  }
  activeId = id;
  profile = nextProfile;
  render();
  await writeState(store => {
   store.put({profile, activeId}, 'session');
   if (id) store.put(id, 'active:' + profile.account);
  });
 });
 queue = task.catch(() => {});
 await task;
}
async function refreshWardrobes(preferred) {
 const response = await checkedFetch('/api/wardrobes');
 const next = await response.json();
 if (next.wardrobes.some(wardrobe => wardrobe.id === 'legacy')) await adoptLegacy(next.account);
 const last = preferred ?? (profile?.account === next.account ? activeId : await load('active:' + next.account));
 const id = next.wardrobes.find(wardrobe => wardrobe.id === last)?.id ?? next.wardrobes[0]?.id;
 await setActive(next, id);
 authRequired = false;
}
async function syncWardrobe(account, id, key) {
 const headers = apiHeaders(account, id);
 let more = true;
 while (more) {
  await queue;
  const saved = await load(key) || blankState();
  const batch = saved.outbox.slice(0, 25);
  const records = [];
  for (const local of batch) {
   const entry = {...local};
   if (entry.type === 'garment' || (entry.type === 'edit' && entry.photoHash)) {
    const bytes = entry.photo ? jpegBytes(entry.photo) : null;
    entry.photoHash ??= bytes ? await photoHash(bytes) : null;
    if (bytes) await checkedFetch('/api/photos/' + entry.photoHash, {
     method: 'PUT', headers: {...headers, 'Content-Type': 'image/jpeg'}, body: bytes
    });
   }
   records.push(validateRecord(entry));
  }
  const remote = await api('/api/sync', {account, wardrobe: id, body: {records, cursor: saved.cursor}});
  if (remote.version !== 3 || !Array.isArray(remote.records) || !Array.isArray(remote.acknowledged) || !Number.isSafeInteger(remote.cursor)) {
   throw new Error('Unexpected server response');
  }
  const incoming = await hydrate(remote.records, saved.records, headers);
  if (incoming.length || remote.acknowledged.length || remote.cursor !== saved.cursor) await mutate(current => {
   const acknowledged = new Set(remote.acknowledged);
   current.outbox = current.outbox.filter(record => !acknowledged.has(record.id));
   const all = new Map(current.records.map(record => [record.id, record]));
   for (const record of incoming) all.set(record.id, record);
   for (const record of current.outbox) all.set(record.id, record);
   current.records = [...all.values()];
   current.cursor = Math.max(current.cursor, remote.cursor);
  }, key);
  else if (key === scope) {
   // Another app window may have synchronized this wardrobe.
   await queue;
   const latest = await load(key);
   if (key === scope) {
    state = latest || blankState();
    render();
   }
  }
  more = remote.hasMore || saved.outbox.length > batch.length;
 }
}
function sync() {
 if (syncTask || !db || switching) return syncTask;
 clearTimeout(syncTimer);
 if (navigator.onLine === false) {
  syncError = 'Connection unavailable';
  renderStatus();
  return;
 }
 busy = true;
 syncError = '';
 renderStatus();
 syncTask = (async () => {
  try {
   await refreshWardrobes();
   await showInvite();
   const {account, wardrobes} = profile;
   if (activeId) await syncWardrobe(account, activeId, scope);
   for (const {id} of wardrobes) {
    if (id === activeId) continue;
    const key = wardrobeScope(account, id);
    if ((await load(key))?.outbox.length) await syncWardrobe(account, id, key);
   }
   retryDelay = 2000;
  } catch (error) {
   syncError = error.message === 'AUTH_REQUIRED' ? 'Sign in to sync; changes are saved' :
    error instanceof TypeError || error.name === 'TimeoutError' ? 'Connection unavailable; changes stay on this phone' : error.message;
  } finally {
   busy = false;
   syncTask = undefined;
   renderStatus();
   scheduleSync(syncError ? retryDelay : state.outbox.length ? 0 : 30000);
   if (syncError) retryDelay = Math.min(retryDelay * 2, 30000);
  }
 })();
 return syncTask;
}
const sheet=$('dialog');
let parentView=null, hasDraft=null, submitting=false;
const allowMotion=()=>!matchMedia('(prefers-reduced-motion: reduce)').matches;
let motion=null;
function canDismiss(){
 return sheet.open && !submitting && !$('close').disabled &&
  (!hasDraft?.() || confirm('Discard your unsaved changes?'));
}
function resetMotion(){
 motion?.cancel();
 motion=null;
 drag=null;
 sheet.style.translate='';
 sheet.classList.remove('leaving');
 $('form').inert=false;
}
sheet.addEventListener('close',resetMotion);
function settleSheet(close,offset=0,speed=0){
 // Measure the remaining trip from the actual release position, including the bottom gap.
 const remaining=Math.max(0,innerHeight-sheet.getBoundingClientRect().top+8);
 const target=close?offset+remaining:0;
 if(!allowMotion() || !sheet.animate || offset===target){
  resetMotion();
  if(close)sheet.close();
  return;
 }
 if(close){
  sheet.classList.add('leaving');
  $('form').inert=true;
 }
 const duration=close?Math.max(140,Math.min(300,remaining/(1.7+speed*.45))):245;
 if(close)movePhoto(false,duration);
 const animation=sheet.animate(
  [{translate:'0 '+offset+'px'},{translate:'0 '+target+'px'}],
  {duration,easing:close?'cubic-bezier(.26,.45,.52,1)':'cubic-bezier(.2,.92,.26,1.12)',fill:'forwards'}
 );
 motion=animation;
 animation.onfinish=()=>{
  if(motion!==animation)return;
  if(close)sheet.close();
  resetMotion();
 };
}
function dismissSheet(){
 if(sheet.classList.contains('leaving') || drag || !canDismiss())return;
 resetMotion();
 if(parentView)parentView();
 else if(matchMedia('(max-width:600px)').matches)settleSheet(true);
 else {movePhoto(false,245);sheet.close();}
}
$('close').onclick=dismissSheet;
$('sheet-back').onclick=dismissSheet;
sheet.addEventListener('cancel',e=>{e.preventDefault();dismissSheet();});
function outsideSheet(e){
 const box=sheet.getBoundingClientRect();
 return e.target===sheet && (e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom);
}
let beganOutside=false;
sheet.addEventListener('pointerdown',e=>{beganOutside=outsideSheet(e);});
sheet.addEventListener('click',e=>{
 if(beganOutside && outsideSheet(e))dismissSheet();
 beganOutside=false;
});
// Only the header can start a drag. Scrolling, cropping and text selection stay native.
const header=sheet.querySelector('.dialog-head');
let drag=null;
header.addEventListener('pointerdown',e=>{
 if(!e.isPrimary||e.button!==0||e.target.closest('button')||submitting||motion)return;
 drag={id:e.pointerId,y:e.clientY,offset:0,last:e.timeStamp,speed:0};
 header.setPointerCapture(e.pointerId);
});
header.addEventListener('pointermove',e=>{
 if(drag?.id!==e.pointerId)return;
 const offset=Math.max(0,e.clientY-drag.y);
 const elapsed=e.timeStamp-drag.last;
 if(elapsed>0)drag.speed=(offset-drag.offset)/elapsed;
 drag.last=e.timeStamp;
 drag.offset=offset;
 if(allowMotion())sheet.style.translate='0 '+offset+'px';
});
function endDrag(e){
 if(drag?.id!==e.pointerId)return;
 const {offset,last,speed}=drag;
 drag=null;
 const velocity=e.timeStamp-last<90?Math.max(0,speed):0;
 const threshold=Math.min(120,Math.max(64,sheet.offsetHeight*.2));
 const dismiss=e.type==='pointerup' && (offset>=threshold || (offset>=48 && velocity>.65));
 // The entire sheet moves with the finger, including when an editor is open.
 settleSheet(dismiss && canDismiss(),offset,velocity);
}
header.addEventListener('pointerup',endDrag);
header.addEventListener('pointercancel',endDrag);
header.addEventListener('lostpointercapture',endDrag);
function fitSheet(){
 const view=window.visualViewport;
 if(!view || view.scale!==1)return;
 sheet.style.setProperty('--visible-height',view.height+'px');
 sheet.style.setProperty('--keyboard',Math.max(0,innerHeight-view.height-view.offsetTop)+'px');
}
window.visualViewport?.addEventListener('resize',fitSheet);
window.visualViewport?.addEventListener('scroll',fitSheet);

function dialog(title,content,buttons,onSubmit,back=null){
 flight?.();
 resetMotion();
 const nested=sheet.open;
 const returning=nested && parentView && !back;
 parentView=back;
 hasDraft=null;
 sheet.onpaste=null;
 sheet.onclose=null;
 $('sheet-back').hidden=!back;
 $('close').hidden=!!back;
 $('dialog-title').textContent=title;
 $('dialog-content').innerHTML=content;
 $('dialog-actions').innerHTML=buttons;
 $('form-error').textContent='';
 $('form').onsubmit=async e=>{
  e.preventDefault();
  if(submitting||!onSubmit)return;
  submitting=true;
  const submit=$('form').querySelector('[type=submit]');
  if(submit)submit.disabled=true;
  try{await onSubmit();}
  catch(err){$('form-error').textContent=err.message;}
  finally{
   submitting=false;
   if(submit)submit.disabled=submit.dataset.unavailable==='true';
  }
 };
 $('dialog-content').scrollTop=0;
 fitSheet();
 if(!nested)sheet.showModal();
 else{
  $('dialog-title').focus({preventScroll:true});
  if(allowMotion()&&(returning||back)){
   $('dialog-content').animate([{transform:`translateX(${returning?-100:100}%)`,opacity:.3},{transform:'translateX(0)',opacity:1}],{duration:220,easing:'cubic-bezier(.2,.8,.25,1)'});
  }
 }
}
const saveButton = text => `<button type="submit" class="primary">${text}</button>`;
function addDialog(){garmentForm(null);}
function garmentForm(edit){
 let cropChanged=false;
 const title=edit?'Edit garment':'Add garment';
 const submitLabel=edit?'Save changes':'Add garment';
 const key = scope;
 const groups=[...new Set(project(state.records).map(g=>g.group))].sort();
 const preferred=edit?.group||$('filter').value||state.lastGroup||groups[0];
 const selected=groups.indexOf(preferred);
 const options=groups.map((g,i)=>`<option value="${i}" ${i===selected?'selected':''}>${esc(g)}</option>`).join('');
 dialog(title,`
  <div id="batch-progress" class="batch-progress" hidden><div><span id="batch-position"></span><span id="batch-added"></span></div><progress id="batch-meter" aria-label="Photos processed" value="0" max="1"></progress></div>
  <label for="photo" id="upload-area" class="upload-area">${shirtIcon}<span id="upload-label">Choose or paste a photo</span></label>
  <canvas class="crop" id="crop" width="640" height="640" aria-label="Drag to crop garment photo" hidden></canvas>
  <input id="photo" type="file" accept="image/*" multiple aria-label="Choose garment photos" class="sr-only">
  <input id="replacement-photo" type="file" accept="image/*" aria-label="Replace garment photo" class="sr-only" hidden>
  <div class="photo-controls"><label for="photo" class="secondary photo-picker-label" id="choose-photo">Choose photos</label><button type="button" class="secondary" id="paste-photo">Paste image</button></div>
  <label id="zoom-label" class="crop-label" hidden>Drag to reposition · zoom<input id="zoom" type="range" min="1" max="3" step="0.01" value="1"></label>
  <label>Wash group<select id="group-select">${options}<option value="new" ${groups.length?'':'selected'}>New group…</option></select></label>
  <label id="new-group-label" ${groups.length?'hidden':''}>New group name<input id="group" maxlength="80" placeholder="e.g. Merino" ${groups.length?'':'required'} autocomplete="off"></label>
  <button type="button" id="add-name" class="quiet add-name" hidden>Add a name</button>
  <label id="name-label">Name <span class="optional">optional</span><input id="name" maxlength="120" autocomplete="off"></label>`,
  '<button type="button" class="secondary" id="skip-photo" hidden>Skip photo</button>'+saveButton(submitLabel),async()=>{
   if(loading||saving||(!image&&(!edit||cropChanged)))throw new Error('Choose or paste a photo first.');
   const group=$('group-select').value==='new'?$('group').value.trim():groups[Number($('group-select').value)];
   if(!group)throw new Error('Enter a wash group.');
   saving=true;refresh();
   try{
    if(edit){
     const current=project(state.records).find(g=>g.id===edit.id);
     if(!current)throw new Error('This garment is no longer available.');
     const patch={};
     const name=$('name').value.trim();
     if(name!==edit.name)patch.name=name;
     if(group!==edit.group)patch.group=group;
     if(cropChanged){
      patch.photo=canvas.toDataURL('image/jpeg',0.82);
      patch.photoHash=await photoHash(jpegBytes(patch.photo));
     }
     if(Object.keys(patch).some(field=>current[field]!==edit[field]))throw new Error('This garment changed. Reopen it to review.');
     if(Object.keys(patch).length)await add([record('edit',{garmentId:edit.id,...patch})],key);
     if(alive && key===scope)returnToDetails('Garment saved');
     return;
    }
    const photo=canvas.toDataURL('image/jpeg',0.82);
    await add([record('garment',{name:$('name').value.trim(),group,photo,photoHash:await photoHash(jpegBytes(photo))})], key);
    if (!alive || key !== scope) return;
    added++;
    if(!groups.includes(group)){
     groups.push(group);
     $('group-select').add(new Option(group,String(groups.length-1)),$('group-select').options.length-1);
    }
    $('group-select').value=String(groups.indexOf(group));
    $('new-group-label').hidden=true;$('group').required=false;
    await advance();
   }finally{saving=false;if(alive)refresh();}
  },edit?()=>returnToDetails():null);
 let image=null,scale=1,x=0,y=0,dragging=null,files=[],position=0,added=0,loading=false,saving=false,version=0,alive=true,nameVisible=false;
 const canvas=$('crop'),ctx=canvas.getContext('2d'),submit=$('form').querySelector('[type=submit]');
 function refresh(){
  const batch=files.length>1;
  $('dialog-title').textContent=batch?'Add garments':title;
  $('batch-progress').hidden=!batch;
  $('batch-position').textContent=`Photo ${position+1} of ${files.length}`;
  $('batch-added').textContent=`${added} added`;
  $('batch-meter').max=files.length||1;$('batch-meter').value=position;
  submit.textContent=batch?(position<files.length-1?'Save & next':'Save last'):submitLabel;
  submit.dataset.unavailable=String(loading||saving||(!image&&(!edit||cropChanged)));submit.disabled=submit.dataset.unavailable==='true';
  $('skip-photo').hidden=!batch;$('skip-photo').disabled=loading||saving;
  $('choose-photo').textContent=image?(batch?'Replace photo':'Change photo'):'Choose photos';
  const picker = batch ? 'replacement-photo' : 'photo';
  for (const id of ['upload-area', 'choose-photo']) {
   $(id).htmlFor = picker;
   $(id).setAttribute('aria-disabled', String(loading || saving));
  }
  $('photo').hidden = batch;
  $('replacement-photo').hidden = !batch;
  for(const id of ['photo','replacement-photo','paste-photo','group-select','group','name','zoom','add-name'])$(id).disabled=loading||saving;
  $('close').disabled=saving;
  $('name-label').hidden=batch&&!nameVisible;
  $('add-name').hidden=!batch||nameVisible;
 }
 function draw(){if(!image)return;scale=Math.max(640/image.width,640/image.height)*Number($('zoom').value);x=Math.max(640-image.width*scale,Math.min(0,x));y=Math.max(640-image.height*scale,Math.min(0,y));ctx.fillStyle='#fff';ctx.fillRect(0,0,640,640);ctx.drawImage(image,x,y,image.width*scale,image.height*scale);}
 async function loadPhoto(file){
  if(!file||!alive)return;
  const current=++version;
  loading=true;image?.close();image=null;canvas.hidden=true;$('upload-area').hidden=false;$('upload-label').textContent='Opening photo…';$('zoom-label').hidden=true;$('form-error').textContent='';refresh();
  try{
   const next=await createImageBitmap(file);
   if(!alive||version!==current){next.close();return;}
   image=next;$('zoom').value=1;
   scale=Math.max(640/image.width,640/image.height);x=(640-image.width*scale)/2;y=(640-image.height*scale)/2;
   canvas.hidden=false;$('upload-area').hidden=true;$('zoom-label').hidden=false;draw();
  }catch{
   if(alive&&version===current){$('upload-label').textContent='Choose another photo';$('form-error').textContent='Could not open this image. Choose another photo or skip it.';}
  }finally{if(alive&&version===current){loading=false;refresh();}}
 }
 async function advance(){
  files[position]=null;
  if(position<files.length-1){position++;$('name').value='';nameVisible=false;await loadPhoto(files[position]);$('dialog-content').scrollTop=0;if(image)submit.focus({preventScroll:true});}
  else{$('dialog').close();notify(added?added===1?'Garment added':`${added} garments added`:'No garments added');}
 }
 async function acceptPhotos(list){
  if(saving||loading||!alive)return;
  const incoming=Array.from(list);if(!incoming.length)return;
  if(edit)cropChanged=true;
  files=edit?incoming.slice(0,1):incoming;position=0;added=0;nameVisible=false;
  await loadPhoto(files[0]);
 }
 async function replacePhoto(file){
  if(!file||saving||loading||!alive)return;
  if(!files.length)return acceptPhotos([file]);
  files[position]=file;await loadPhoto(file);
 }
 $('group-select').onchange=()=>{const creating=$('group-select').value==='new';$('new-group-label').hidden=!creating;$('group').required=creating;if(creating)$('group').focus();};
 $('photo').onchange=()=>{const incoming=Array.from($('photo').files);$('photo').value='';void acceptPhotos(incoming);};
 $('replacement-photo').onchange=()=>{const file=$('replacement-photo').files[0];$('replacement-photo').value='';void replacePhoto(file);};
 $('skip-photo').onclick=async()=>{if(!loading&&!saving)await advance();};
 $('add-name').onclick=()=>{nameVisible=true;refresh();$('name').focus();};
 $('dialog').onpaste=e=>{const item=[...e.clipboardData.items].find(item=>item.type.startsWith('image/'));if(item){e.preventDefault();void replacePhoto(item.getAsFile());}};
 $('paste-photo').hidden=!navigator.clipboard?.read;
 $('paste-photo').onclick=async()=>{try{const items=await navigator.clipboard.read();for(const item of items){const type=item.types.find(t=>t.startsWith('image/'));if(type){await replacePhoto(await item.getType(type));return;}}if(alive)$('form-error').textContent='Copy an image first, then paste it here.';}catch{if(alive)$('form-error').textContent='Allow clipboard access, paste directly, or choose a photo.';}};
 hasDraft=()=>edit?(cropChanged||$('name').value!==edit.name||$('group-select').value!==String(selected)):
  !!image||files.length>0||!!$('name').value||!!$('group').value;
 function returnToDetails(message){
  if(saving&&!message)return;
  alive=false;version++;image?.close();$('close').disabled=false;
  detailDialog(edit.id,message);
 }
 $('dialog').onclose=()=>{alive=false;version++;image?.close();files=[];$('close').disabled=false;};
 $('zoom').oninput=()=>{if(!image)return;cropChanged=true;const old=scale,newScale=Math.max(640/image.width,640/image.height)*Number($('zoom').value);x=320-(320-x)*newScale/old;y=320-(320-y)*newScale/old;draw();};
 canvas.onpointerdown=e=>{dragging={x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);};canvas.onpointermove=e=>{if(!dragging||loading||saving)return;cropChanged=true;const factor=640/canvas.getBoundingClientRect().width;x+=(e.clientX-dragging.x)*factor;y+=(e.clientY-dragging.y)*factor;dragging={x:e.clientX,y:e.clientY};draw();};canvas.onpointerup=canvas.onpointercancel=()=>dragging=null;
 if(edit){
  $('photo').multiple=false;
  $('name').value=edit.name;
  if(edit.photo)void loadPhoto(new Blob([jpegBytes(edit.photo)],{type:'image/jpeg'}));
 }
 refresh();
}
function counts(g) {
 if(g.unknown)return '<small class="unknown">Unknown wears</small>';
 return `${g.count} <small>${g.count===1?'wear':'wears'}</small>`+
  (g.light?` · ${g.light} <small>light</small>`:'');
}
function lastWorn(g){
 if(g.unknown)return g.wears.length?'Logged · '+g.count+' regular, '+g.light+' light':'Wear date unknown';
 if(!g.last)return g.wears.length?'Wear date unknown':g.ready?'Marked for wash':'Fresh';
 const days=(Date.parse(today())-Date.parse(g.last))/86400000;
 return 'Last worn '+(days===0?'today':days===1?'yesterday':days>1?`${days} days ago`:g.last);
}
function card(g){
 const label=esc(g.name||g.group+' garment');
 return `<article class="card">
  <button class="photo-button" data-detail="${g.id}" aria-label="History for ${label}">
   ${g.photo?`<img src="${esc(g.photo)}" alt="${label}">`:`<span class="photo-placeholder">${shirtIcon}</span>`}
   ${g.ready?`<span class="badge ${g.stained?'stain':''}">${g.stained?'Pretreat stain':'Ready for wash'}</span>`:''}
  </button>
  <div class="card-body">
   <div class="card-meta"><span class="count">${counts(g)}</span><span class="group-name">${esc(g.group)}</span></div>
   ${g.name?`<h3>${esc(g.name)}</h3>`:''}
   <p class="last">${esc(lastWorn(g))}</p>
   ${g.note||g.stained?`<button class="quiet notes-link" data-notes="${g.id}">${icon(g.stained?'stain':'note')} ${g.stained?'Stain':'Note'}</button>`:''}
   <div class="quick">${g.ready?
    `<button class="wear" data-care="${g.id}" data-action="stain">${g.stained?'Clear stain':'Flag stain'}</button>`:
    `<button class="wear" data-wear="${g.id}" aria-label="+1 Wear now">+1 Wear</button>
     <button class="wear" data-wear="${g.id}" data-light aria-label="+1 Light wear">+1 Light</button>`}
   </div>
   <button class="secondary mark" data-care="${g.id}" data-action="toggle">${g.ready?'Make available':'Mark for wash'}</button>
  </div>
 </article>`;
}
function careRecord(g,ready,stained,stainNote=''){
 return record('care',{garmentId:g.id,ready,stained,stainNote});
}
const paths={
 bell:'M5 10a7 7 0 0 1 14 0v5l2 3H3l2-3zM10 21h4',
 note:'M14 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9M8 16l4-1L22 5l-3-3L9 12zM16 5l3 3',
 stain:'M12 2C9 7 4 11 4 14a8 8 0 0 0 16 0c0-3-5-7-8-12ZM8 14q0 3 3 4',
 edit:'M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3',
 trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
 calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M7 3v4M17 3v4M3 10h18M9 15h6M12 12v6',
 wash:'M5 3h14v18H5zM5 8h14M8 5.5h1M12 11a3.5 3.5 0 1 0 .01 0',
 arrow:'M9 6l6 6-6 6',
 undo:'M9 4L3 10l6 6M3 10h11q7 0 7 9',
 check:'M4 12l5 5L20 6'
};
function icon(name){
 return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
function row(id,symbol,title,subtitle,end='arrow'){
 return `<button type="button" class="action-row" id="${id}"><span class="tile">${icon(symbol)}</span>
 <span>${title}<small>${esc(subtitle)}</small></span>${icon(end)}</button>`;
}
function entryLabel(r){
 if(r.type==='garment')return 'Garment added';
 if(r.type==='delete')return 'Garment deleted';
 if(r.type==='archive')return 'Garment archived';
 if(r.type==='edit')return 'Edited '+[r.name!==undefined?'name':'',r.group!==undefined?'wash group':'',r.photoHash?'photo':''].filter(Boolean).join(', ');
 if(r.type==='unknown')return 'Wear count unknown';
 if(r.type==='wash')return 'Washed';
 if(r.type==='note')return r.text?'Garment note · '+esc(r.text):'Garment note cleared';
 if(r.type==='care')return r.stained?'Stain flagged'+(r.stainNote?' · '+esc(r.stainNote):''):r.ready?'Ready for wash':'Made available';
 return `+${r.quantity} ${r.light?'light ':''}${r.quantity===1?'wear':'wears'} · ${esc(r.wornOn||'date unknown')}`;
}
function editEntry(g,kind){
 const past=kind==='past', stain=kind==='stain';
 const original=stain?g.stainNote:g.note;
 const title=past?'Add past wears':stain?'Stain':'Garment note';
 const fields=past?`${g.unknown?'<p class="hint">The total is unknown. You can still log individual wears.</p>':'<label class="check-line"><input id="unknown" type="checkbox">I don’t know how many wears</label>'}
 <fieldset id="known-fields"><div class="pair"><label>Wear type<select id="wear-type"><option>Regular</option><option>Light</option></select></label>
 <label>Quantity<input id="quantity" type="number" inputmode="numeric" min="1" max="999" value="1" required></label></div>
 <label>Date worn (optional)<input id="worn-on" type="date" max="${today()}"></label>
 <p class="hint">Leave blank if you don’t remember the date.</p></fieldset>
 <div id="unknown-fields" hidden><p class="hint">Show “Unknown wears” until the next wash. Your existing entries stay in History.</p>
 ${g.ready?'':'<label class="check-line"><input id="ready-too" type="checkbox">Also mark for wash</label>'}</div>`:
 `<label>${stain?'Where is the stain? (optional)':'What should you remember?'}
 <textarea id="entry-text" maxlength="500" placeholder="${stain?'Oil on the left sleeve':'Small hole near the hem'}">${esc(original)}</textarea></label>
 <p class="hint">${stain?'Marks this item for wash. The note appears in the wash list and clears after washing.':'Stays with the garment after washing.'} Shared with wardrobe members.</p>
 ${stain&&g.stained?'<button type="button" id="clear-stain" class="quiet">Clear stain flag</button>':''}`;
 async function save(clear=false){
  const current=project(state.records).find(x=>x.id===g.id);
  if(!current || (past && current.unknown!==g.unknown) || (stain && (current.stained!==g.stained || current.stainNote!==original || current.ready!==g.ready)) ||
   (kind==='note' && current.note!==original))throw new Error('This item changed. Reopen it to review.');
  if(past && $('unknown')?.checked){
   const changes=[record('unknown',{garmentId:g.id})];
   if($('ready-too')?.checked && !current.ready)changes.push(careRecord(current,true,false));
   await add(changes);
   detailDialog(g.id,'Wear count marked unknown');
   return;
  }
  const text=$('entry-text')?.value.trim();
  const r=past?record('wear',{garmentId:g.id,light:$('wear-type').value==='Light',quantity:Number($('quantity').value),wornOn:$('worn-on').value||null}):
   stain?careRecord(g,true,!clear,clear?'':text):record('note',{garmentId:g.id,text});
  if(past||clear||text!==original||(stain&&!g.stained))await add([r]);
  detailDialog(g.id,past?'Past wears added':clear?'Stain cleared':'Saved');
 }
 dialog(title,fields,saveButton(past?'Add past wears':stain&&!g.stained?'Flag stain':'Save'),()=>save(),()=>detailDialog(g.id));
 hasDraft=()=>past?($('unknown')?.checked || $('quantity').value!=='1'||$('wear-type').value!=='Regular'||!!$('worn-on').value):$('entry-text').value!==original;
 if($('unknown'))$('unknown').onchange=e=>{
  const unknown=e.target.checked;
  $('known-fields').hidden=$('known-fields').disabled=unknown;
  $('unknown-fields').hidden=!unknown;
  $('dialog-actions').querySelector('button').textContent=unknown?'Mark unknown':'Add past wears';
 };
 if($('clear-stain'))$('clear-stain').onclick=()=>save(true).catch(e=>$('form-error').textContent=e.message);
}
function detailDialog(id,message=''){
 const opening=!sheet.open;
 const g=project(state.records).find(x=>x.id===id);
 if(!g){$('dialog').close();return;}
 const active=activeRecords(state.records);
 const events=new Set(g.history.map(r=>r.id));
 const history=active.filter(r=>events.has(r.id)||(['note','edit'].includes(r.type)&&r.garmentId===id)||
  (r.type==='wash'&&r.wearIds.some(i=>events.has(i)))).sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt));
 const items=history.map(r=>`<li><span>${entryLabel(r)}<small>${esc(r.actor?.name||'Before sharing')} · ${esc(dateLabel(r.recordedAt))}</small></span>
 <button type="button" class="quiet" data-undo="${r.id}">Undo</button></li>`).join('');
 dialog(g.name||g.group,`<div class="detail-summary" data-garment="${id}">
 ${g.photo?`<img class="detail-photo" src="${esc(g.photo)}" alt="">`:''}
 <div><small>${esc(g.group)} · ${g.ready?'Ready for wash':'Available'}</small>
 <div class="count">${counts(g)}</div><small>${esc(lastWorn(g))}</small></div>
 <button type="button" id="edit-garment" class="quiet" aria-label="Edit garment">${icon('edit')} Edit</button></div>
 ${message?`<p role="status" class="success">${icon('check')} ${message}</p>`:''}
 <div class="actions-list">
 ${row('edit-note','note','Garment note',g.note||'Keep a note between washes','edit')}
 ${row('edit-stain','stain',g.stained?'Pretreat stain':'Flag a stain',g.stainNote||(g.stained?'Add a location or clear the flag':'Include in the next wash'),'edit')}
 </div>
 <div class="actions-list">
 ${row('past','calendar','Add past wears','Regular, light or an unknown count')}
 ${g.unknown||g.wears.length||g.ready?row('single-wash','wash','Record a wash','Just this garment'):''}
 </div>
 <details id="timeline"><summary>History · ${history.length}</summary><ul class="history">${items||'<li>No entries yet</li>'}</ul></details>
 <details class="manage"><summary>Manage garment</summary><button type="button" class="quiet" id="archive-garment">Archive garment</button><button type="button" id="delete-garment" class="quiet">${icon('trash')} Delete garment</button></details>`,
 '',null);
 $('dialog-content').scrollTop=0;
 if(opening)movePhoto(true);
 $('edit-garment').onclick=()=>garmentForm(g);
 $('archive-garment').onclick=async()=>{
  try{
   const r=record('archive',{garmentId:g.id});
   await add([r]);
   sheet.close();
   notify('Garment archived',[r.id]);
  }catch(e){$('form-error').textContent=e.message;}
 };
 $('edit-note').onclick=()=>editEntry(g,'note');
 $('edit-stain').onclick=()=>editEntry(g,'stain');
 $('past').onclick=()=>editEntry(g,'past');
 if($('single-wash'))$('single-wash').onclick=()=>washDialog(id);
 document.querySelectorAll('[data-undo]').forEach(b=>b.onclick=async()=>{
  const entry=history.find(r=>r.id===b.dataset.undo);
  const undo=async()=>{
   await add([record('undo',{eventIds:[entry.id]})]);
   detailDialog(id,'Entry undone');
   $('timeline').open=true;
  };
  if(entry.type==='wash'&&entry.wearIds.some(i=>!events.has(i))){
   dialog('Undo entire wash?','<p>This also restores the other garments in this load.</p>',saveButton('Undo load'),undo,()=>detailDialog(id));
  }else{
   b.disabled=true;
   try{await undo();}catch(e){b.disabled=false;$('form-error').textContent=e.message;}
  }
 });
 $('delete-garment').onclick=()=>{
  dialog('Delete garment?','<p>This hides the garment for everyone in the wardrobe. You can restore it in Settings under Deleted garments.</p>',
   '<button type="submit" class="danger">Delete garment</button>',async()=>{
    const deletion=record('delete',{garmentId:id});
    await add([deletion]);
    $('dialog').close();
    notify('Garment deleted',[deletion.id]);
   },()=>detailDialog(id));
 };
}
function thumbnail(g){
 return g.photo?`<img width="44" height="44" alt="" src="${esc(g.photo)}">`:'';
}
function archiveDialog(){
 const items=archivedGarments(state.records);
 dialog('Archived garments',`<p class="hint">These pieces keep their notes and wear history until you bring them back.</p>
 <ul class="history activity">${items.map(g=>`<li>${thumbnail(g)}<span>${esc(g.name||g.group)}</span>
 <button type="button" class="quiet" data-unarchive="${g.id}">Restore</button></li>`).join('')||'<li>No archived garments</li>'}</ul>`,'',null);
 document.querySelectorAll('[data-unarchive]').forEach(b=>b.onclick=async()=>{
  b.disabled=true;
  try{
   await add([record('undo',{eventIds:items.find(g=>g.id===b.dataset.unarchive).archiveIds})]);
   if(b.isConnected)archiveDialog();
  }catch(e){b.disabled=false;$('form-error').textContent=e.message;}
 });
}
function activityDialog(limit=30,scroll=0,message=''){
 const rows=wardrobeActivity(state.records);
 const hidden=new Set(activeRecords(state.records).filter(r=>r.type==='delete'||r.type==='archive').map(r=>r.garmentId));
 const labels=items=>items.map(g=>g.name||g.group).join(', ');
 const html=rows.slice(0,limit).map(({event:r,items})=>{
  const first=items[0], multi=items.length>1;
  const undoable=r.type!=='garment'||!hidden.has(first.id);
  const when=new Date(r.recordedAt).toLocaleString([],{dateStyle:'medium',timeStyle:'short'});
  return `<li>${thumbnail(first)}<span>
    <strong>${multi?'Wash · '+items.length+' garments':esc(labels(items))}</strong>
    ${multi?esc(labels(items)):entryLabel(r)}
    <small>${esc(r.actor?.name||'Before sharing')} · ${esc(when)}</small></span>
    ${undoable?`<button type="button" class="quiet" data-reverse="${r.id}">${['delete','archive'].includes(r.type)?'Restore':'Undo'}</button>`:''}
   </li>`;
 }).join('');
 const wardrobe=profile.wardrobes.find(w=>w.id===activeId);
 dialog('Activity',`<p class="hint">${esc(wardrobe.name)} · All wash groups</p>
  ${message?`<p class="success" role="status">${icon('check')} ${message}</p>`:''}
  <ul class="history activity">${html||'<li>No activity yet</li>'}</ul>
  ${rows.length>limit?'<button type="button" id="earlier" class="secondary">Show earlier activity</button>':''}`,'',null);
 const content=$('dialog-content');
 content.scrollTop=scroll;
 if($('earlier'))$('earlier').onclick=()=>activityDialog(limit+30,content.scrollTop);
 content.querySelectorAll('[data-reverse]').forEach(b=>b.onclick=async()=>{
  const {event:r,items}=rows.find(row=>row.event.id===b.dataset.reverse);
  const position=content.scrollTop;
  const goBack=()=>activityDialog(limit,position);
  const adding=r.type==='garment';
  async function undo(){
   const view=content.firstElementChild;
   const action=adding?record('delete',{garmentId:r.id}):record('undo',{eventIds:[r.id]});
   await add([action]);
   if(sheet.open && view?.isConnected)activityDialog(limit,position,'Activity updated');
  }
  const title=adding?'Remove garment?':items.length>1?'Undo entire wash?':'Activity';
  if(adding||items.length>1){
   const explanation=adding?'This hides the garment for everyone. You can restore it in Settings.':'This restores the wear counts and wash flags for every piece in the load.';
   dialog(title,`<p>${explanation}</p><ul class="history activity">${items.map(g=>`<li>${thumbnail(g)}<span>${esc(g.name||g.group)}</span></li>`).join('')}</ul>`,
    saveButton(adding?'Remove garment':'Undo wash'),undo,goBack);
  }else{
   b.disabled=true;
   try{await undo();}catch(e){b.disabled=false;$('form-error').textContent=e.message;}
  }
 });
}
function recycleDialog(){
 const removed=deletedGarments(state.records);
 dialog('Deleted garments',`<ul class="history">${removed.map(g=>`<li>${g.photo?`<img width="44" height="44" alt="" src="${esc(g.photo)}">`:''}
 <span>${esc(g.name||g.group)}</span><button type="button" class="quiet" data-restore="${g.id}">Restore</button></li>`).join('')||'<li>No deleted garments</li>'}</ul>`,
 '',null,settingsDialog);
 document.querySelectorAll('[data-restore]').forEach(b=>b.onclick=async()=>{
  b.disabled=true;
  try{
   await add([record('undo',{eventIds:removed.find(g=>g.id===b.dataset.restore).deletionIds})]);
   recycleDialog();
  }catch(e){b.disabled=false;$('form-error').textContent=e.message;}
 });
}
// Anchor feedback to the original tap even if sorting moves the garment.
function celebrate(kind,rect){
 if(matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate)return;
 const wash=kind==='wash', light=kind==='light';
 const x=rect?rect.left+rect.width/2:innerWidth/2;
 const y=rect?rect.top+rect.height/2:innerHeight*.72;
 const layer=document.createElement('div');
 layer.className='celebration';
 layer.setAttribute('aria-hidden','true');
 document.body.append(layer);
 const piece=(cls,left,top)=>{
  const el=document.createElement('span');
  el.className=cls;
  el.style.left=left+'px';
  el.style.top=top+'px';
  layer.append(el);
  return el;
 };
 const amount=wash?42:light?9:16;
 for(let i=0;i<amount;i++){
  const angle=Math.PI*2*i/amount, reach=(light?42:75)*(0.6+Math.random());
  const size=wash?10+36*Math.random():4+5*Math.random();
  const p=piece(wash?'bubble':'spark',wash?Math.random()*innerWidth:x,wash?innerHeight+32:y);
  p.style.width=p.style.height=size+'px';
  if(!wash)p.style.background=['#419677','#efae43','#78c8ae','#f78766'][i%4];
  const dx=Math.cos(angle)*reach, dy=wash?-innerHeight*(.45+.65*Math.random()):Math.sin(angle)*reach-45;
  p.animate([{transform:'scale(.2)',opacity:0},{offset:.22,opacity:1},
   {offset:.8,transform:`translate(${dx}px,${dy}px) scale(1)`,opacity:.95},
   {transform:`translate(${dx*1.15}px,${dy+(wash?-35:12)}px) scale(${wash?1.45:.4})`,opacity:0}],
   {duration:wash?1250:640,delay:Math.random()*(wash?400:90),easing:'ease-out',fill:'both'});
 }
 const badge=piece('reward',x,y);
 badge.textContent=wash?'✧ Fresh again ✧':light?'+1 Light':kind==='ready'?'✓ Ready':'+1 Wear';
 badge.animate([{transform:'translate(-50%,-20%) scale(.5)',opacity:0},
  {offset:.23,transform:'translate(-50%,-120%) scale(1.12)',opacity:1},
  {offset:.67,transform:'translate(-50%,-160%) scale(1)',opacity:1},
  {transform:'translate(-50%,-210%)',opacity:0}],{duration:wash?1500:900,fill:'both'});
 setTimeout(()=>layer.remove(),1800);
}
function washDialog(id){
 const garments=project(state.records).filter(g=>id?g.id===id:!$('filter').value||g.group===$('filter').value);
 const groups=[['Needs pretreatment',g=>g.stained],['Ready for wash',g=>g.ready&&!g.stained],['Still available',g=>!g.ready]];
 const rows=groups.map(([name,match])=>{
  const items=garments.filter(match);
  if(!items.length)return '';
  return `<h3 class="section-title">${name} · ${items.length}</h3>`+items.map(g=>`
   <label class="wash-row">
    <input type="checkbox" name="wash-item" value="${g.id}" ${g.ready||id?'checked':''} ${g.ready||g.unknown||g.wears.length?'':'disabled'}>
    ${g.photo?`<img src="${esc(g.photo)}" alt="">`:''}
    <span>${esc(g.name||g.group)}<br><small>${counts(g)}</small>
    ${g.stained?`<strong class="warning">${esc(g.stainNote||'Pretreat stain')}</strong>`:''}</span>
   </label>`).join('');
 }).join('');
 dialog('Wash a load',`<p class="hint">Check the items going into this load.</p>${rows}
  ${id?'':'<button type="button" class="secondary" id="all-worn">Select all worn</button>'}`,
  saveButton('Record wash'),async()=>{
   const ids=new Set([...document.querySelectorAll('[name=wash-item]:checked')].map(c=>c.value));
   const refs=garments.filter(g=>ids.has(g.id)).flatMap(g=>g.current.map(r=>r.id));
   if(!refs.length)throw new Error('Select a worn garment or one marked for wash.');
   if(refs.length>1000)throw new Error('Too many entries. Record a smaller load.');
   const r=record('wash',{wearIds:refs});
   await add([r]);
   $('dialog').close();
   celebrate('wash');
   notify('Wash recorded',[r.id]);
  },id?()=>detailDialog(id):null);
 if(!id)$('all-worn').onclick=()=>document.querySelectorAll('[name=wash-item]:enabled').forEach(c=>c.checked=true);
}
async function reminderDialog(){
 const account=profile.account;
 const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 const capable='serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
 const times=Array.from({length:96},(_,i)=>String(Math.floor(i/4)).padStart(2,'0')+':'+String(i%4*15).padStart(2,'0'));
 dialog('Daily reminder',capable?`<p>Remind me if I haven’t logged a regular or light wear today.</p>
 <label>Time on this device<select id="reminder-time">${times.map(t=>`<option>${t}</option>`).join('')}</select></label>
 <p class="hint">${esc(zone)} · Save again to change time zones. Only synced wears you logged across your wardrobes count.</p>
 <p role="status" id="reminder-status">Checking this device…</p>
 <button type="button" id="enable-push" class="primary" disabled>Enable reminders</button>
 <button type="button" id="disable-push" class="secondary" hidden>Turn off</button>`:
 '<p>On iPhone or iPad, add Wearlog to your Home Screen from Safari and open the installed app. Requires iOS or iPadOS 16.4 or later. Otherwise, use a browser that supports Web Push.</p>',
 '',null,settingsDialog);
 if(!capable)return;
 const status=$('reminder-status'), enable=$('enable-push'), disable=$('disable-push'), time=$('reminder-time');
 time.value='20:00';
 const request=body=>api('/api/reminders',{account,body});
 const error=e=>{status.textContent=e.message==='AUTH_REQUIRED'?'Sign in again to change reminders.':e.message;};
 try{
  const {key}=await request();
  const registration=await navigator.serviceWorker.getRegistration();
  if(!registration?.active)throw new Error('Reload Wearlog to finish installing, then retry.');
  const manager=registration.pushManager;
  let sub=await manager.getSubscription();
  const existing=sub?await request({action:'status',endpoint:sub.endpoint}):{};
  function show(saved){
   enable.disabled=false;
   disable.hidden=!saved.time;
   enable.textContent=saved.time?'Save time':'Enable reminders';
   status.textContent=saved.time?`On · ${saved.time} (${saved.zone})`:'Off on this device';
   if(saved.time)time.value=saved.time;
  }
  show(existing);
  enable.onclick=async()=>{
   enable.disabled=disable.disabled=true;
   try{
    if(Notification.permission!=='granted' && await Notification.requestPermission()!=='granted')
     throw new Error('Allow notifications for Wearlog in your device settings.');
    sub??=await manager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(atob(key),c=>c.charCodeAt(0))});
    const selected=time.value;
    await request({action:'enable',endpoint:sub.endpoint,time:selected,zone});
    show({time:selected,zone});
   }catch(e){error(e);}finally{enable.disabled=disable.disabled=false;}
  };
  disable.onclick=async()=>{
   enable.disabled=disable.disabled=true;
   try{
    await request({action:'disable',endpoint:sub.endpoint});
    show({});
    await sub.unsubscribe();
    sub=null;
   }catch(e){error(e);}finally{enable.disabled=disable.disabled=false;}
  };
 }catch(e){error(e);}
}
function settingsDialog(){const key = scope;dialog('Settings',`${key?row('reminders','bell','Daily reminder','Only on days without a logged wear')+row('recycle','trash','Deleted garments','Restore items in this wardrobe'):''}<div class="app-version"><span>App version ${esc(updater.version)}</span><button type="button" class="secondary" id="update-app">Update &amp; reload</button></div><p class="hint" id="update-status">Updates app files while keeping your wardrobe and pending entries.</p><p class="hint">Changes save on this device immediately and sync when you open the app with an internet connection. If your session expires, sign in when prompted.</p><button type="button" class="secondary backup-action" id="export">Export wardrobe backup</button><label>Restore or merge a backup<input id="import" type="file" accept="application/json,.json"></label><p class="hint">Exports contain garment photos and history. Keep a backup of pending entries before clearing browser data.</p>`,'',null);
 if(key)$('reminders').onclick=reminderDialog;
 if(key)$('recycle').onclick=recycleDialog;
 $('export').disabled = $('import').disabled = !key;
 $('update-app').onclick=()=>void updateApp($('update-app'),$('update-status'));
 $('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,records:state.records})],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`wearlog-${today()}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 $('import').onchange=async()=>{try{const data=JSON.parse(await $('import').files[0].text());if(data.version!==1||!Array.isArray(data.records))throw new Error('Not a Wearlog backup');for(const r of data.records){if(r.type==='garment'||(r.type==='edit'&&(r.photo||r.photoHash))){if(r.type==='edit'&&!r.photo)throw new Error('Missing edited photo');if(r.photo&&(!r.photo.startsWith('data:image/jpeg;base64,')||r.photo.length>800000))throw new Error('Invalid backup photo');r.photoHash=r.photo?await photoHash(jpegBytes(r.photo)):null;}validateRecord(r);}await mutate(s=>{const known=new Set(s.records.map(r=>r.id));const extra=data.records.filter(r=>!known.has(r.id)).map(({actor, ...record})=>record);s.records.push(...extra);s.outbox.push(...extra);}, key);if(key===scope && $('dialog').open && $('import')){$('dialog').close();notify('Backup merged');}void sync();}catch(e){$('form-error').textContent=e.message;}};
}
function createWardrobe() {
 const suggestion = !activeId && profile?.name ? `${profile.name}’s Wardrobe` : '';
 dialog('Name your wardrobe', `<label>Wardrobe name<input id="wardrobe-name" required maxlength="80" value="${esc(suggestion)}"></label>`,
  saveButton('Create wardrobe'), async () => {
   const name = $('wardrobe-name').value;
   const account = profile.account;
   await syncTask;
   const created = await api('/api/wardrobes', {account, body: {name}});
   await openWardrobe(created);
  });
}
async function openWardrobe(wardrobe) {
 await setActive({
  ...profile, wardrobes: [...profile.wardrobes.filter(item => item.id !== wardrobe.id), {id: wardrobe.id, name: wardrobe.name}]
 }, wardrobe.id);
 if ($('dialog').open) $('dialog').close();
 void sync();
}
function inviteToken() {
 return new URL(location.href).searchParams.get('invite');
}
function clearInvite() {
 const url = new URL(location.href);
 url.searchParams.delete('invite');
 history.replaceState(null, '', url);
}
async function previewInvite(token) {
 const account = profile.account;
 const invite = await api('/api/invites?token=' + encodeURIComponent(token), {account});
 if (account !== profile?.account) throw new Error('Your sign-in changed. Try the invite again.');
 return {invite, account};
}
async function confirmInvite(token, {invite, account}, fromLink = false) {
 if (invite.joined) {
  if (fromLink) clearInvite();
  await openWardrobe(invite);
  return;
 }
 dialog(`Join ${invite.name}?`, '<p class="hint">Everyone in this wardrobe can add and delete garments, log wears and washes, and invite others.</p>',
  saveButton('Join wardrobe'), async () => {
   const joined = await api('/api/invites', {account, body: {token}});
   if (fromLink) clearInvite();
   await openWardrobe(joined);
  });
 if (fromLink) $('dialog').onclose = clearInvite;
}
function inviteCode(value) {
 const text = value.trim();
 try { return normalizeInviteCode(new URL(text).searchParams.get('invite')); }
 catch { return normalizeInviteCode(text); }
}
function enterInvite() {
 dialog('Join with an invite', `
  <button id="scan-invite" type="button" class="secondary">Scan QR code</button>
  <video id="invite-camera" autoplay muted playsinline hidden></video>
  <p id="scan-status" class="hint" role="status"></p>
  <label>Invite link or code<input id="invite-entry" type="text" required autocomplete="off" autocapitalize="none" spellcheck="false"></label>`,
  saveButton('Continue'), async () => {
   const input = $('invite-entry');
   const token = inviteCode(input.value);
   if (!token) throw new Error('Enter a Wearlog invite link or code.');
   stop();
   const preview = await previewInvite(token);
   if (!$('dialog').open || !input.isConnected) return;
   $('dialog').close();
   await confirmInvite(token, preview);
  });
 const video = $('invite-camera');
 const button = $('scan-invite');
 const status = $('scan-status');
 let stream, frame, session = 0;
 const stop = () => {
  session++;
  cancelAnimationFrame(frame);
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  video.srcObject = null;
  video.hidden = true;
  button.textContent = 'Scan QR code';
  button.disabled = false;
 };
 const onHide = () => { if (document.hidden) stop(); };
 document.addEventListener('visibilitychange', onHide);
 const closeScanner = () => {
  stop();
  document.removeEventListener('visibilitychange', onHide);
 };
 $('dialog').addEventListener('close', closeScanner, {once: true});
 window.addEventListener('pagehide', closeScanner, {once: true});
 $('dialog').addEventListener('close', () => window.removeEventListener('pagehide', closeScanner), {once: true});
 button.onclick = async () => {
  if (stream) {
   stop();
   status.textContent = '';
   return;
  }
  button.disabled = true;
  const generation = ++session;
  status.textContent = 'Opening camera…';
  try {
   if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera unavailable');
   const camera = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: 'environment'}}, audio: false});
   if (generation !== session || !$('dialog').open) {
    camera.getTracks().forEach(track => track.stop());
    return;
   }
   stream = camera;
   const {default: decode} = await import('./qr-decoder.js?v=build-59e068c74b33');
   if (generation !== session) return;
   video.srcObject = stream;
   video.hidden = false;
   await video.play();
   if (generation !== session) return;
   button.textContent = 'Stop scanning';
   button.disabled = false;
   status.textContent = 'Point the camera at the Wearlog QR code.';
   const canvas = document.createElement('canvas');
   const context = canvas.getContext('2d', {willReadFrequently: true});
   let previous = 0;
   function scan(now) {
    if (generation !== session) return;
    if (video.readyState >= 2 && video.videoWidth && now - previous >= 140) {
     previous = now;
     const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
     canvas.width = Math.round(video.videoWidth * scale);
     canvas.height = Math.round(video.videoHeight * scale);
     context.drawImage(video, 0, 0, canvas.width, canvas.height);
     const image = context.getImageData(0, 0, canvas.width, canvas.height);
     const result = decode(image.data, image.width, image.height, {inversionAttempts: 'dontInvert'});
     const token = result && inviteCode(result.data);
     if (token) {
      $('invite-entry').value = token;
      status.textContent = '';
      stop();
      $('form').requestSubmit();
      return;
     }
     if (result) status.textContent = 'That QR code is not a Wearlog invite.';
    }
    frame = requestAnimationFrame(scan);
   }
   frame = requestAnimationFrame(scan);
  } catch {
   if (generation !== session) return;
   stop();
   status.textContent = 'Camera unavailable. Allow camera access or enter the invite code.';
  }
 };
}
async function showInvite() {
 const token = inviteToken();
 if (!token || inviteInProgress || $('dialog').open || $('wardrobe-menu').open) return;
 inviteInProgress = true;
 try {
  const preview = await previewInvite(token);
  if ($('dialog').open || $('wardrobe-menu').open || token !== inviteToken()) return;
  await confirmInvite(token, preview, true);
 } catch (error) {
  if (error.status !== 404) throw error;
  clearInvite();
  notify(error.message);
 } finally {
  inviteInProgress = false;
 }
}
function inviteQr(url) {
 const qr = qrcode(0, 'M');
 qr.addData(url);
 qr.make();
 return qr.createDataURL(5, 20);
}
async function manageWardrobe(id) {
 const account = profile.account;
 const key = wardrobeScope(account, id);
 const path = '/api/wardrobes/' + id;
 try {
  const {members} = await api(path + '/members', {account});
  const wardrobe = profile?.wardrobes.find(wardrobe => wardrobe.id === id);
  if (profile?.account !== account || !wardrobe || $('dialog').open || $('wardrobe-menu').open) return;
  const {name} = wardrobe;
  dialog(name,
   `<ul class="history">${members.map(member => `<li>${esc(member.email ?? member.name)}${member.you ? ' (you)' : ''}</li>`).join('')}</ul>
    <section id="invite-result" hidden>
     <img id="invite-qr" class="invite-qr" alt="QR code for this wardrobe invite">
     <label>Invite link<input id="invite-link" readonly></label>
     <label>Invite code<input id="invite-code" readonly></label>
     <p class="hint">To join in the installed app, choose Wardrobes → Join with an invite → Scan QR code.</p>
     <button type="button" id="copy-invite" class="secondary">Copy invite link</button>
     <p id="invite-status" class="hint" role="status"></p>
    </section>`,
   '<button type="button" id="share-wardrobe" class="primary">Share invite</button><button type="button" id="leave-wardrobe" class="danger">Leave wardrobe</button>',
   async () => {});
  $('share-wardrobe').onclick = async () => {
   const button = $('share-wardrobe');
   button.disabled = true;
   try {
    const {token} = await api(path + '/invite', {account, body: {}});
    if (!button.isConnected || !$('dialog').open) return;
    const link = new URL('/', location.origin);
    link.searchParams.set('invite', token);
    $('invite-qr').src = inviteQr(link.href);
    $('invite-link').value = link.href;
    $('invite-code').value = token;
    $('invite-result').hidden = false;
    $('invite-status').textContent = 'This invite works once and expires in seven days.';
    button.textContent = 'New invite';
   } catch (error) {
    if (button.isConnected) $('form-error').textContent = error.message;
   } finally {
    button.disabled = false;
   }
  };
  $('copy-invite').onclick = async () => {
   const input = $('invite-link');
   try {
    await navigator.clipboard.writeText(input.value);
    if (input.isConnected) $('invite-status').textContent = 'Link copied.';
   } catch {
    input.select();
    if (input.isConnected) $('invite-status').textContent = 'Copy the selected link.';
   }
  };
  $('leave-wardrobe').onclick = () => {
   $('dialog').close();
   confirmLeave(path, account, id, name, members.length === 1, key);
  };
 } catch (error) {
  notify(error.message === 'AUTH_REQUIRED' ? 'Sign in to manage this wardrobe.' : error.message);
  renderStatus();
 }
}
function confirmLeave(path, account, id, name, last, key) {
 dialog(`Leave ${name}?`,
  last ? '<p class="hint">You’re the last member. Leaving permanently deletes this wardrobe and its history.</p>' :
   '<p class="hint">Other members will keep the garments and history.</p>',
  saveButton(last ? 'Leave and delete' : 'Leave wardrobe'), async () => {
   await sync();
   if (profile?.account !== account) return;
   if ((await load(key))?.outbox.length && !window.confirm('Some changes are still pending. Cancel to export a backup or retry sync. Leave anyway?')) return;
   try {
    await api(path + '/leave', {account, body: {deleteIfLast: last}});
   } catch (error) {
    if (error.status !== 409 || last || !error.message.includes('last member')) throw error;
    $('dialog').close();
    confirmLeave(path, account, id, name, true, key);
    return;
   }
   const remaining = profile.wardrobes.filter(wardrobe => wardrobe.id !== id);
   const saved = await load(key);
   if (!saved?.outbox.length) await writeState(store => store.delete(key));
   await setActive({...profile, wardrobes: remaining}, activeId === id ? remaining[0]?.id : activeId);
   $('dialog').close();
   notify('Wardrobe left');
   void sync();
  });
}
async function selectWardrobe(id) {
 if (id === activeId) return;
 const account = profile.account;
 switching = true;
 render();
 try {
  await syncTask;
  if (profile.account === account && profile.wardrobes.some(wardrobe => wardrobe.id === id)) await setActive(profile, id);
 } catch (error) {
  notify(error.message);
 } finally {
  switching = false;
  render();
  void sync();
 }
}
const drawer=$('wardrobe-menu');
let drawerGesture=null, drawerMotion=null, drawerClosing=false;
function drawerWidth(){
 return drawer.offsetWidth + parseFloat(getComputedStyle(drawer).marginLeft);
}
function revealDrawer(){
 if($('open-wardrobes').disabled || sheet.open || drawer.open)return false;
 drawer.showModal();
 drawer.style.transform='translateX(-'+drawerWidth()+'px)';
 return true;
}
function settleDrawer(open,afterClose){
 if(!drawer.open || drawerClosing)return;
 const start=getComputedStyle(drawer).transform;
 const end='translateX('+(open?0:-drawerWidth())+'px)';
 drawerMotion?.cancel();
 drawerMotion=null;
 drawerGesture=null;
 drawerClosing=!open;
 drawer.classList.toggle('closing',!open);
 drawer.style.removeProperty('--reveal');
 drawer.style.transform=end;
 const finish=()=>{
  drawerMotion=null;
  drawerClosing=false;
  if(!open && drawer.open){
   drawer.close();
   drawer.classList.remove('closing');
   afterClose?.();
  }
 };
 if(!allowMotion() || !drawer.animate){finish();return;}
 const motion=drawer.animate([{transform:start},{transform:end}],{
  duration:open?265:210,easing:open?'cubic-bezier(.18,.85,.26,1)':'cubic-bezier(.32,.15,.55,1)'
 });
 drawerMotion=motion;
 motion.onfinish=()=>{if(drawerMotion===motion)finish();};
}
function closeDrawer(afterClose){
 settleDrawer(false,afterClose);
}
function interruptDrawer(){
 drawerMotion?.cancel();
 drawerMotion=drawerGesture=null;
 drawerClosing=false;
 drawer.classList.remove('closing');
 drawer.style.removeProperty('--reveal');
 drawer.close();
}
$('open-wardrobes').onclick=()=>{if(revealDrawer())settleDrawer(true);};
$('close-wardrobes').onclick=()=>closeDrawer();
drawer.oncancel=e=>{e.preventDefault();closeDrawer();};
drawer.onclick=e=>{
 if(e.target!==drawer)return;
 const box=drawer.getBoundingClientRect();
 if(e.clientX<box.left || e.clientX>box.right || e.clientY<box.top || e.clientY>box.bottom)closeDrawer();
};
for(const [id,action] of [['activity',()=>activityDialog()],['archived',archiveDialog],['create-wardrobe',createWardrobe],['enter-invite',enterInvite]]){
 $(id).onclick=()=>closeDrawer(action);
}
$('first-wardrobe').onclick=createWardrobe;

// Let vertical scrolling win until the gesture has a clear horizontal direction.
function cancelDrawerGesture(){
 const gesture=drawerGesture;
 drawerGesture=null;
 if(gesture?.tracking)settleDrawer(!gesture.opening);
}
document.addEventListener('touchstart',e=>{
 if(e.touches.length!==1){cancelDrawerGesture();return;}
 if(sheet.open || drawerClosing)return;
 const {clientX:x,clientY:y}=e.touches[0];
 const opening=!drawer.open;
 // Leave the very edge for the browser's Back gesture.
 if(opening && (x<18 || x>Math.min(100,innerWidth*.27) || $('open-wardrobes').disabled))return;
 drawerGesture={opening,x,y,lastX:x,lastTime:e.timeStamp,speed:0,tracking:false};
},{passive:true});
function trackDrawer(touch,time){
 const g=drawerGesture;
 if(!g || !touch)return false;
 const dx=touch.clientX-g.x;
 const dy=Math.abs(touch.clientY-g.y);
 const distance=g.opening?dx:-dx;
 if(!g.tracking){
  if((dy>10 && dy>=Math.abs(dx)) || distance < -10){drawerGesture=null;return false;}
  if(distance<10 || distance<dy*1.5)return false;
  if(g.opening && !revealDrawer()){drawerGesture=null;return false;}
  // Re-grabbing a moving drawer starts at its current position.
  g.width=drawerWidth();
  g.start=g.opening?-g.width:drawer.getBoundingClientRect().left-parseFloat(getComputedStyle(drawer).marginLeft);
  drawerMotion?.cancel();
  drawerMotion=null;
  g.tracking=true;
 }
 if(touch.clientX!==g.lastX && time>g.lastTime){
  g.speed=(touch.clientX-g.lastX)/(time-g.lastTime)*(g.opening?1:-1);
  g.lastTime=time;
  g.lastX=touch.clientX;
 }
 g.distance=Math.max(0,Math.min(g.width,distance));
 if(allowMotion()){
  const offset=Math.min(0,Math.max(-g.width,g.start+dx));
  drawer.style.setProperty('--reveal',1+offset/g.width);
  drawer.style.transform='translateX('+offset+'px)';
 }
 return true;
}
document.addEventListener('touchmove',e=>{
 if(!drawerGesture)return;
 if(e.touches.length!==1 || !e.cancelable){cancelDrawerGesture();return;}
 if(trackDrawer(e.touches[0],e.timeStamp))e.preventDefault();
},{passive:false});
document.addEventListener('touchend',e=>{
 const g=drawerGesture;
 if(!g)return;
 const tracked=trackDrawer(e.changedTouches[0],e.timeStamp);
 drawerGesture=null;
 if(!tracked)return;
 // Suppress the synthetic tap on a wardrobe row after a drag.
 if(e.cancelable)e.preventDefault();
 const speed=e.timeStamp-g.lastTime<100?g.speed:0;
 const commit=speed>-.5 && (g.distance>=g.width*.28 || (g.distance>=36 && speed>.55));
 settleDrawer(commit?g.opening:!g.opening);
},{passive:false});
document.addEventListener('touchcancel',cancelDrawerGesture,{passive:true});
$('signin').onclick = () => {
 const token = inviteToken();
 location.assign('/auth/resume' + (token ? '?invite=' + encodeURIComponent(token) : ''));
};
$('filter').onchange=render;
$('sort').onchange = async event => {
 const order = event.target.value;
 try {
  await mutate(saved => { saved.sort = order; });
 } catch (error) {
  render();
  notify('Could not save sort order: ' + error.message);
 }
};
$('add').onclick=addDialog;$('wash').onclick=()=>washDialog();$('settings').onclick=settingsDialog;
document.addEventListener('visibilitychange',()=>{clearTimeout(syncTimer);if(document.visibilityState==='visible'){if(profile)render();void sync();void updater.check();}});window.addEventListener('online',()=>void sync());window.addEventListener('offline',()=>{clearTimeout(syncTimer);syncError='Connection unavailable';renderStatus();});window.addEventListener('focus',()=>{if(!busy)void sync();});
try {
 db = await new Promise((resolve, reject) => {
  const request = indexedDB.open('wearlog', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('state');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
 });
 const saved = await load('session');
 if (saved && navigator.onLine === false) await setActive(saved.profile, saved.activeId);
 void updater.start().catch(() => notify('Offline setup failed. Reopen while online to retry.'));
 setInterval(() => void updater.check(), 300000);
 await sync();
 if (!profile && saved) await setActive(saved.profile, saved.activeId);
 if (!profile && !authRequired && navigator.onLine === false) $('status').textContent = 'Connect to open your wardrobes';
} catch {
 $('status').textContent = 'Phone storage unavailable. Please enable browser storage and reload.';
 for (const id of ['add', 'wash', 'settings']) $(id).disabled = true;
}
