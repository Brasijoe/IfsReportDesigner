// Übersetzungen für eigene Texte im Design (feste Texte, die nicht aus IFS-Beschriftungen kommen).
// Am Text-Element: translations: { de: 'Lieferhinweis', fr: 'Note de livraison' } (Schlüssel = IFS-Sprachcode).
// Gezeigt wird die Übersetzung zur Sprache des Reports (Gateway-Parameter language bzw. Sprache der
// Beschriftungen im Designer); ohne Treffer der Grundtext (value).

/** Sprachcodes für die Auswahl (IFS-Sprachcodes, gängigste zuerst). */
export const LANGUAGE_CODES = [
  ['en', 'English'], ['de', 'Deutsch'], ['sv', 'Svenska'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'],
  ['nl', 'Nederlands'], ['da', 'Dansk'], ['no', 'Norsk'], ['fi', 'Suomi'], ['pl', 'Polski'], ['cs', 'Čeština'],
  ['sk', 'Slovenčina'], ['hu', 'Magyar'], ['ro', 'Română'], ['pt', 'Português'], ['pt-BR', 'Português (Brasil)'],
  ['ru', 'Русский'], ['uk', 'Українська'], ['tr', 'Türkçe'], ['el', 'Ελληνικά'], ['bg', 'Български'], ['hr', 'Hrvatski'],
  ['sl', 'Slovenščina'], ['sr', 'Srpski'], ['et', 'Eesti'], ['lv', 'Latviešu'], ['lt', 'Lietuvių'], ['is', 'Íslenska'],
  ['ja', '日本語'], ['zh', '中文 (简体)'], ['zh-TW', '中文 (繁體)'], ['ko', '한국어'], ['th', 'ไทย'], ['vi', 'Tiếng Việt'],
  ['id', 'Bahasa Indonesia'], ['ms', 'Bahasa Melayu'], ['hi', 'हिन्दी'], ['ar', 'العربية'], ['he', 'עברית'], ['fa', 'فارسی']
];

export const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const norm = (c) => String(c || '').trim().toLowerCase();

/** Übersetzung zur Sprache: genau, sonst gleiche Grundsprache (de-AT → de, de → de-CH). null = keine. */
export function pickTranslation(tr, lang) {
  if (!tr || !lang) return null;
  const l = norm(lang);
  const keys = Object.keys(tr);
  const exact = keys.find((k) => norm(k) === l);
  if (exact !== undefined) return tr[exact];
  const base = l.split('-')[0];
  const near = keys.find((k) => norm(k).split('-')[0] === base);
  return near !== undefined ? tr[near] : null;
}
