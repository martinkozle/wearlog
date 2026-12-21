export function activeRecords(records) {
  const undone = new Set(records.filter(r => r.type === 'undo').flatMap(r => r.eventIds));
  return records.filter(r => !undone.has(r.id));
}

export function deletedGarments(records) {
  const active = activeRecords(records);
  const deletions = active.filter(r => r.type === 'delete');
  return active.filter(r => r.type === 'garment').map(g => ({
    ...g, deletionIds: deletions.filter(r => r.garmentId === g.id).map(r => r.id)
  })).filter(g => g.deletionIds.length);
}

export function project(records) {
  const active = activeRecords(records);
  const deleted = new Set(active.filter(r => r.type === 'delete').map(r => r.garmentId));
  const washed = new Set(active.filter(r => r.type === 'wash').flatMap(r => r.wearIds));
  return active.filter(r => r.type === 'garment' && !deleted.has(r.id)).map(g => {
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
