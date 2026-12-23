import { JSDOM } from "jsdom";

// jsdom's querySelector uses the Selectors engine that backs the storefront
// check. A standards parser alone accepted nested :has, which Chromium rejects.
const document = new JSDOM("<!doctype html>").window.document;

export function isValidSelector(selector: string): boolean {
  const text = selector.trim();
  if (!text) return false;
  try {
    document.querySelector(text);
    return true;
  } catch {
    return false;
  }
}
