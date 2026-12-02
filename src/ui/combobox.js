// Durchsuchbare Auswahl. Quelle ist entweder eine feste Liste oder eine async Suchfunktion.
// items: [{ value, label, sub? }]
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
    current.forEach((it, idx) => {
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
    const q = input.value;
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
