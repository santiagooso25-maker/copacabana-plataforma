// Visual diagnostics only. No permissions or processing depend on this flag.
export const SHOW_DIAGNOSTICS = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('diagnostico') === '1';
