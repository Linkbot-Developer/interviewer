export const DEFAULT_ACCENT = "#2F67E0";

export function normalizeHex(input: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(input.trim());
  return m ? `#${m[1]!.toLowerCase()}` : null;
}

/** Black or white, whichever reads better on the given background (WCAG relative luminance). */
export function readableOn(hex: string): "#ffffff" | "#111318" {
  const n = normalizeHex(hex) ?? DEFAULT_ACCENT;
  const channel = (i: number) => {
    const v = parseInt(n.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  // Contrast against white is (1.05)/(lum+0.05); against near-black roughly (lum+0.05)/0.056.
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.056 ? "#ffffff" : "#111318";
}

export const LOGO_MAX_BYTES = 300 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

export const LANGUAGES = [
  { code: "en-US", label: "English" },
  { code: "id-ID", label: "Indonesian" },
  { code: "es-ES", label: "Spanish" },
  { code: "fr-FR", label: "French" },
  { code: "de-DE", label: "German" },
  { code: "pt-BR", label: "Portuguese" },
  { code: "ja-JP", label: "Japanese" },
  { code: "zh-CN", label: "Mandarin Chinese" },
] as const;

export const languageLabel = (code: string) => LANGUAGES.find((l) => l.code === code)?.label ?? code;

export const SENIORITIES = ["Intern", "Junior", "Mid-level", "Senior", "Lead", "Manager", "Director"] as const;
export const LENGTHS = [15, 30, 45] as const;
