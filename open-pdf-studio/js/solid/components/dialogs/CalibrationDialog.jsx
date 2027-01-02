import { createSignal, onMount, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog, openDialog } from '../../stores/dialogStore.js';
import { startScaleMeasureFlow } from '../../../tools/tools/scale-measure-tool.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { formatPageSize } from '../../stores/doc-info-format.js';
import { savePreferences } from '../../../core/preferences.js';
import { recalculateAllMeasurements, saveDocumentScale } from '../../../annotations/measurement.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { cloneAnnotation } from '../../../annotations/factory.js';
import { zetPaginaSchalen, zetSchaalOpPaginasEnGebieden, applyDocumentScaleToAllPages } from '../../../pdf/pagina-schalen-app.js';
import { calibrationRatio, schaalUitKalibratie } from '../../../annotations/kalibratie-schaal.js';
import { findScaleInText } from '../../../annotations/document-scale.js';
import { leesLengte, isImperialeLengte, VOET_INCH_VOORBEELD } from '../../../core/voet-inch.js';
import { documentSchaalOpPagina, geldigeUserUnit, userUnitVanPagina } from '../../../annotations/scale-region-scale.js';
import { IMPERIAL_SCALE_PRESETS, isImperialScalePreset, scaleSelectOptions, scaleDisplayLabel } from '../../../annotations/scale-presets.js';
import { schaalTekstVoorPpu } from '../../../annotations/schaalcontrole.js';
import { standaardenVoorStelsel } from '../../../annotations/eenhedenstelsel.js';
import {
  recordBulkModify,
  recordMeasureScale,
  beginUndoTransaction,
  endUndoTransaction,
} from '../../../core/undo-manager.js';

/**
 * Auto-detect scale from the PDF title block (onderhoek).
 * Reads the text in the bottom-right area of the page first, then the whole
 * page, with the same rules as the detection on load (findScaleInText):
 * "1:100", "SCHAAL 1:50" and imperial `1/8" = 1'-0"` (#999).
 * @returns {Promise<{ratio:number, unit?:string, scaleText:string}|null>}
 */
async function detectScaleFromTitleBlock() {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return null;

  const page = await doc.pdfDoc.getPage(doc.currentPage);
  const vp = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  // Title block is typically in the bottom-right quadrant.
  // We search the right 50% and bottom 40% of the page.
  const regionLeft = vp.width * 0.5;
  const regionTop = vp.height * 0.6;
  const t = vp.transform;
  const inTitleBlock = textContent.items.filter((item) => {
    if (!item.str || item.str.trim().length === 0 || !item.transform) return false;
    // item.transform = [scaleX, skewY, skewX, scaleY, translateX, translateY]
    const tx = item.transform[4];
    const ty = item.transform[5];
    const vx = t[0] * tx + t[2] * ty + t[4];
    const vy = t[1] * tx + t[3] * ty + t[5];
    return vx >= regionLeft && vy >= regionTop;
  });

  // If no results in title block region, try the entire page as fallback
  return findScaleInText(inTitleBlock) || findScaleInText(textContent.items);
}

