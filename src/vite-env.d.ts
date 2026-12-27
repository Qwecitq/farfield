/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEFAULT_RELAY_URL?: string
  readonly VITE_BASE_PATH?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
