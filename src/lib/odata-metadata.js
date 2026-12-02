// Liest aus dem $metadata (CSDL) einer Report-Projection, wie man den Report bestellt und
// welche Parameter er hat. Generisch: nichts hier kennt einen bestimmten Report.
//
// Befund 26R1 (CustomerOrderConfRep.svc): EntitySet VirtualOrderReports, EntityType
// VirtualOrderReport, gebundene Action VirtualOrderReport_OrderReport → ReportResult{ResultKey},
// Parameter = Properties "Param<Name>" (Parameter1..30 sind generische Reservefelder).

const EDM = 'http://docs.oasis-open.org/odata/ns/edm';

const byTag = (root, tag) => Array.from(root.getElementsByTagNameNS(EDM, tag).length ? root.getElementsByTagNameNS(EDM, tag) : root.getElementsByTagName(tag));

/** "ParamOrderNo" → "Order No", "ParamCustomerNo" → "Customer No". */
export function paramLabel(name) {
  return String(name)
    .replace(/^Param/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
}

export function isReportParam(name) {
  return /^Param[A-Z]/.test(name) && !/^Parameter\d+$/.test(name);
}

export function parseReportMetadata(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('$metadata ist kein gültiges XML.');
  const schema = byTag(doc, 'Schema').find((s) => byTag(s, 'EntityType').length) || byTag(doc, 'Schema')[0];
  if (!schema) throw new Error('$metadata ohne Schema.');
  const ns = schema.getAttribute('Namespace');
  const strip = (t) => String(t || '').replace(/^Collection\((.*)\)$/, '$1').split('.').pop();

  const actions = byTag(doc, 'Action');
  const order = actions.find((a) => a.getAttribute('IsBound') === 'true' && /_OrderReport$/.test(a.getAttribute('Name')));
  if (!order) throw new Error('Keine "…_OrderReport"-Action im $metadata gefunden. Ist das die Projection eines Reports?');
  const firstParam = byTag(order, 'Parameter')[0];
  const typeName = strip(firstParam && firstParam.getAttribute('Type'));
  const entityType = byTag(doc, 'EntityType').find((e) => e.getAttribute('Name') === typeName);
  if (!entityType) throw new Error(`EntityType ${typeName} fehlt im $metadata.`);
  const entitySet = byTag(doc, 'EntitySet').find((s) => strip(s.getAttribute('EntityType')) === typeName && !/^Reference_/.test(s.getAttribute('Name')));
  if (!entitySet) throw new Error(`Kein EntitySet für ${typeName} gefunden.`);

  const enums = {};
  for (const et of byTag(doc, 'EnumType')) enums[et.getAttribute('Name')] = byTag(et, 'Member').map((m) => m.getAttribute('Name'));

  const props = byTag(entityType, 'Property').map((p) => ({
    name: p.getAttribute('Name'),
    type: p.getAttribute('Type'),
    maxLength: p.getAttribute('MaxLength') ? Number(p.getAttribute('MaxLength')) : null,
    nullable: p.getAttribute('Nullable') !== 'false'
  }));
  const params = props.filter((p) => isReportParam(p.name)).map((p) => {
    const t = strip(p.type);
    const label = byTag(entityType, 'Property').find((x) => x.getAttribute('Name') === p.name);
    const ann = label && Array.from(label.children).find((a) => /Label|Description/.test(a.getAttribute('Term') || ''));
    return {
      ...p,
      label: (ann && (ann.getAttribute('String') || ann.textContent)) || paramLabel(p.name),
      enumMembers: enums[t] || null,
      edmType: p.type.startsWith('Edm.') ? p.type : 'Edm.String'
    };
  });

  const defaultFn = byTag(doc, 'Function').find((f) => f.getAttribute('IsBound') === 'true' && f.getAttribute('Name') === `${typeName}_Default`);
  return {
    namespace: ns,
    entitySet: entitySet.getAttribute('Name'),
    entityType: typeName,
    orderAction: `${ns}.${order.getAttribute('Name')}`,
    defaultFunction: defaultFn ? `${ns}.${defaultFn.getAttribute('Name')}` : null,
    defaultTakesCompany: !!(defaultFn && byTag(defaultFn, 'Parameter').some((x) => x.getAttribute('Name') === 'GlobalCompanyId')),
    hasProperty: (name) => props.some((p) => p.name === name),
    propertyNames: props.map((p) => p.name),
    params
  };
}
