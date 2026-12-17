export const unfold = (ics: string) => ics.replace(/\r\n /g, "");

export const icsStamp = (ms: number) => `${new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
