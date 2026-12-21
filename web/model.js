export function activeRecords(records) {
  const undone = new Set(records.filter(r => r.type === 'undo').flatMap(r => r.eventIds));
  return records.filter(r => !undone.has(r.id));
}

// Edits only replace the fields the user changed, even after an offline merge.
export function garmentIndex(active) {
  const garments = new Map(active.filter(r => r.type === 'garment').map(g => [g.id, {...g}]));
  const edits = active.filter(r => r.type === 'edit').sort((a,b) =>
    Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.id.localeCompare(b.id));
  for (const edit of edits) {
    const g = garments.get(edit.garmentId);
    if (!g) continue;
    if (edit.name !== undefined) g.name = edit.name;
    if (edit.group !== undefined) g.group = edit.group;
    if (edit.photoHash) {
      g.photoHash = edit.photoHash;
      g.photo = edit.photo;
    }
  }
  return garments;
}

export function archivedGarments(records) {
  const active = activeRecords(records);
  const removed = new Set(active.filter(r => r.type === 'delete').map(r => r.garmentId));
  const archives = active.filter(r => r.type === 'archive');
  return [...garmentIndex(active).values()].filter(g => !removed.has(g.id)).map(g => ({
    ...g, archiveIds: archives.filter(r => r.garmentId === g.id).map(r => r.id)
  })).filter(g => g.archiveIds.length);
}

export function wardrobeActivity(records) {
  const active = activeRecords(records);
  const garments = garmentIndex(active);
  const all = new Map(records.map(r => [r.id, r]));
  return active.filter(r => r.type !== 'undo').map(event => {
    const ids = event.type === 'wash' ? event.wearIds.map(id => all.get(id)?.garmentId)
      : [event.type === 'garment' ? event.id : event.garmentId];
    return {event, items: [...new Set(ids)].map(id => garments.get(id)).filter(Boolean)};
  }).filter(row => row.items.length).sort((a,b) =>
    Date.parse(b.event.recordedAt) - Date.parse(a.event.recordedAt) || b.event.id.localeCompare(a.event.id));
}

export function deletedGarments(records) {
  const active = activeRecords(records);
  const deletions = active.filter(r => r.type === 'delete');
  return [...garmentIndex(active).values()].map(g => ({
    ...g, deletionIds: deletions.filter(r => r.garmentId === g.id).map(r => r.id)
  })).filter(g => g.deletionIds.length);
}

export function project(records) {
  const active = activeRecords(records);
  const deleted = new Set(active.filter(r => r.type === 'delete' || r.type === 'archive').map(r => r.garmentId));
  const washed = new Set(active.filter(r => r.type === 'wash').flatMap(r => r.wearIds));
  return [...garmentIndex(active).values()].filter(r => !deleted.has(r.id)).map(g => {
    const entries = active.filter(r => r.garmentId === g.id);
    const history = entries.filter(r => r.type === 'wear' || r.type === 'care' || r.type === 'unknown');
    const current = history.filter(r => !washed.has(r.id));
    const wears = current.filter(r => r.type === 'wear');
    const latest = list => list.sort((a,b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || b.id.localeCompare(a.id))[0];
    const care = latest(current.filter(r => r.type === 'care'));
    const note = latest(entries.filter(r => r.type === 'note'))?.text || '';
    const count = wears.reduce((n,r) => n + (r.light ? 0 : r.quantity), 0);
    const light = wears.reduce((n,r) => n + (r.light ? r.quantity : 0), 0);
    const unknown = current.some(r => r.type === 'unknown');
    const last = wears.map(r => r.wornOn).filter(Boolean).sort().at(-1);
    return {...g, wears, history, current, note, count, light, last, unknown,
      ready: !!care?.ready, stained: !!care?.stained, stainNote: care?.stainNote || ''};
  });
}
export function merge(remote, local) {
  return [...new Map([...remote, ...local].map(r => [r.id, r])).values()];
}

const garmentNames = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

export function sortGarments(garments, order) {
  const oldest = (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt);
  const namedFirst = (a, b) => {
    const left = a.name.trim();
    const right = b.name.trim();
    return Number(!left) - Number(!right) || garmentNames.compare(left, right);
  };
  const weight = g => g.count + (g.light || 0) / 2;
  const compare = {
    newest: (a, b) => oldest(b, a),
    least: (a, b) => weight(a) - weight(b),
    most: (a, b) => weight(b) - weight(a),
    name: namedFirst
  };
  const byCount = order === 'most' || order === 'least';
  const primary = Object.hasOwn(compare, order) ? compare[order] : oldest;
  return [...garments].sort((a, b) => (byCount && (Number(!!a.unknown) - Number(!!b.unknown))) || primary(a, b) || oldest(a, b) || a.id.localeCompare(b.id));
}
