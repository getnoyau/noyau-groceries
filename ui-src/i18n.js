// French is the source language, as in Noyau: the French text is the key, a missing key falls back to French.
import TABLES from "./translations.json";

const LOCALES = { fr: "fr-FR", en: "en-US", es: "es-ES", de: "de-DE" };
let language = "fr";

export const setLanguage = (value) => { const id = String(value || "fr").slice(0, 2).toLowerCase(); language = LOCALES[id] ? id : "en"; };
export const locale = () => LOCALES[language];

export function t(text, ...values) {
  const table = TABLES[language];
  const base = table && Object.hasOwn(table, text) ? table[text] : text;
  return values.length ? base.replace(/\{(\d+)\}/g, (_match, index) => String(values[index] ?? "")) : base;
}

// French keeps the singular for 0 and 1; English, Spanish and German only for 1.
export const isSingular = (count) => (language === "fr" ? Math.abs(Number(count)) < 2 : Number(count) === 1);
export const tPlural = (count, one, many) => t(isSingular(count) ? one : many);
// The count is {0}, further values {1}, {2}…
export const tCount = (count, one, many, ...values) => t(isSingular(count) ? one : many, count, ...values);
