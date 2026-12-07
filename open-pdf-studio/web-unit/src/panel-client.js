// Herbruikbare iframe-koppeling voor gastapplicaties (geen framework nodig).
// const pdf = await connectPdfPanel(container, { frameUrl: '/pdf/frame/index.html' });
// await pdf.load(file); const bytes = await pdf.exportPdf(); pdf.destroy();
export function connectPdfPanel(container, { frameUrl, timeoutMs = 120000, onChange } = {}) {
  const target = typeof container === 'string' ? document.querySelector(container) : container;
  if (!target?.append) return Promise.reject(new Error('PDF panel target not found'));
  if (!(typeof frameUrl === 'string' && frameUrl.trim()) && !(frameUrl instanceof URL)) return Promise.reject(new Error('frameUrl is required'));
  const url = new URL(frameUrl, location.href);
  if (!['http:', 'https:'].includes(url.protocol) || !['http:', 'https:'].includes(location.protocol)) {
    return Promise.reject(new Error('PDF panel requires an HTTP(S) host and frame URL'));
  }
  if (!(timeoutMs > 0 && timeoutMs <= 300000)) return Promise.reject(new Error('Invalid PDF panel timeout'));
  url.hash = new URLSearchParams({ hostOrigin: location.origin }).toString();
  const frame = document.createElement('iframe');
  frame.title = 'PDF-document';
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
  const pending = new Map();
  let sequence = 0, closed = false, ready = false, readyTimer;
  let readyResolve, readyReject;
  const opened = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  function destroy() {
    if (closed) return;
    closed = true;
    clearTimeout(readyTimer);
    window.removeEventListener('message', receive);
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('PDF panel closed')); }
    pending.clear();
    if (!ready) readyReject(new Error('PDF panel closed before ready'));
    frame.remove();
  }
  const command = (type, fields = {}) => new Promise((resolve, reject) => {
    if (closed) { reject(new Error('PDF panel closed')); return; }
    const id = 'host-' + ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('PDF panel request timed out')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer, type });
    try { frame.contentWindow.postMessage({ opds: 1, id, type, ...fields }, url.origin); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  const client = Object.freeze({
    element: frame,
    async load(source) {
      let bytes;
      if (source instanceof Blob) bytes = await source.arrayBuffer();
      else if (source instanceof ArrayBuffer) bytes = source.slice(0);
      else if (source instanceof Uint8Array) bytes = source.slice().buffer;
      else throw new Error('load expects a File, Blob, Uint8Array or ArrayBuffer');
      return (await command('laad', { bytes })).info;
    },
    async exportPdf() { return new Uint8Array((await command('opslaan')).bytes); },
    setMode(mode) {
      if (!['view', 'edit'].includes(mode)) return Promise.reject(new Error('Invalid mode'));
      return command('zetModus', { modus: mode });
    },
    setScale(scale, unit = 'mm') { return command('zetSchaal', { schaal: scale, eenheid: unit }); },
    setAnnotations(annotations) { return command('zetAnnotaties', { annotaties: annotations }); },
    goToPage(page) { return command('gaNaarPagina', { pagina: page }); },
    destroy,
  });
  function receive(event) {
    if (closed || event.source !== frame.contentWindow || event.origin !== url.origin || event.data?.opds !== 1) return;
    const data = event.data;
    if (data.type === 'gereed' && !ready) { ready = true; clearTimeout(readyTimer); readyResolve(client); return; }
    if (data.type === 'gewijzigd') { onChange?.(data); return; }
    const request = pending.get(data.id);
    if (!request || ![request.type + ':klaar', request.type + ':fout'].includes(data.type)) return;
    clearTimeout(request.timer); pending.delete(data.id);
    if (data.type.endsWith(':fout')) request.reject(new Error(data.bericht || 'PDF panel request failed'));
    else request.resolve(data);
  }
  window.addEventListener('message', receive);
  readyTimer = setTimeout(() => { readyReject(new Error('PDF panel did not become ready')); destroy(); }, timeoutMs);
  frame.src = url.href;
  target.append(frame);
  return opened;
}