export default function CalibrationDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');

  const target = getActiveDocument();
  const pdf = target?.pdfDoc;
  const page = target?.currentPage;
  const effective = documentSchaalOpPagina(target, page);
  const [scope, setScope] = createSignal(props.data?.restore?.scope || (effective?.page ? 'page' : 'document'));
  const stillCurrent = () => target && getActiveDocument() === target && target.pdfDoc === pdf && target.currentPage === page;

  // Method tab: 'reference' or 'ratio'
  const [method, setMethod] = createSignal('reference');
  const [overridePdfScale, setOverridePdfScale] = createSignal(getActiveDocument()?.measureScale?.overridePdfScale === true);

  // Zonder schaal op het document volgen de eenheid en de standaardschaal de
  // voorkeur Eenheden (#1158): imperiaal opent in voet met 1/4" = 1'-0".
  const standaard = standaardenVoorStelsel();

  // Method 1: Reference line
  const [distance, setDistance] = createSignal(1);
  const [unit, setUnit] = createSignal(standaard.lengteEenheid);
  const [pixels, setPixels] = createSignal(72);

  // Standaardschalen van het gekozen stelsel (#996); de schaal van het
  // document blijft erin staan, ook als die uit het andere stelsel komt.
  const ratioOptions = scaleSelectOptions(undefined, { current: effective?.scaleRatio });
  const inLijst = (ratio) => ratioOptions.some(o => o.value === ratio);

  // Method 2: Scale ratio
  const beginSchaal = inLijst(standaard.schaal) ? standaard.schaal
    : (inLijst('1:100') ? '1:100' : (ratioOptions[0]?.value || 'custom'));
  const [scalePreset, setScalePreset] = createSignal(beginSchaal);
  const [customScale, setCustomScale] = createSignal(100);
  const [ratioUnit, setRatioUnit] = createSignal(isImperialScalePreset(beginSchaal) ? 'ft' : standaard.lengteEenheid);
  const [pageSizeText, setPageSizeText] = createSignal('');
  const [detecting, setDetecting] = createSignal(false);
  const [detectResult, setDetectResult] = createSignal(null); // null | 'found' | 'notfound'
  // /UserUnit van de pagina: 1:N wordt daarmee pagina-eenheden (#884).
  const [userUnit, setUserUnit] = createSignal(
    userUnitVanPagina(getActiveDocument(), getActiveDocument()?.currentPage));

  // De schaal die nu geldt, zoals de gebruiker hem leest: imperiaal als
  // 1/8" = 1'-0" (1:96), metrisch als 1:100 (#1000).
  const currentScale = (() => {
    const ms = effective;
    if (!(ms?.pixelsPerUnit > 0)) return '';
    const ratio = typeof ms.scaleRatio === 'string' && ms.scaleRatio
      ? ms.scaleRatio
      : schaalTekstVoorPpu(ms.pixelsPerUnit, ms.unit || 'mm');
    return ratio ? scaleDisplayLabel(ratio, ms.unit) : '';
  })();
  // Een eigen verhouding in voet/inch ook in inch-notatie: 1:300 is 1" = 25'-0".
  const customNotation = () => {
    const ratio = `1:${customScale()}`;
    const label = scaleDisplayLabel(ratio, ratioUnit(), { withRatio: false });
    return label && label !== ratio ? label : '';
  };

  function tekenReferentielijn() {
    const restore = { scope: scope(), unit: unit(), distance: distance(), overridePdfScale: overridePdfScale() };
    const huidig = Number(pixels()) || null;
    closeDialog('calibration');
    startScaleMeasureFlow({
      onDone: (afstand) => openDialog('calibration', { referencePixelLength: afstand, restore }),
      onCancel: () => openDialog('calibration', { referencePixelLength: huidig, restore }),
    });
  }

  onMount(async () => {
    // Pre-fill pixels from reference line if provided
    const refPx = props.data?.referencePixelLength;
    if (refPx && refPx > 0) {
      setPixels(Math.round(refPx * 100) / 100);
      setMethod('reference');
    }
    // Terug van "Lijn tekenen" (#1090): de keuzes van voor het tekenen.
    const terug = props.data?.restore;

    // Start from the scale the sheet actually uses.
    const ms = effective;
    if (ms) {
      setUnit(ms.unit || 'mm');
      setRatioUnit(ms.unit || 'mm');
      if (!refPx && (ms.page || ms.method === 'ratio' || ms.method === 'auto-detect') && typeof ms.scaleRatio === 'string' && ms.scaleRatio) {
        setMethod('ratio');
        setScalePreset(inLijst(ms.scaleRatio) ? ms.scaleRatio : 'custom');
        if (!inLijst(ms.scaleRatio)) {
          const parts = ms.scaleRatio.split(':');
          setCustomScale(Number(parts[1]) || 100);
        }
      }
    }

    if (terug) {
      setOverridePdfScale(terug.overridePdfScale === true);
      if (terug.unit) setUnit(terug.unit);
      if (terug.distance != null) setDistance(terug.distance);
      setMethod('reference');
    }

    // Detect PDF page size
    try {
      const calDoc = getActiveDocument();
      if (calDoc?.pdfDoc) {
        const page = await calDoc.pdfDoc.getPage(calDoc.currentPage);
        setUserUnit(geldigeUserUnit(page.userUnit));
        // De viewport van PDF.js rekent /UserUnit mee: de echte papiermaat.
        const vp = page.getViewport({ scale: 1 });
        // In het gekozen eenhedenstelsel, net als in het eigenschappenpaneel (#1121).
        setPageSizeText(formatPageSize(vp.width, vp.height, state.preferences?.scaleUnitSystem));
      }
    } catch { /* ignore */ }
  });

  const cancel = () => closeDialog('calibration');

  function getScaleDenominator() {
    const preset = scalePreset();
    if (preset === 'custom') return customScale();
    const parts = preset.split(':');
    return Number(parts[1]) || 1;
  }

  async function handleAutoDetect() {
    setDetecting(true);
    setDetectResult(null);
    try {
      const found = await detectScaleFromTitleBlock();
      if (found) {
        const denominator = found.ratio;
        const ratio = `1:${denominator}`;
        // Imperiaal in voet/inch (#999); een metrische schaal in mm.
        if (found.unit) setRatioUnit(found.unit);
        else if (ratioUnit() === 'ft' || ratioUnit() === 'in') setRatioUnit('mm');
        if (inLijst(ratio)) {
          setScalePreset(ratio);
        } else {
          setScalePreset('custom');
          setCustomScale(denominator);
        }
        setDetectResult('found');
      } else {
        setDetectResult('notfound');
      }
    } catch {
      setDetectResult('notfound');
    } finally {
      setDetecting(false);
    }
  }

  function handleApply() {
    if (!stillCurrent()) return cancel();
    // De omrekening staat in annotations/kalibratie-schaal.js; de
    // schaalverhouding gaat daar via pixelsPerUnitFor, net als het
    // schaalgebied (#553).
    const scaleData = method() === 'reference'
      // Een voet-inchmaat (12'-6 3/8") mag ook (#996).
      ? schaalUitKalibratie({ method: 'reference', distance: leesLengte(String(distance()), unit()), pixels: pixels(), unit: unit() })
      : schaalUitKalibratie({ method: 'ratio', denominator: getScaleDenominator(), unit: ratioUnit(), userUnit: userUnit() });

    if (scaleData) {
      const ratio = calibrationRatio(scaleData, userUnit());
      if (!ratio) return;
      if (scope() === 'page') {
        zetSchaalOpPaginasEnGebieden(target, [page], ratio, scaleData.unit);
        return cancel();
      }
      if (scope() === 'all') scaleData.scaleRatio = ratio;
      if (overridePdfScale()) scaleData.overridePdfScale = true;
      setDocumentScale(scaleData);
    }
    cancel();
  }

  function handleReset() {
    if (!stillCurrent()) return cancel();
    if (scope() === 'page') zetPaginaSchalen(target, [page], null);
    else setDocumentScale(null);
    cancel();
  }

  function setDocumentScale(scaleData) {
    const oldMeasureScale = target.measureScale;
    const measurements = target.annotations.filter(annotation =>
      ['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle'].includes(annotation.type)
    );
    const originals = measurements.map(annotation => cloneAnnotation(annotation));
    beginUndoTransaction();
    try {
      target.measureScale = scaleData;
      recordMeasureScale(oldMeasureScale, target.measureScale);
      // The page scale commands already recalculate affected measurements.
      const changed = scope() === 'all' && (scaleData
        ? applyDocumentScaleToAllPages(target, scaleData.scaleRatio, scaleData.unit)
        : zetPaginaSchalen(target, Object.keys(target.pageScales || {}).map(Number), null));
      if (!changed) recalculateAllMeasurements();
      recordBulkModify(measurements, originals);
    } finally {
      endUndoTransaction();
    }
    saveDocumentScale(target);
  }

  const footer = (
    <>
      <button class="pref-btn" onClick={handleReset}>
        {tCommon('reset')}
      </button>
      <div class="calibration-footer-right">
        <button class="pref-btn pref-btn-secondary" onClick={cancel}>
          {tCommon('cancel')}
        </button>
        <button class="pref-btn pref-btn-primary" onClick={handleApply}>
          {tCommon('apply')}
        </button>
      </div>
    </>
  );

  return (
    <Dialog
      title={t('calibration.title')}
      overlayClass="calibration-overlay"
      dialogClass="calibration-dialog"
      onClose={cancel}
      footer={footer}
    >
      <div class="calibration-row">
        <label for="calibration-scope">{t('resizePages.applyTo')}</label>
        <select id="calibration-scope" class="calibration-select" style={{ flex: 1, 'min-width': 0 }}
          value={scope()} onChange={e => setScope(e.currentTarget.value)}>
          <option value="page">{t('resizePages.currentPage')} ({page})</option>
          <option value="document">{t('calibration.documentDefault')}</option>
          <option value="all">{t('resizePages.allPages')}</option>
        </select>
      </div>
      <Show when={scope() !== 'page' && (overridePdfScale() || Object.values(target?.pdfViewports || {}).some(list => list?.length))}>
        <label class="pref-checkbox-label">
          <input type="checkbox" checked={overridePdfScale()} onChange={e => setOverridePdfScale(e.currentTarget.checked)} />
          {t('calibration.overridePdfScale')}
        </label>
      </Show>
      {/* Method tabs */}
      <div class="calibration-tabs">
        <button
          class={`calibration-tab${method() === 'reference' ? ' active' : ''}`}
          onClick={() => setMethod('reference')}
        >
          {t('calibration.methodReference')}
        </button>
        <button
          class={`calibration-tab${method() === 'ratio' ? ' active' : ''}`}
          onClick={() => setMethod('ratio')}
        >
          {t('calibration.methodRatio')}
        </button>
      </div>

      <Show when={currentScale}>
        <div class="calibration-page-size">{t('calibration.currentScale', { scale: currentScale })}</div>
      </Show>

      {/* Method 1: Reference Line */}
      <Show when={method() === 'reference'}>
        <p class="calibration-help">
          {t('calibration.referenceHelp')}
        </p>
        {/* Een lijn op de tekening tekenen (#1090): twee klikken, Shift houdt
            hem horizontaal of verticaal. Het venster komt daarna terug met de
            gemeten lengte ingevuld. */}
        <div class="calibration-row calibration-row-draw">
          <button type="button" class="pref-btn calibration-draw" disabled={!getActiveDocument()?.pdfDoc}
            onClick={tekenReferentielijn}>{t('calibration.drawLine')}</button>
          <span class="calibration-hint">{t('calibration.drawLineHint')}</span>
        </div>
        <div class="calibration-row">
          <label class="calibration-label">{t('calibration.measuredPixels')}</label>
          <input
            type="text" inputmode="decimal" data-getal
            class="calibration-input"
            min="1"
            step="0.01"
            value={pixels()}
            onInput={(e) => setPixels(e.target.value)}
          />
          <span class="calibration-unit">px</span>
        </div>
        <div class="calibration-row">
          <label class="calibration-label">{t('calibration.knownDistance')}</label>
          {/* Een lengteveld: een getal in de gekozen eenheid, of een
              voet-inchmaat (12'-6 3/8"), ook bij een metrische eenheid
              (#996, #1145). De hint staat erbij als de eenheid imperiaal is. */}
          <input
            type="text" inputmode={isImperialeLengte(unit()) ? 'text' : 'decimal'} data-getal="lengte"
            class="calibration-input"
            min="0.001"
            step="0.01"
            placeholder={isImperialeLengte(unit()) ? VOET_INCH_VOORBEELD : undefined}
            title={isImperialeLengte(unit()) ? t('calibration.feetInchHint') : undefined}
            value={distance()}
            onInput={(e) => setDistance(e.target.value)}
          />
          <select
            class="calibration-select"
            value={unit()}
            onChange={(e) => setUnit(e.target.value)}
          >
            <option value="mm">mm</option>
            <option value="cm">cm</option>
            <option value="m">m</option>
            <option value="in">in</option>
            <option value="ft">ft</option>
          </select>
        </div>
      </Show>

      {/* Method 2: Scale Ratio */}
      <Show when={method() === 'ratio'}>
        <p class="calibration-help">
          {t('calibration.ratioHelp')}
        </p>
        <div class="calibration-row">
          <label class="calibration-label">{t('calibration.scaleRatio')}</label>
          <select
            class="calibration-select calibration-select-wide"
            value={scalePreset()}
            onChange={(e) => {
              const ratio = e.target.value;
              setScalePreset(ratio);
              if (IMPERIAL_SCALE_PRESETS.some(preset => preset.ratio === ratio)) setRatioUnit('ft');
            }}
          >
            {/* Metrisch, imperiaal of beide volgens de voorkeur (#996). */}
            {ratioOptions.map(o => <option value={o.value}>{o.label}</option>)}
            <option value="custom">{t('calibration.customRatio')}</option>
          </select>
          <Show when={scalePreset() === 'custom'}>
            <span class="calibration-label-inline">1:</span>
            <input
              type="text" inputmode="decimal" data-getal
              class="calibration-input calibration-input-narrow"
              min="1"
              value={customScale()}
              onInput={(e) => { const n = parseFloat(e.target.value); setCustomScale(n > 0 ? n : 1); }}
            />
            <Show when={customNotation()}>
              <span class="calibration-unit">{customNotation()}</span>
            </Show>
          </Show>
        </div>
        <div class="calibration-row">
          <label class="calibration-label">{t('calibration.unit')}</label>
          <select
            class="calibration-select"
            value={ratioUnit()}
            onChange={(e) => setRatioUnit(e.target.value)}
          >
            <option value="mm">mm</option>
            <option value="cm">cm</option>
            <option value="m">m</option>
            <option value="in">in</option>
            <option value="ft">ft</option>
          </select>
        </div>
        <Show when={pageSizeText()}>
          <div class="calibration-page-size">
            {t('calibration.pageSize')} {pageSizeText()}
          </div>
        </Show>
        <div class="calibration-detect-section">
          <button
            class="calibration-detect-btn"
            onClick={handleAutoDetect}
            disabled={detecting()}
          >
            {detecting() ? t('calibration.detecting') : t('calibration.autoDetect')}
          </button>
          <Show when={detectResult() === 'found'}>
            <span class="calibration-detect-found">
              {t('calibration.scaleDetected')}
            </span>
          </Show>
          <Show when={detectResult() === 'notfound'}>
            <span class="calibration-detect-notfound">
              {t('calibration.scaleNotFound')}
            </span>
          </Show>
        </div>
      </Show>
    </Dialog>
  );
}
