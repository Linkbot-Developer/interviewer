export const DEFAULT_ACCENT = "#2F67E0";

export function normalizeHex(input: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(input.trim());
  return m ? `#${m[1]!.toLowerCase()}` : null;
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
