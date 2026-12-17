// Lightweight localization layer for netui.
// Upstream has no i18n: all UI strings are literals in components. This module
// keeps a Russian dictionary and translates rendered text nodes/attributes at
// runtime, so the whole existing UI becomes Russian without rewriting 130
// components. English remains the default (and tests stay in English).
//
// Three layers, tried in order for every piece of text:
//   1. the exact dictionary (ruDict.ts) for static labels and sentences;
//   2. pattern rules (ruPatterns.ts) for strings built with live values
//      ("Online for 3d 4h", "7 devices connected", "Channel 6: 3 networks");
//   3. unit conversion ("1.5 Mbps" -> "1.5 Мбит/с") as a fallback.

import { useEffect, useState } from 'preact/hooks';
import type { Match, Rule } from './ruPatterns';

export type Locale = 'en' | 'ru';

const STORAGE_KEY = 'netui.locale';

let RU: Record<string, string> = {};
let PATTERNS: Rule[] = [];
let dictLoaded = false;
// Translating a row of a live table used to re-run every pattern for every
// mutation; keep results by source string, bounded so uptime/rate strings
// cannot grow it without limit.
const translated = new Map<string, string>();
const TRANSLATION_CACHE_MAX = 4000;

function readLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
    if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('ru')) return 'ru';
  } catch {
    /* storage unavailable (tests, private mode) */
  }
  return 'en';
}

let locale = readLocale();
// Keep the document language in sync with the UI: browser translators then
// see a Russian page as Russian instead of trying to translate ru -> ru.
if (typeof document !== 'undefined') document.documentElement.lang = locale;
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let scheduled = false;

/** Translate one trimmed string: dictionary, then pattern rules. */
export function translateCore(text: string): string {
  const exact = RU[text];
  if (exact !== undefined) return exact;
  for (const [re, rep] of PATTERNS) {
    const m = re.exec(text);
    if (m) {
      const out = typeof rep === 'function' ? rep(m as unknown as Match) : text.replace(re, rep);
      if (out !== text) return out;
    }
  }
  return text;
}

let unitsFn: ((s: string) => string) | null = null;

/** Translate a raw value, keeping the whitespace around it. */
function translateValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const hit = translated.get(trimmed);
  if (hit !== undefined) return hit === trimmed ? raw : raw.replace(trimmed, () => hit);
  let out = translateCore(trimmed);
  if (unitsFn) {
    // Units can also sit inside a translated sentence ("…: 912 Mbps down").
    // Converting them here keeps translation idempotent: the result of one
    // pass must never change on the next, or the observer would loop.
    const withUnits = unitsFn(out);
    if (withUnits !== out) out = withUnits;
  }
  if (translated.size >= TRANSLATION_CACHE_MAX) {
    const oldest = translated.keys().next().value;
    if (oldest !== undefined) translated.delete(oldest);
  }
  translated.set(trimmed, out);
  // Function replacement: a translation may contain "$" characters.
  return out === trimmed ? raw : raw.replace(trimmed, () => out);
}

/** Translate a single English string into the active locale. */
export function t(text: string): string {
  return locale === 'ru' ? translateValue(text) : text;
}

export function getLocale(): Locale {
  return locale;
}

export function subscribeLocale(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Re-render consumers when the language changes. */
export function useLocale(): Locale {
  const [value, setValue] = useState(getLocale);
  useEffect(() => subscribeLocale(() => setValue(getLocale())), []);
  return value;
}

const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'] as const;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);

function translateAttributes(el: Element): void {
  for (const attr of ATTRS) {
    const value = el.getAttribute(attr);
    if (!value) continue;
    const out = translateValue(value);
    if (out !== value) el.setAttribute(attr, out);
  }
}

/** Translate text nodes and common attributes inside a DOM subtree. */
export function translateDom(root: ParentNode = document.body): void {
  if (locale !== 'ru' || !dictLoaded) return;

  // An element whose children are only text nodes may hold a sentence split
  // across several nodes by JSX interpolation ({n} devices). Translate the
  // joined text and put the result into the first text node, emptying the
  // rest: Preact keeps valid references to every node it created.
  if (root instanceof Element) translateJoined(root);
  const all = root.querySelectorAll<HTMLElement>('*');
  for (const el of all) {
    if (SKIP_TAGS.has(el.tagName)) continue;
    translateJoined(el);
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (parent && SKIP_TAGS.has(parent.tagName)) continue;
    const raw = node.nodeValue;
    if (!raw) continue;
    const out = translateValue(raw);
    if (out !== raw) node.nodeValue = out;
  }

  if (root instanceof Element) translateAttributes(root);
  for (const el of all) translateAttributes(el);
}

/** What each text node of a joined element held before translation, and what
 *  we last wrote into it. Lets a later re-render of just one piece ({n} in
 *  "{n} devices") be recognised and the whole sentence rebuilt from source. */
interface TextRec {
  src: string;
  out: string;
}
const recs = new WeakMap<Text, TextRec>();

/** Translate an element that has several text-node children and no elements. */
function translateJoined(el: Element): void {
  const kids = el.childNodes;
  if (kids.length < 2) return;
  const texts: Text[] = [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i]!;
    if (k.nodeType === Node.TEXT_NODE) texts.push(k as Text);
    else if (k.nodeType !== Node.COMMENT_NODE) return; // has element children: leave to the walker
  }
  if (texts.length < 2) return;
  let source = '';
  for (const t of texts) {
    const cur = t.nodeValue ?? '';
    let rec = recs.get(t);
    if (!rec) {
      rec = { src: cur, out: cur };
      recs.set(t, rec);
    } else if (cur !== rec.out) {
      // The app rewrote this node (Preact re-render): it is the new source.
      rec.src = cur;
      rec.out = cur;
    }
    source += rec.src;
  }
  const trimmed = source.trim();
  if (!trimmed) return;
  // translateValue keeps the whitespace around the sentence, so `out` is the
  // exact new content of the first node.
  const out = translateValue(source);
  if (out === source) return;
  const first = out;
  if (texts[0]!.nodeValue !== first) texts[0]!.nodeValue = first;
  recs.get(texts[0]!)!.out = first;
  for (let i = 1; i < texts.length; i++) {
    if (texts[i]!.nodeValue !== '') texts[i]!.nodeValue = '';
    recs.get(texts[i]!)!.out = '';
  }
}

/** Load the Russian dictionary and rules on demand so the initial bundle stays small. */
export async function loadDictionary(): Promise<void> {
  if (dictLoaded || locale !== 'ru') return;
  const [d, p] = await Promise.all([import('./ruDict'), import('./ruPatterns')]);
  RU = d.RU;
  unitsFn = p.units;
  PATTERNS = p.makePatterns(translateCore);
  translated.clear();
  dictLoaded = true;
  translateDom();
  if (!observer) startI18n();
}

/** Start the observer once the app is mounted. */
export function startI18n(): void {
  if (locale !== 'ru' || observer) return;
  if (!dictLoaded) {
    void loadDictionary();
    return;
  }
  translateDom();
  // Translate in a microtask, before the browser paints: a polling re-render
  // that resets text to English never reaches the screen untranslated.
  observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      translateDom();
    });
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRS],
  });
}

/** Switch language. An English switch reloads so Preact re-renders originals. */
export function setLocale(next: Locale): void {
  if (next === locale) return;
  locale = next;
  translated.clear();
  if (typeof document !== 'undefined') document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn());
  if (next === 'en') {
    window.location.reload();
    return;
  }
  void loadDictionary();
}
