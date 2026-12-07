# PDF paneel integreren in eigen applicaties

Het compacte PDF-paneel kan in een tabblad, zijpaneel of documentenscherm
van meerdere gastapplicaties worden gebruikt. Het is een zelfstandig iframe
met PDF.js. De gastheer levert PDF-bytes en ontvangt bij export nieuwe bytes.
De component schrijft niets naar een server en gebruikt geen lokale opslag.

## Bouwen en hosten

Voer in `open-pdf-studio/` uit:

```sh
npm ci
npm run build:panel
npm run test:panel
```

Serveer de inhoud van `dist-panel/` via HTTP(S), bijvoorbeeld onder `/pdf/`.
`/pdf/panel/index.html` is een werkende voorbeeldgastheer met een PDF-tabblad.
`/pdf/frame/index.html` is de eigenlijke inbedding. Geef de container een
expliciete hoogte. Gebruik de volledige map: brokken en worker worden lui geladen.

## Frameworkonafhankelijke koppeling

```js
import { connectPdfPanel } from '/pdf/panel-client.js';

const pdf = await connectPdfPanel(document.querySelector('#document-paneel'), {
  frameUrl: '/pdf/frame/index.html',
  onChange: () => { /* gastapplicatie kan een dirty-indicator bijwerken */ },
});
await pdf.load(file); // File, Blob, Uint8Array of ArrayBuffer
await pdf.setMode('edit'); // standaard: view
await pdf.setScale('1:100', 'mm');
const result = await pdf.exportPdf(); // Uint8Array
// Laat de gastheer de bytes downloaden of naar zijn eigen opslag sturen.
// Bij het definitief sluiten/unmounten:
pdf.destroy();
```

De client biedt daarnaast `setAnnotations(lijst)` en `goToPage(nummer)`.
`goToPage` bevestigt de ingestelde pagina; het tekenen volgt asynchroon.
Het annotatiemodel is dat van de bestaande web-unit. In de bewerkstand zijn
afstandmeting, notitie en rechthoek beschikbaar; dit is geen volledige editor.
Er is geen redactiegereedschap in dit paneel.

Bij React, Vue of Solid initialiseert de gastheer de koppeling na het mounten
van de container en roept `destroy()` aan bij unmount. Verberg het bestaande
paneel bij een gewone tabwissel om document en annotaties te behouden.
Exporteer zo nodig voordat het paneel definitief wordt vernietigd.

## Origins en fouten

De koppeling accepteert alleen berichten van het eigen iframe op de exacte
frame-origin. Het iframe accepteert alleen de opgegeven host-origin én het
bovenliggende venster. Een eigen frame-origin werkt eveneens. Zorg dat de
CSP van de gastheer `frame-src` voor die origin toestaat en dat de frameserver
het inbedden door de gastheer toestaat (`frame-ancestors`/`X-Frame-Options`).
Wanneer de clientmodule vanaf een andere origin wordt geïmporteerd, moet die
server ook CORS voor modules toestaan; de client kan ook bij de gastheer worden
gehost. Toegang tot de PDF zelf regelt de gastapplicatie voordat zij bytes aanbiedt.

Opdrachten geven promises terug en worden in de brug op volgorde verwerkt.
De standaardtime-out is 120 seconden, instelbaar met `timeoutMs` tot 300 seconden.
Een time-out trekt een al begonnen opdracht niet in. `destroy()` verbreekt de
koppeling, verwijdert het iframe en weigert nog wachtende opdrachten.

## Afbakening en verificatie

`build:panel` weigert MuPDF-, Tauri- en desktop-sleeppluginmodules in de bundel.
De bestaande `build:web-unit` behoudt zijn optionele MuPDF-keuze. DynLex is
geen onderdeel van dit browserpaneel.

`panel-e2e.mjs` controleert de gebouwde bestanden onder een subpad, PDF laden,
annoteren, tabwisselen, een echte PDF-export, clientopruiming en een gastheer
op een andere origin. De test gebruikt een kleine gegenereerde PDF; algemene
pixelpariteit of renderprestaties worden hiermee niet aangetoond.

De aanvullende wijzigingen voor de volledige gehoste editor scheiden de
beelddecoder van desktop en web. Gedeeltelijke pixelredactie van DCT/JPX/JBIG2/
CCITT vereist daar de desktopdecoder; de webbuild weigert die bewerking.
De redactielogica verwijdert vervangen, niet meer gebruikte XObjects en hun
ongebruikte aliassen, inclusief de geteste pagina-overerving. Gedeeld gebruik
op een ongewijzigde pagina blijft behouden. Niet-bewezen resource-overerving
in behouden Forms, Type3-fonts, tiling patterns of soft masks wordt geweigerd.
Deze controles zijn geen volledige audit van alle manieren waarop een PDF
verborgen informatie kan bewaren.
