import {SignJWT, importJWK} from 'jose';

const pushHosts = new Set(['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com']);

function validEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && pushHosts.has(url.hostname) &&
    !url.username && !url.password && !url.port && !url.hash && url.pathname.length > 1;
}

function publicKey({x,y}) {
  return btoa('\x04' + [x,y].map(s => atob(s.replace(/-/g,'+').replace(/_/g,'/'))).join(''));
}

export async function reminders({db, request, user, env, readJson, json, problem}) {
  if (request.headers.get('X-Wearlog-Account') !== user.id) throw problem(409,'Account changed');
  if (!env.PUSH_KEY) throw problem(503,'Reminders are not configured on this server.');
  if (request.method === 'GET') return json({key:publicKey(JSON.parse(env.PUSH_KEY))});
  if (request.method !== 'POST') throw problem(405,'Use POST');
  const input = await readJson(request);
  if (!validEndpoint(input?.endpoint)) throw problem(400,'Unsupported push service.');
  const {endpoint, action, time, zone} = input;
  if (action === 'status') {
    const row = await db.prepare('SELECT at_time AS time, zone FROM wear_reminders WHERE endpoint=? AND account=?')
      .bind(endpoint,user.id).first();
    return json(row || {});
  }
  if (action === 'disable') {
    await db.prepare('DELETE FROM wear_reminders WHERE endpoint=? AND account=?').bind(endpoint,user.id).run();
    return json({enabled:false});
  }
  if (action !== 'enable' || typeof time !== 'string' || !/^([01]\d|2[0-3]):(00|15|30|45)$/.test(time) ||
      typeof zone !== 'string' || zone.length > 80) throw problem(400,'Choose a 15-minute interval.');
  try { new Intl.DateTimeFormat('en',{timeZone:zone}); } catch { throw problem(400,'Unknown time zone.'); }
  await db.prepare(`INSERT INTO wear_reminders(endpoint, account, email, zone, at_time) VALUES(?,?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET account=excluded.account,email=excluded.email,zone=excluded.zone,at_time=excluded.at_time`)
    .bind(endpoint,user.id,user.email,zone,time).run();
  return json({enabled:true});
}

export async function deliver(row, env) {
  const key = JSON.parse(env.PUSH_KEY);
  const token = await new SignJWT({sub:key.subject})
    .setProtectedHeader({alg:'ES256',typ:'JWT'}).setAudience(new URL(row.endpoint).origin)
    .setExpirationTime('1h').sign(await importJWK(key,'ES256'));
  const k = publicKey(key).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  // No payload. The service worker supplies the generic notification text.
  return fetch(row.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{TTL:'1800',Authorization:`vapid t=${token}, k=${k}`}});
}

export async function sendReminders(env, now, send = deliver) {
  if (!env.PUSH_KEY) return;
  const db = env.DB;
  const {results} = await db.prepare('SELECT * FROM wear_reminders').all();
  for (const row of results) {
    if (!validEndpoint(row.endpoint)) continue;
    const local = new Intl.DateTimeFormat('sv-SE',{timeZone:row.zone,year:'numeric',month:'2-digit',
      day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
    const parts = Object.fromEntries(local.map(p=>[p.type,p.value]));
    const day = [parts.year,parts.month,parts.day].join('-');
    const elapsed = (+parts.hour*60 + +parts.minute) - (+row.at_time.slice(0,2)*60 + +row.at_time.slice(3));
    if (row.last_day===day || elapsed<0 || elapsed>=15) continue;
    const worn = await db.prepare(`SELECT 1 FROM wardrobe_records w
      JOIN wardrobe_members m ON m.wardrobe_id=w.wardrobe_id
      WHERE m.email=? AND w.actor_id=? AND json_extract(w.body,'$.type')='wear'
        AND json_extract(w.body,'$.wornOn')=? AND NOT EXISTS (
          SELECT 1 FROM wardrobe_records u, json_each(u.body,'$.eventIds') ids
          WHERE u.wardrobe_id=w.wardrobe_id AND json_extract(u.body,'$.type')='undo' AND ids.value=w.id)
      LIMIT 1`).bind(row.email,row.account,day).first();
    if (worn) continue;
    const claim = await db.prepare(`UPDATE wear_reminders SET last_day=? WHERE endpoint=? AND account=?
      AND at_time=? AND zone=? AND last_day IS NOT ? AND EXISTS(SELECT 1 FROM wardrobe_members WHERE email=?)`)
      .bind(day,row.endpoint,row.account,row.at_time,row.zone,day,row.email).run();
    if (!claim.meta.changes) continue;
    try {
      const response = await send(row,env);
      if ([404,410].includes(response.status)) {
        await db.prepare('DELETE FROM wear_reminders WHERE endpoint=? AND account=?').bind(row.endpoint,row.account).run();
      } else if (!response.ok) console.warn('Reminder rejected',response.status);
    } catch { console.warn('Reminder delivery failed'); }
  }
}
