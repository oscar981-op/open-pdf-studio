import { mount, koppelIframeBrug } from '../src/index.js';

// The embedding host supplies its exact origin in the fragment (not a PDF URL).
// Example: frame/index.html#hostOrigin=https%3A%2F%2Fportal.example
const status = document.querySelector('#status');
const params = new URLSearchParams(location.hash.slice(1));
let origin;
try {
  const value = params.get('hostOrigin');
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.origin !== value) throw new Error();
  origin = url.origin;
} catch {
  status.textContent = 'Geen geldige hostOrigin opgegeven. Open dit paneel vanuit de gastapplicatie.';
}
if (origin && window.parent !== window) {
  const element = mount('#viewer', {
    hostOrigin: origin, mode: 'view', engine: 'pdfjs', storage: 'none', lang: 'nl',
    onLoad: ({ pages }) => { status.textContent = `PDF geladen · ${pages} pagina’s`; },
    onError: ({ message, bericht }) => { status.textContent = message || bericht || 'PDF kon niet worden verwerkt.'; },
  });
  // Do not block entry evaluation: Rollup may share API code with the lazy bridge.
  koppelIframeBrug(element).then((dispose) => {
    window.addEventListener('pagehide', dispose, { once: true });
    status.textContent = 'Gereed · wacht op PDF';
    window.parent.postMessage({ opds: 1, id: 'ready', type: 'gereed' }, origin);
  }).catch((error) => { status.textContent = 'PDF-paneel kon niet starten: ' + error.message; });
} else if (origin) {
  status.textContent = 'Dit PDF-paneel is bedoeld voor een iframe in een gastapplicatie.';
}
