/** The bytes of a value as it stands in the GM's prompt: JSON, where each < and > is six characters (`withoutTags`, ChatService). */
export const promptBytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v).replace(/[<>]/g, '\\u003c')).length;
export const fitsPrompt = (v: unknown, bytes: number): boolean => promptBytes(v) <= bytes;
