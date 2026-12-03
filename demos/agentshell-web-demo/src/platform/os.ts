/** A browser platform marker. It never advertises a native OS capability. */
export function type(): string { return 'web'; }
export function platform(): string { return 'web'; }
