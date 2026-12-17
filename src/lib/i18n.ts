// Lightweight localization layer for netui.
// Upstream has no i18n: all UI strings are literals in components. This module
// keeps a Russian dictionary and translates rendered text nodes/attributes at
// runtime, so the whole existing UI becomes Russian without rewriting 130
// components. English remains the default (and tests stay in English).

import { useEffect, useState } from 'preact/hooks';

export type Locale = 'en' | 'ru';

const STORAGE_KEY = 'netui.locale';

let RU: Record<string, string> = {};
let dictLoaded = false;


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
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;
let scheduled = false;

/** Translate a single English string into the active locale. */
export function t(text: string): string {
  return locale === 'ru' ? RU[text] ?? text : text;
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

/** Translate text nodes and common attributes inside a DOM subtree. */
export function translateDom(root: ParentNode = document.body): void {
  if (locale !== 'ru') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const raw = node.nodeValue;
    if (!raw) continue;
    const trimmed = raw.trim();
    const translated = RU[trimmed];
    if (translated) node.nodeValue = raw.replace(trimmed, translated);
  }
  if (root instanceof Element) {
    for (const el of [root, ...root.querySelectorAll<HTMLElement>('[title],[placeholder],[aria-label],[alt]')]) {
      for (const attr of ATTRS) {
        const value = el.getAttribute(attr);
        if (value) {
          const translated = RU[value] ?? RU[value.trim()];
          if (translated) el.setAttribute(attr, translated);
        }
      }
    }
  }
}

/** Load the Russian dictionary on demand so the initial bundle stays small. */
export async function loadDictionary(): Promise<void> {
  if (dictLoaded || locale !== 'ru') return;
  const mod = await import('./ruDict');
  RU = mod.RU;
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
  observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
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
