// Grobe Syntaxprüfung für erzeugten FlowScript-Code (ohne Flow-Compiler): Strings, Kommentare,
// Klammern. Fängt Fehler des Generators ab, bevor Code nach Flow geht.
export function lintFlowScript(code, { allowTemplates = false } = {}) {
  const errors = [];
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let line = 1;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\n') { line++; continue; }
    if (ch === '/' && code[i + 1] === '/') { while (i < code.length && code[i] !== '\n') i++; i--; continue; }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end < 0) { errors.push(`Zeile ${line}: Kommentar nicht geschlossen`); break; }
      line += (code.slice(i, end).match(/\n/g) || []).length;
      i = end + 1;
      continue;
    }
    if (ch === '@' && code[i + 1] === '"') {
      let j = i + 2;
      for (;;) {
        if (j >= code.length) { errors.push(`Zeile ${line}: Verbatim-String nicht geschlossen`); return errors; }
        if (code[j] === '"') {
          if (code[j + 1] === '"') errors.push(`Zeile ${line}: "" im Verbatim-String (FlowScript kennt kein Escape)`);
          if (/[{}]/.test(code.slice(i + 2, j))) errors.push(`Zeile ${line}: { } im Verbatim-String (Flow liest sie als Ausdruck)`);
          break;
        }
        j++;
      }
      line += (code.slice(i, j).match(/\n/g) || []).length;
      i = j;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const j = code.indexOf(ch, i + 1);
      const nl = code.indexOf('\n', i + 1);
      if (j < 0 || (nl >= 0 && nl < j)) { errors.push(`Zeile ${line}: String ${ch} nicht geschlossen`); return errors; }
      if (ch === '"' && /\\/.test(code.slice(i + 1, j))) errors.push(`Zeile ${line}: Backslash im String`);
      if (/[{}]/.test(code.slice(i + 1, j))) errors.push(`Zeile ${line}: { } im String (Flow liest sie als Ausdruck)`);
      i = j;
      continue;
    }
    if (ch === '`') {
      if (!allowTemplates) errors.push(`Zeile ${line}: Template-Literal`);
      const j = code.indexOf('`', i + 1);
      if (j < 0) { errors.push(`Zeile ${line}: Template-Literal nicht geschlossen`); return errors; }
      i = j;
      continue;
    }
    if ('([{'.includes(ch)) stack.push({ ch, line });
    else if (')]}'.includes(ch)) {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) { errors.push(`Zeile ${line}: "${ch}" passt nicht${top ? ` zu "${top.ch}" aus Zeile ${top.line}` : ''}`); return errors; }
    }
  }
  for (const s of stack) errors.push(`Zeile ${s.line}: "${s.ch}" nicht geschlossen`);
  return errors;
}
