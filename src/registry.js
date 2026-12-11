// Stands in for the globalThis the original single-file build registered every module on.
// Modules still look each other up here; direct imports replace these lookups as modules move to TS.
export const registry = {};
