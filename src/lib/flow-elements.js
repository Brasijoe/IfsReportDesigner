// Bausteine für Flow-Designer-Daten (Event-Liste). Form exakt wie im Flow-Export bzw. in
// NovacuraBuddy lib/classic-migration/flow-elements/flowElements.js (live erprobt).
//
//   const f = createFlowBuilder({ userId });
//   const start = f.start({ params: '{ a: text }' });
//   const s1 = f.script('Label', 'var', 'return 1;', { connector, after: start });
//   f.end({ after: s1 });
//   f.toDesigner()  →  { assets, data, parameterTypeExpression, … }

export function createFlowBuilder({ userId, deterministic = false } = {}) {
  let counter = 0;
  const id = () => (deterministic ? `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, '0')}` : crypto.randomUUID());
  const attribution = () => ({ userId, timestamp: new Date().toISOString() });
  const data = [];
  const assets = [];
  let x = 0;
  const nextLoc = (loc) => {
    if (loc) return loc;
    const l = { x, y: 0 };
    x += 300;
    return l;
  };

  const arrow = (fromStep, toStep, arrowId) => {
    data.push({ type: 'arrow-created', id: arrowId || id(), arrowKind: 'sequence', fromStep, toStep, joints: [], attachment: null });
  };
  const add = (step, after) => {
    data.push(step);
    if (after) arrow(after, step.id);
    return step.id;
  };

  return {
    data,
    assets,
    id,
    arrow,
    start({ params, location } = {}) {
      const configuration = params ? { type: 'start-step-configuration', startConfiguration: { type: 'params', expression: params }, attribution: attribution() } : null;
      return add({ type: 'step-created', id: id(), stepType: 'start', location: nextLoc(location), label: '', configuration });
    },
    end({ after, location } = {}) {
      return add({ type: 'step-created', id: id(), stepType: 'end', location: nextLoc(location), label: '', configuration: null }, after);
    },
    script(label, targetVariableName, script, { connector = null, loadingMessage = '', after, location } = {}) {
      return add({
        type: 'step-created', id: id(), stepType: 'script', location: nextLoc(location), label,
        configuration: { type: 'script-step-configuration', targetVariableName, script, connector: connector ? { id: connector.id, name: connector.name, type: connector.type } : null, loadingMessage, attribution: attribution() }
      }, after);
    },
    assignment(label, assignments, { after, location } = {}) {
      return add({
        type: 'step-created', id: id(), stepType: 'assignment', location: nextLoc(location), label,
        configuration: { type: 'assignment-step-configuration', assignments, attribution: attribution() }
      }, after);
    },
    /** User-Step; buttons: [{ label, to }]. Pfeile werden mit den Buttons verbunden. */
    user(label, controls, { after, buttons = [], location } = {}) {
      const stepId = id();
      const btns = buttons.map((b, i) => ({ id: id(), arrowId: id(), label: b.label, isPrimary: i === 0, isAlwaysEnabled: false, availableIf: '', to: b.to }));
      add({
        type: 'step-created', id: stepId, stepType: 'user', location: nextLoc(location), label,
        configuration: {
          type: 'user-step-configuration', controls, controlPositions: controls.map((_, i) => [i]),
          allowReloading: false, isPinned: false, pinnedColorIndex: 0, pinnedIconString: null, preventGoingBack: false,
          allowDependencies: false, autoForwardEnabled: false, autoForwardDelay: 'instant', autoForwardCondition: '',
          buttons: btns.map(({ to, ...b }) => b), attribution: attribution()
        }
      }, after);
      return { stepId, connect: () => btns.forEach((b) => b.to && arrow(stepId, b.to, b.arrowId)), buttons: btns };
    },
    /** Lesende Dateiliste (Variable mit [{ filename, data }]). */
    fileGallery(label, sourceVariable) {
      return {
        type: 'file-gallery', targetVariableName: `${sourceVariable}Gallery`, label, source: { type: 'variable', path: sourceVariable },
        groupByMember: '', showAutomatically: false, mode: 'none', imageSize: 'originalSize', allowedUploadFileSuffixes: null,
        mergeBehavior: 'keepMyChanges', id: id(), hideIfExpr: ''
      };
    },
    /** Entscheidung; routes: [{ label, expression, to }] (to später setzbar). */
    decision(label, routes, { after, location } = {}) {
      const rs = routes.map((r) => ({ label: r.label, arrowId: id(), conditions: [{ type: 'expression', expression: r.expression }], relation: 'all', to: r.to }));
      const stepId = add({
        type: 'step-created', id: id(), stepType: 'decision', location: nextLoc(location), label,
        configuration: { type: 'decision-step-configuration', routes: rs.map(({ to, ...r }) => r), attribution: attribution() }
      }, after);
      return { stepId, routes: rs, connect: () => rs.forEach((r) => r.to && arrow(stepId, r.to, r.arrowId)) };
    },
    module(name, assetId, headVersionId) {
      data.push({ type: 'module-added', name, moduleId: assetId });
      assets.push({ assetId, assetVersion: headVersionId, usedIndirectly: false, offeredParameterType: 'any', requiredResultType: 'any' });
    },
    annotation(text, location, size = { width: 400, height: 160 }) {
      data.push({ type: 'annotation-created', id: id(), text, location, size, color: 'grey' });
    },
    toDesigner({ parameterTypeExpression = '{}', resultTypeExpression = '{}' } = {}) {
      return { assets, data, parameterTypeExpression, resultTypeExpression, isInbox: false, hasSuitcase: false, architecture: 'sequential' };
    }
  };
}

// Text als FlowScript-Ausdruck. Live geprüft (2026-12-03): Auch in @"…" werden { } als Ausdruck gelesen,
// und für " gibt es kein Escape. Darum: normale "…"-Strings, und { } " \ sowie Zeilenumbrüche per chr(n).
// In HTML-Tags werden Attribute vorher auf ' umgestellt (spart chr(34)).
const SPECIAL = { '{': 123, '}': 125, '"': 34, '\\': 92, '\n': 10, '\r': 13, '\t': 9 };
export const verbatim = (s) => {
  const t = String(s).replace(/<[^<>]+>/g, (tag) => tag.replace(/(\s[\w:.-]+)="([^"']*)"/g, "$1='$2'"));
  const out = [];
  let buf = '';
  for (const ch of t) {
    if (SPECIAL[ch] !== undefined) {
      if (buf) out.push('"' + buf + '"');
      buf = '';
      out.push(`chr(${SPECIAL[ch]})`);
    } else buf += ch;
  }
  if (buf || !out.length) out.push('"' + buf + '"');
  // lange Ketten in Zeilen zu je 20 Teilen umbrechen (lesbarer im Flow-Designer)
  const lines = [];
  for (let i = 0; i < out.length; i += 20) lines.push(out.slice(i, i + 20).join(' & '));
  return lines.join(' &\r\n    ');
};
