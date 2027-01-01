// No persistence. Callers await each mutation before issuing the next.
export const version: () => Promise<string>;
export const start: (toml: string) => Promise<string>;
export const status: () => Promise<string>;
export const stop: () => Promise<string>;
