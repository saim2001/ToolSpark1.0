(function () {
  const { $, formatBytes, dropzone, loadImage, canEncode, canvasToBlob, drawToCanvas, renameExt, download, escapeHtml } = window.TS;
  const list = $('#files');
  const quality = $('#quality');
  const items = []; // { file, img, li, result }

  const target = $('#target');
  // With a target size, quality is chosen automatically.
  const syncTarget = () => {
    quality.disabled = parseFloat(target.value) > 0;
    $('#quality-out').textContent = quality.disabled ? 'Auto' : quality.value + '%';
  };
  syncTarget();
  quality.addEventListener('input', () => { $('#quality-out').textContent = quality.value + '%'; });
  target.addEventListener('change', syncTarget);
  [quality, $('#format'), $('#max-width'), target].forEach((el) => el.addEventListener('change', recompressAll));

  dropzone($('.dropzone'), async (files) => {
    for (const file of files) {
      const li = document.createElement('li');
      li.className = 'file-item';
      li.innerHTML = `<img class="file-item__thumb" alt=""><div class="file-item__info"><div class="file-item__name">${escapeHtml(file.name)}</div><div class="file-item__meta">Compressing…</div></div><div class="file-item__actions"></div>`;
      list.appendChild(li);
      const item = { file, li, img: null, result: null };
      items.push(item);
      try {
        item.img = await loadImage(file);
        $('img', li).src = item.img.src;
        await compress(item);
      } catch (err) {
        $('.file-item__meta', li).innerHTML = `<span class="bad">${escapeHtml(err.message)}</span>`;
      }
    }
    $('#actions').hidden = !items.length;
    updateSummary();
  });

  // Highest quality that fits under `limit` bytes. When even the lowest quality is too big, shrink the
  // dimensions and try again. Returns null if superseded by newer settings.
  async function fitToSize(img, w, h, type, limit, cancelled) {
    let best = null;
    for (let scale = 1; ;) {
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const canvas = drawToCanvas(img, cw, ch, type);
      const smallest = await canvasToBlob(canvas, type, 0.1);
      if (cancelled()) return null;
      if (smallest.size <= limit) {
        let fit = smallest, lo = 0.1, hi = 0.92;
        for (let i = 0; i < 6; i++) {
          const q = (lo + hi) / 2;
          const blob = await canvasToBlob(canvas, type, q);
          if (cancelled()) return null;
          if (blob.size <= limit) { fit = blob; lo = q; } else hi = q;
        }
        return { blob: fit, w: cw, h: ch, scaled: scale < 1, met: true };
      }
      if (!best || smallest.size < best.blob.size) best = { blob: smallest, w: cw, h: ch, scaled: scale < 1, met: false };
      if (Math.min(cw, ch) <= 64) return best;
      // File size grows roughly with pixel count, so scale by the square root of the overshoot.
      scale *= Math.min(0.9, Math.max(0.3, Math.sqrt(limit / smallest.size) * 0.95));
    }
  }

  async function compress(item) {
    const run = (item.run = (item.run || 0) + 1);
    const fmt = $('#format').value;
    let type = fmt === 'original' ? item.file.type : fmt;
    const maxW = parseInt($('#max-width').value, 10);
    const limit = parseFloat(target.value) > 0 ? parseFloat(target.value) * 1024 : 0;
    let { naturalWidth: w, naturalHeight: h } = item.img;
    const resized = maxW > 0 && w > maxW;
    if (resized) { h = (h * maxW) / w; w = maxW; }
    let note = '';

    if (limit) {
      // Only lossy formats can be squeezed to a size; PNG has no quality setting.
      if (type === 'image/png' || !canEncode(type)) { type = 'image/jpeg'; note = ' · saved as JPG to reach the target'; }
      let blob;
      if (item.file.size <= limit && item.file.type === type && !resized) {
        blob = item.file;
        note = ' · already under the target';
      } else {
        const fit = await fitToSize(item.img, w, h, type, limit, () => run !== item.run);
        if (!fit) return;
        blob = fit.blob;
        if (fit.scaled) note += ` · resized to ${fit.w} × ${fit.h} px`;
        if (!fit.met) note += ` · <span class="bad">couldn't get under ${formatBytes(limit)}</span>`;
      }
      return show(item, blob, type, note);
    }

    const canvas = drawToCanvas(item.img, w, h, type);
    const encodable = canEncode(type);
    let blob = encodable ? await canvasToBlob(canvas, type, quality.value / 100) : item.file;
    if (run !== item.run) return; // settings changed while encoding; a newer run owns the result
    // If re-encoding didn't help and nothing else changed, keep the original file.
    if (!encodable) {
      note = ` · this browser can't compress WebP, choose JPG instead`;
    } else if (blob.size >= item.file.size && type === item.file.type && !resized) {
      blob = item.file;
      note = ' · already optimized';
    }
    show(item, blob, type, note);
  }

  function show(item, blob, type, note) {
    item.result = { blob, name: renameExt(item.file.name, blob.type || type) };
    const saved = 1 - blob.size / item.file.size;
    $('.file-item__meta', item.li).innerHTML =
      `${formatBytes(item.file.size)} → <strong>${formatBytes(blob.size)}</strong> ` +
      `<span class="${saved > 0 ? 'good' : 'bad'}">${saved > 0 ? '−' : '+'}${Math.abs(saved * 100).toFixed(0)}%</span>${note}`;
    const actions = $('.file-item__actions', item.li);
    actions.innerHTML = '<button class="btn btn--sm" type="button">Download</button>';
    actions.firstChild.onclick = () => download(item.result.blob, item.result.name);
  }

  async function recompressAll() {
    for (const item of items) if (item.img) await compress(item);
    updateSummary();
  }

  function updateSummary() {
    const done = items.filter((i) => i.result);
    if (!done.length) { $('#summary').textContent = ''; return; }
    const before = done.reduce((s, i) => s + i.file.size, 0);
    const after = done.reduce((s, i) => s + i.result.blob.size, 0);
    $('#summary').className = 'status is-ok';
    $('#summary').textContent = `Total: ${formatBytes(before)} → ${formatBytes(after)} (saved ${Math.max(0, (1 - after / before) * 100).toFixed(0)}%)`;
  }

  $('#download-all').onclick = async () => {
    for (const item of items) {
      if (!item.result) continue;
      download(item.result.blob, item.result.name);
      await new Promise((r) => setTimeout(r, 300)); // browsers block rapid-fire downloads
    }
  };
  $('#clear').onclick = () => {
    items.length = 0;
    list.innerHTML = '';
    $('#actions').hidden = true;
    $('#summary').textContent = '';
  };
})();
