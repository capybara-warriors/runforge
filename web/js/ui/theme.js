// Dark or light. The setting is the screen's own business (not part of the setup file):
// "auto" (the default: dark, unless the computer asks for light), "dark" or "light",
// kept in localStorage under runforge-theme. The page gets data-theme="dark|light" on
// <html>; the CSS has one set of color tokens per theme. The Faceplate look (look.js) is dark
// only: under it the theme is always "dark" and the setting is hidden, but kept.

export const THEME_KEY = "runforge-theme";
export const THEMES = ["auto", "dark", "light"];
const BAR = { dark: "#0B1428", light: "#1B2A4A", faceplate: "#0A1428" }; // <meta name="theme-color">
const faceplate = () => document.documentElement.dataset.look === "faceplate";

export function themeSetting() {
  try {
    const v = window.localStorage.getItem(THEME_KEY);
    return THEMES.includes(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

const systemLight = () => Boolean(window.matchMedia?.("(prefers-color-scheme: light)").matches);

// The theme in use now: "dark" or "light".
export function themeNow(setting = themeSetting()) {
  if (faceplate()) return "dark";
  if (setting === "dark" || setting === "light") return setting;
  return systemLight() ? "light" : "dark";
}

export function applyTheme(setting = themeSetting()) {
  const theme = themeNow(setting);
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", faceplate() ? BAR.faceplate : BAR[theme]);
  return theme;
}

export function setTheme(setting) {
  const v = THEMES.includes(setting) ? setting : "auto";
  try {
    if (v === "auto") window.localStorage.removeItem(THEME_KEY);
    else window.localStorage.setItem(THEME_KEY, v);
  } catch {
    // storage switched off: the choice lasts for this visit
  }
  current = v;
  return applyTheme(v);
}

let current = themeSetting();
// "auto" follows the computer when it switches between light and dark.
window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", () => applyTheme(current));
applyTheme(current);
