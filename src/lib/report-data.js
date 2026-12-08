// Layout-Auswahl und Daten holen, gemeinsam für Side Panel und Designer. Generisch für jeden Report.

/** Externes Layout (External Reports Gateway, .irg): das Ziel, für das wir Designs bauen. */
export const isExternalLayout = (l) => !!l && (/extern|gateway/i.test(l.LayoutType || '') || /\.irg$/i.test(l.LayoutName || ''));
// Externe Layouts dürfen auch auf .rdl enden (z. B. „…Flow.rdl“): sie zählen nie als .rdl-Vorlage.
export const isRdlLayout = (l) => !!l && !isExternalLayout(l) && /\.rdl$/i.test(l.LayoutName || '');

/** Gruppenname für die Layout-Auswahl. */
export function layoutGroup(l) {
  if (isExternalLayout(l)) return 'Externe Layouts (Gateway)';
  if (isRdlLayout(l)) return 'Report Designer (.rdl)';
  return l.LayoutType || 'Sonstige';
}

const rank = (l) => (isExternalLayout(l) ? 0 : isRdlLayout(l) ? 1 : 2);

/** Externe zuerst, dann .rdl, dann der Rest (je Gruppe nach Typ und Name). */
export function sortLayouts(layouts) {
  return [...layouts].sort((a, b) => rank(a) - rank(b) || String(layoutGroup(a)).localeCompare(layoutGroup(b)) || String(a.LayoutName).localeCompare(b.LayoutName));
}

/**
 * Das .rdl-Layout, das als Vorlage (Import) und für den Druck auf NO_PRINTOUT dient.
 * Ist das gewählte Layout selbst ein .rdl, dann dieses; sonst das Kern-.rdl des Reports.
 */
export function sourceLayoutFor(chosen, layouts) {
  if (isRdlLayout(chosen)) return chosen.LayoutName;
  const rdl = layouts.filter(isRdlLayout);
  const pick = rdl.find((l) => l.IsCoreLayout !== false && !/inactive/i.test(l.Status || '')) || rdl[0];
  return pick ? pick.LayoutName : null;
}

/**
 * Layout für den Druck auf NO_PRINTOUT. Nie ein externes Layout: das würde den Gateway-Aufruf auslösen.
 * null = nicht drucken (nur Daten-XML ohne Beschriftungen und ohne IFS-PDF).
 */
export function printLayoutFor(job) {
  if (job.sourceLayout) return job.sourceLayout;
  if (job.layoutName && !job.layoutExternal && !/extern|gateway/i.test(job.layoutType || '') && !/\.irg$/i.test(job.layoutName)) return job.layoutName;
  return null;
}

/**
 * Holt die Daten zu einem Archiv-Eintrag. Mit withPdf: Druck auf NO_PRINTOUT, danach volles XML
 * (mit Beschriftungen) und das IFS-PDF im Archiv. Sonst nur das Daten-XML.
 */
export async function fetchReportData(api, { resultKey, printLayout, langCode = 'en', numberFormatting = 'en-US', withPdf = true, onStep = () => {} }) {
  const out = { resultKey, xmlKind: 'none', hasPdf: false };
  if (withPdf && printLayout) {
    const jobRec = await api.printToNoPrintout({ resultKey, layoutName: printLayout, langCode, numberFormatting, onStep });
    out.printJobId = jobRec.PrintJobId;
    onStep(`Volles XML mit Beschriftungen holen (Druckauftrag ${jobRec.PrintJobId})`);
    try {
      out.xml = await api.getFullXml(jobRec.PrintJobId);
      out.xmlKind = 'full';
    } catch (e) {
      onStep(`Volles XML nicht verfügbar (${e.message}), hole Daten-XML ohne Beschriftungen`);
      out.xml = await api.getXml(resultKey);
      out.xmlKind = 'data';
    }
    out.hasPdf = true;
  } else {
    onStep('Daten-XML aus dem Archiv holen');
    out.xml = await api.getXml(resultKey);
    out.xmlKind = 'data';
  }
  return out;
}
