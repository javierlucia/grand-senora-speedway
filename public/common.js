// Utilidades compartidas (landing + panel)
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

export async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
  const r = await fetch(path, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

export function fmtLap(ms) {
  if (ms == null) return '—';
  const m = Math.floor(ms / 60000);
  const s = ((ms % 60000) / 1000).toFixed(3).replace('.', ',');
  return m ? `${m}:${s.padStart(6, '0')}` : s;
}
export const fmtDur = (s) => `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
export const fmtDate = (t, long) => new Date(t * 1000).toLocaleString('es-ES', long
  ? { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }
  : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function toast(msg, kind = '') {
  let box = document.getElementById('toast');
  if (!box) { box = h('div', { id: 'toast', role: 'status' }); document.body.append(box); }
  const t = h('div', { class: 'toast ' + kind }, msg);
  box.append(t);
  setTimeout(() => t.remove(), 3500);
}

// Ejecuta una acción de botón mostrando el error si falla
export async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); return r; }
  catch (e) { toast(e.message, 'bad'); return null; }
}

// Reduce una imagen en el navegador para que quepa en la base de datos
export async function compressImage(file, maxDim = 1400) {
  if (!file || !file.type.startsWith('image/')) return file;
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
  for (let q = 0.85; q > 0.3; q -= 0.1) {
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    if (blob.size < 1_000_000) return new File([blob], 'imagen.jpg', { type: 'image/jpeg' });
  }
  throw new Error('La imagen es demasiado pesada');
}

export const carImg = (c) => (c.has_photo ? `/api/cars/${c.id}/photo?v=${c.updated_at}` : c.photo_url || '');

export async function me() { return (await api('/api/me')); }

export function userChip(user, dev) {
  if (!user) {
    return h('div', { class: 'userchip' },
      h('a', { class: 'btn sm hi', href: '/auth/login' }, 'Entrar con Discord'),
      dev ? h('a', { class: 'btn sm ghost', href: '/auth/dev?role=jefe', title: 'Solo desarrollo' }, 'dev') : null);
  }
  return h('div', { class: 'userchip' },
    user.avatar ? h('img', { src: user.avatar, alt: '' }) : null,
    h('span', {}, user.name),
    user.level >= 1 ? h('a', { class: 'btn sm', href: '/panel' }, 'Panel') : null,
    h('button', { class: 'btn sm ghost', onclick: async () => { await fetch('/auth/logout', { method: 'POST' }); location.href = '/'; } }, 'Salir'));
}
