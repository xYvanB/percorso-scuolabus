// sql.js-fts5 è sql.js compilato con FTS5: API identica, tipi presi da @types/sql.js.
declare module 'sql.js-fts5' {
  import type { SqlJsConfig, SqlJsStatic } from 'sql.js';
  interface InitSqlJsFts5 {
    (config?: Omit<Partial<SqlJsConfig>, 'wasmBinary'> & { wasmBinary?: Uint8Array | ArrayBuffer }): Promise<SqlJsStatic>;
  }
  const initSqlJs: InitSqlJsFts5;
  export default initSqlJs;
  export type { Database, Statement, SqlJsStatic, SqlJsConfig } from 'sql.js';
}
