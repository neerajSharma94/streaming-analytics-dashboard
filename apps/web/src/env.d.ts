/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in the GitHub Pages demo build (vite build --mode demo), unset otherwise. */
  readonly VITE_DEMO?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
