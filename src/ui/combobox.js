// Durchsuchbare Auswahl. Quelle ist entweder eine feste Liste oder eine async Suchfunktion.
// items: [{ value, label, sub?, group? }] – mit group erscheinen Zwischenüberschriften
export function createCombobox(host, { placeholder = 'Suchen …', search, items = [], onSelect, debounceMs = 250, emptyText = 'Keine Treffer' } = {}) {
  host.classList.add('combo');
  host.innerHTML = '';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  const list = document.createElement('ul');
  list.className = 'combo-list';
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  host.append(input, list);

  let current = items;
  let selected = null;
  let active = -1;
  let timer = null;
  let seq = 0;

  const filterLocal = (q) => {
    const s = q.trim().toLowerCase();
    return !s ? items : items.filter((i) => (i.label + ' ' + (i.sub || '') + ' ' + i.value).toLowerCase().includes(s));
  };

  function render(info) {
    list.innerHTML = '';
    if (info) {
      const li = document.createElement('li');
      li.className = 'combo-empty';
      li.textContent = info;
      list.appendChild(li);
    }
    let group = null;
    current.forEach((it, idx) => {
      if (it.group && it.group !== group) {
        group = it.group;
        const gh = document.createElement('li');
        gh.className = 'combo-group';
        gh.textContent = group;
        list.appendChild(gh);
      }
      const li = document.createElement('li');
      li.className = 'combo-option' + (idx === active ? ' is-active' : '') + (selected && selected.value === it.value ? ' is-selected' : '');
      li.setAttribute('role', 'option');
      const main = document.createElement('span');
      main.textContent = it.label;
      li.appendChild(main);
      if (it.sub) {
        const sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = it.sub;
        li.appendChild(sub);
      }
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        choose(it);
      });
      list.appendChild(li);
    });
    if (!current.length && !info) {
      const li = document.createElement('li');
      li.className = 'combo-empty';
      li.textContent = emptyText;
      list.appendChild(li);
    }
  }

  function open() {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  }

  async function refresh() {
    // Steht noch die gewählte Bezeichnung im Feld, alle Einträge zeigen (erst Tippen filtert)
    const q = selected && input.value === selected.label ? '' : input.value;
    if (!search) {
      current = filterLocal(q);
      render();
      return;
    }
    const my = ++seq;
    render('Suche …');
    try {
      const res = await search(q);
      if (my !== seq) return;
      current = res.items;
      render(res.info);
    } catch (e) {
      if (my !== seq) return;
      current = [];
      render('Fehler: ' + e.message);
    }
  }

  function choose(it) {
    selected = it;
    input.value = it.label;
    close();
    if (onSelect) onSelect(it);
  }

  input.addEventListener('focus', () => {
    open();
    if (selected) input.select();
    refresh();
  });
  input.addEventListener('input', () => {
    open();
    active = -1;
    clearTimeout(timer);
    timer = setTimeout(refresh, search ? debounceMs : 0);
  });
  input.addEventListener('blur', () => setTimeout(() => {
    close();
    if (selected) input.value = selected.label;
  }, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { active = Math.min(current.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0 && current[active]) { choose(current[active]); e.preventDefault(); }
    else if (e.key === 'Escape') close();
  });

  return {
    input,
    setItems(next) { items = next; current = next; if (!list.hidden) render(); },
    setValue(it) { selected = it; input.value = it ? it.label : ''; },
    get value() { return selected; },
    focus() { input.focus(); }
  };
}

const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

/**
 * Macht aus einem <select> eine Auswahl mit Sofort-Filter. Das <select> bleibt (unsichtbar) die Quelle:
 * Code liest/setzt weiter .value, Optionen dürfen sich ändern, Auswahl löst 'change' am <select> aus.
 */
export function enhanceSelect(sel) {
  if (!sel || sel.dataset.rdCombo || sel.multiple || sel.dataset.noCombo !== undefined || (sel.hidden && !sel.closest('[data-combo]'))) return null;
  sel.dataset.rdCombo = '1';
  const host = document.createElement('span');
  host.className = 'combo-select';
  sel.after(host);
  sel.classList.add('rd-native');
  sel.tabIndex = -1;
  const itemsOf = () => Array.from(sel.options).filter((o) => !o.hidden).map((o) => ({ value: o.value, label: o.textContent.trim() || o.value, disabled: o.disabled }));
  const combo = createCombobox(host, {
    placeholder: 'Tippen zum Filtern …',
    items: itemsOf().filter((i) => !i.disabled),
    onSelect: (it) => {
      VALUE.set.call(sel, it.value);
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  const lab = sel.id && document.querySelector(`label[for="${sel.id}"]`);
  const label = sel.getAttribute('aria-label') || (lab ? Array.from(lab.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() : '');
  if (label) combo.input.setAttribute('aria-label', label);
  const sync = () => {
    combo.setItems(itemsOf().filter((i) => !i.disabled));
    const o = sel.options[INDEX.get.call(sel)];
    combo.setValue(o ? { value: o.value, label: o.textContent.trim() || o.value } : null);
    combo.input.disabled = sel.disabled;
    host.hidden = sel.hidden;
  };
  Object.defineProperty(sel, 'value', { configurable: true, get() { return VALUE.get.call(this); }, set(v) { VALUE.set.call(this, v); sync(); } });
  Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return INDEX.get.call(this); }, set(v) { INDEX.set.call(this, v); sync(); } });
  sel.addEventListener('change', sync);
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'selected'] });
  sync();
  return combo;
}

/** Alle <select> im Bereich (auch später eingefügte) mit Sofort-Filter versehen. */
export function autoEnhanceSelects(root = document.body) {
  root.querySelectorAll('select').forEach(enhanceSelect);
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'SELECT') enhanceSelect(n);
        else n.querySelectorAll && n.querySelectorAll('select').forEach(enhanceSelect);
      }
    }
  }).observe(root, { childList: true, subtree: true });
}

/** Info-Tipp-Element: (i) mit Erklärtext. */
export function infoTip(text, { right = false } = {}) {
  const s = document.createElement('span');
  s.className = 'info-tip' + (right ? ' right' : '');
  s.tabIndex = 0;
  const t = document.createElement('span');
  t.className = 'tip';
  t.textContent = text;
  s.appendChild(t);
  return s;
}
