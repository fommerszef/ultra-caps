import { fs, path } from "../../lib/cep/node";
import { csi } from "../../lib/utils/bolt";

/**
 * Wygląd 1:1 z Premiere: tło panelu bierzemy na żywo z Premiere (zmienia się
 * razem z „Jasnością interfejsu”), a resztę odcieni liczymy od niego.
 * Czcionka Adobe Clean UX jest wczytywana z folderu instalacji Premiere.
 */

type RGB = { r: number; g: number; b: number };

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const shift = (c: RGB, amount: number): RGB => ({
  r: clamp(c.r + amount),
  g: clamp(c.g + amount),
  b: clamp(c.b + amount),
});
const css = (c: RGB) => `rgb(${c.r}, ${c.g}, ${c.b})`;

const readSkin = () => {
  try {
    const env = JSON.parse(window.__adobe_cep__.getHostEnvironment() as string);
    const color = env.appSkinInfo.panelBackgroundColor.color;
    return {
      bg: { r: color.red, g: color.green, b: color.blue } as RGB,
      fontSize: Number(env.appSkinInfo.baseFontSize) || 12,
    };
  } catch {
    return { bg: { r: 30, g: 30, b: 30 }, fontSize: 12 };
  }
};

const applyColors = () => {
  const { bg, fontSize } = readSkin();
  const luma = 0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b;
  const dark = luma < 128;
  const d = dark ? 1 : -1;
  const root = document.documentElement.style;
  root.setProperty("--uc-bg", css(bg));
  root.setProperty("--uc-field", css(shift(bg, d * -8)));
  root.setProperty("--uc-layer", css(shift(bg, d * 9)));
  root.setProperty("--uc-hover", css(shift(bg, d * 18)));
  root.setProperty("--uc-active", css(shift(bg, d * 26)));
  root.setProperty("--uc-border", css(shift(bg, d * 30)));
  root.setProperty("--uc-border-strong", css(shift(bg, d * 70)));
  root.setProperty("--uc-divider", css(shift(bg, d * 14)));
  root.setProperty("--uc-text", dark ? "rgb(235, 235, 235)" : "rgb(34, 34, 34)");
  root.setProperty("--uc-text-2", dark ? "rgb(176, 176, 176)" : "rgb(80, 80, 80)");
  root.setProperty("--uc-text-3", dark ? "rgb(122, 122, 122)" : "rgb(130, 130, 130)");
  root.setProperty("--uc-font-size", `${Math.max(11, Math.min(14, fontSize))}px`);
};

const loadAdobeClean = () => {
  try {
    const exe = csi.getSystemPath("hostApplication");
    if (!exe) return;
    const dir = path.join(path.dirname(exe), "AdobeCleanUX");
    const faces: [string, number, string][] = [
      ["AdobeCleanUX-Light.otf", 300, "normal"],
      ["AdobeCleanUX-Regular.otf", 400, "normal"],
      ["AdobeCleanUX-It.otf", 400, "italic"],
      ["AdobeCleanUX-Bold.otf", 700, "normal"],
    ];
    const rules: string[] = [];
    for (const [file, weight, style] of faces) {
      const full = path.join(dir, file);
      if (!fs.existsSync(full)) continue;
      const url = "file:///" + full.replace(/\\/g, "/").replace(/ /g, "%20");
      rules.push(
        `@font-face{font-family:"Adobe Clean UX";src:url("${url}") format("opentype");font-weight:${weight};font-style:${style};}`
      );
    }
    if (!rules.length) return;
    const style = document.createElement("style");
    style.textContent = rules.join("\n");
    document.head.appendChild(style);
  } catch {
    // brak czcionki — zostaje fallback z CSS
  }
};

export const initTheme = () => {
  if (!window.cep) return;
  loadAdobeClean();
  applyColors();
  csi.addEventListener("com.adobe.csxs.events.ThemeColorChanged", applyColors, {});
};
