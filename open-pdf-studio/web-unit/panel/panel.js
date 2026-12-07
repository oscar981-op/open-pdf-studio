import { connectPdfPanel } from '../src/panel-client.js';
const status = document.querySelector('#status');
const file = document.querySelector('#file');
const edit = document.querySelector('#edit');
const exportButton = document.querySelector('#export');
const frameUrl = new URL('../frame/index.html', location.href);
let client;
let filename = 'document.pdf';
connectPdfPanel('#frame-host', { frameUrl: frameUrl.href }).then((connected) => {
  client = connected;
  client.element.id = 'frame';
  file.disabled = false;
  status.textContent = 'Open een PDF';
}).catch(error => { status.textContent = error.message; });
file.addEventListener('change', async () => {
  const selected = file.files[0];
  if (!selected) return;
  file.disabled = edit.disabled = exportButton.disabled = true;
  status.textContent = 'PDF laden…';
  try {
    const result = await client.load(selected);
    filename = selected.name;
    status.textContent = `${filename} · ${result.pages} pagina’s`;
    edit.disabled = exportButton.disabled = false;
  } catch (error) { status.textContent = error.message; }
  finally { file.disabled = false; }
});
edit.addEventListener('change', async () => {
  edit.disabled = true;
  try { await client.setMode(edit.checked ? 'edit' : 'view'); }
  catch (error) { edit.checked = !edit.checked; status.textContent = error.message; }
  finally { edit.disabled = false; }
});
exportButton.addEventListener('click', async () => {
  exportButton.disabled = true;
  try {
    const bytes = await client.exportPdf();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.replace(/\.pdf$/i, '') + '-annotaties.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status.textContent = 'PDF geëxporteerd';
  } catch (error) { status.textContent = error.message; }
  finally { exportButton.disabled = false; }
});
for (const name of ['overview', 'pdf']) {
  document.querySelector(`#${name}-tab`).addEventListener('click', () => {
    for (const other of ['overview', 'pdf']) {
      document.querySelector(`#${other}-tab`).setAttribute('aria-selected', String(other === name));
      document.querySelector(`#${other}`).hidden = other !== name;
    }
  });
}
