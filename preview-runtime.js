/* Preview runtime: stands in for claude.ai's database, user, downloads and file storage
   so the Fixture Schedule runs as a plain static website (e.g. GitHub Pages).
   Data comes from data.json (a snapshot). Edits are kept only in this browser. */
(function () {
  'use strict';
  const OVERLAY_KEY = 'fs.preview.overlay.v1';
  const store = new Map();          // full doc path -> data
  let overlay = {};                 // full doc path -> data | null (deleted)
  const docSubs = new Map();        // doc path -> Set<listener>
  const collSubs = new Map();       // collection path -> Set<listener>
  const localBlobs = new Map();     // asset id -> object URL (uploads this session)

  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const err = (code, message) => ({ code, message });

  window.__blobUrl = (id) => localBlobs.get(id) || ('cutsheets/' + id + '.pdf');

  const ready = (async () => {
    const res = await fetch('data.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('data.json ' + res.status);
    const snap = await res.json();
    for (const [coll, docs] of Object.entries(snap)) for (const [id, d] of Object.entries(docs)) store.set(coll + '/' + id, d);
    try { overlay = JSON.parse(localStorage.getItem(OVERLAY_KEY) || '{}') || {}; } catch (e) { overlay = {}; }
    for (const [p, d] of Object.entries(overlay)) { if (d === null) store.delete(p); else store.set(p, d); }
  })();

  function saveOverlay(path, data) {
    overlay[path] = data === undefined ? null : data;
    try { localStorage.setItem(OVERLAY_KEY, JSON.stringify(overlay)); }
    catch (e) { console.warn('Preview: browser storage full; this change lasts until reload.'); }
  }
  const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const idOf = (p) => p.slice(p.lastIndexOf('/') + 1);
  const meta = { fromCache: false, hasPendingWrites: false };
  const docSnap = (path) => { const d = store.get(path); return { id: idOf(path), exists: d !== undefined, data: () => clone(d), metadata: meta }; };
  function collDocs(cpath, limit) {
    const pre = cpath + '/'; const out = [];
    for (const p of store.keys()) if (p.startsWith(pre) && !p.slice(pre.length).includes('/')) out.push(p);
    out.sort();
    return (limit ? out.slice(0, limit) : out).map(docSnap);
  }
  function notify(path) {
    setTimeout(() => {
      for (const l of docSubs.get(path) || []) l();
      for (const l of collSubs.get(parentOf(path)) || []) l();
    }, 0);
  }
  function merge(a, b) {
    for (const [k, v] of Object.entries(b)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], v);
      else a[k] = clone(v);
    }
    return a;
  }
  function write(path, data) { if (data === undefined) store.delete(path); else store.set(path, data); saveOverlay(path, data); notify(path); }

  function docRef(path) {
    return {
      id: idOf(path), path,
      async get() { await ready; return docSnap(path); },
      async set(data) { await ready; if (!data || typeof data !== 'object') throw err('invalid_argument', 'body must be an object'); write(path, clone(data)); },
      async update(data) { await ready; const cur = store.get(path); if (cur === undefined) throw err('invalid_argument', 'document does not exist'); write(path, merge(clone(cur), data)); },
      async delete() { await ready; if (store.has(path)) write(path, undefined); },
      onSnapshot(next, onErr) {
        let live = true; const l = () => { if (live) try { next(docSnap(path)); } catch (e) { console.error(e); } };
        ready.then(() => { if (!docSubs.has(path)) docSubs.set(path, new Set()); docSubs.get(path).add(l); l(); }, (e) => onErr && onErr(err('unavailable', String(e))));
        return () => { live = false; docSubs.get(path)?.delete(l); };
      },
      collection: (name) => collRef(path + '/' + name),
    };
  }
  function collRef(cpath, limit) {
    return {
      id: idOf(cpath), path: cpath,
      doc: (id) => docRef(cpath + '/' + (id || Math.random().toString(36).slice(2, 22))),
      limit: (n) => collRef(cpath, n),
      where: () => collRef(cpath, limit), orderBy: () => collRef(cpath, limit),
      async get() { await ready; return querySnap(collDocs(cpath, limit), null); },
      onSnapshot(next, onErr) {
        let live = true; let prev = new Map();
        const l = () => {
          if (!live) return;
          const docs = collDocs(cpath, limit); const s = querySnap(docs, prev);
          prev = new Map(docs.map((d) => [d.id, JSON.stringify(d.data())]));
          try { next(s); } catch (e) { console.error(e); }
        };
        ready.then(() => { if (!collSubs.has(cpath)) collSubs.set(cpath, new Set()); collSubs.get(cpath).add(l); l(); }, (e) => onErr && onErr(err('unavailable', String(e))));
        return () => { live = false; collSubs.get(cpath)?.delete(l); };
      },
    };
  }
  function querySnap(docs, prev) {
    const changes = [];
    const now = new Map(docs.map((d, i) => [d.id, i]));
    if (prev) for (const [id] of prev) if (!now.has(id)) changes.push({ type: 'removed', doc: { id, exists: false, data: () => undefined, metadata: meta }, oldIndex: -1, newIndex: -1 });
    docs.forEach((d, i) => {
      if (!prev || !prev.has(d.id)) changes.push({ type: 'added', doc: d, oldIndex: -1, newIndex: i });
      else if (prev.get(d.id) !== JSON.stringify(d.data())) changes.push({ type: 'modified', doc: d, oldIndex: i, newIndex: i });
    });
    return { docs, size: docs.length, empty: !docs.length, docChanges: () => changes, metadata: meta };
  }

  const db = Object.freeze({ doc: docRef, collection: (p) => collRef(p) });

  const user = Object.freeze({
    isOwner: () => true, canEdit: () => true,
    can: async () => true,
    id: async () => 'preview-user',
    me: async () => ({ id: 'preview-user', name: 'Preview', guest: false }),
    profiles: async (ids) => Object.fromEntries((ids || []).map((i) => [i, { id: i, name: 'Preview' }])),
    search: async () => [],
  });

  const downloads = Object.freeze({
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename || 'download';
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    },
  });

  const assets = Object.freeze({
    async upload(blob, opts) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      const url = URL.createObjectURL(blob); localBlobs.set(id, url);
      return { id, url, sizeBytes: blob.size, contentType: (opts && opts.type) || blob.type };
    },
    async list() { return { assets: [], usage: {} }; },
    async delete() {},
  });

  const caps = { db, user, downloads, assets };
  window.claude = Object.freeze({ use: async (name) => caps[name] || null });

  // Small preview bar with a reset button
  function bar() {
    const b = document.createElement('div');
    b.setAttribute('style', 'position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9999;background:#1F2A30;color:#fff;font:500 13px/1.3 Arial,sans-serif;padding:7px 10px;border-radius:6px;display:flex;gap:10px;align-items:center;box-shadow:0 2px 8px rgba(0,0,0,.25)');
    const t = document.createElement('span'); t.textContent = 'Preview copy \u2014 edits stay in this browser only';
    const r = document.createElement('button'); r.textContent = 'Reset'; r.title = 'Discard your edits and reload the original snapshot';
    r.setAttribute('style', 'font:inherit;background:#F0AE33;color:#1F2A30;border:0;border-radius:4px;padding:3px 8px;cursor:pointer');
    r.onclick = () => { if (confirm('Discard all edits made in this browser and reload the original data?')) { try { localStorage.removeItem(OVERLAY_KEY); } catch (e) {} location.reload(); } };
    const x = document.createElement('button'); x.textContent = '\u00d7'; x.setAttribute('aria-label', 'Hide'); x.setAttribute('style', 'font:inherit;background:none;color:#fff;border:0;cursor:pointer;padding:0 2px'); x.onclick = () => b.remove();
    b.append(t, r, x); document.body.append(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar); else bar();
})();
