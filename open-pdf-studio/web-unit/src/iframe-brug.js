// De iframe-variant: dezelfde unit, aangestuurd met postMessage.
//
// De keuring van binnenkomende berichten zit in `api.js` en wordt daar met
// unit-tests gedekt; hier staat alleen de koppeling naar het element.

import { GEBEURTENISSEN, keurBericht, maakAntwoord, maakFoutAntwoord, maakBericht } from './api.js';

const bridges = new WeakMap();

export function koppelIframeBrug(element, venster = window) {
  if (bridges.has(element)) return bridges.get(element);
  let disposed = false;
  const listeners = [];
  let queue = Promise.resolve();
  const origins = () => element.instellingen.gastheerOrigins;
  const naarGastheer = (bericht) => {
    if (disposed) return;
    for (const o of origins()) venster.parent?.postMessage(bericht, o);
  };

  for (const [sleutel, naam] of Object.entries(GEBEURTENISSEN)) {
    const listener = (e) => {
      const detail = { ...e.detail };
      // Bytes gaan als overdraagbare buffer; de gastheer krijgt een kopie.
      if (detail.bytes) detail.bytes = detail.bytes.slice().buffer;
      naarGastheer(maakBericht(sleutel, 'melding-' + Date.now(), detail));
    };
    element.addEventListener(naam, listener);
    listeners.push([naam, listener]);
  }

  const onMessage = (e) => {
    if (disposed || e.source !== venster.parent) return;
    const keuring = keurBericht(e.data, e.origin, origins());
    if (!keuring.geldig) return;
    const o = keuring.opdracht;
    // Host commands run in arrival order, including load followed by export.
    queue = queue.then(async () => {
      const reply = (message) => {
        if (!disposed && origins().includes(e.origin)) venster.parent.postMessage(message, e.origin);
      };
      if (disposed || !origins().includes(e.origin)) return;
      try {
        if (o.type === 'laad') {
          const bytes = o.bytes ? new Uint8Array(o.bytes) : null;
          const info = await element.load(bytes || o.src);
          reply(maakAntwoord(o, { info: info || null }));
        } else if (o.type === 'opslaan') {
          const bytes = await element.opslaan();
          reply(maakAntwoord(o, { bytes: bytes.slice().buffer }));
        } else if (o.type === 'zetSchaal') {
          element.setScale(o.schaal ?? null, o.eenheid || 'mm');
          reply(maakAntwoord(o, {}));
        } else if (o.type === 'gaNaarPagina') {
          element.pagina = o.pagina;
          reply(maakAntwoord(o, { pagina: element.pagina }));
        } else if (o.type === 'zetModus') {
          element.setAttribute('mode', o.modus === 'view' ? 'view' : 'edit');
          reply(maakAntwoord(o, {}));
        } else if (o.type === 'zetAnnotaties') {
          element.zetAnnotaties(o.annotaties || []);
          reply(maakAntwoord(o, { aantal: element.annotaties().length }));
        }
      } catch (fout) {
        reply(maakFoutAntwoord(o, 'opdracht', fout.message));
      }
    });
  };
  venster.addEventListener('message', onMessage);
  const dispose = () => {
    disposed = true;
    venster.removeEventListener('message', onMessage);
    for (const [name, listener] of listeners) element.removeEventListener(name, listener);
    bridges.delete(element);
  };
  bridges.set(element, dispose);
  return dispose;
}
