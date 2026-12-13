/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_PROVIDER?: string;
  readonly VITE_BLOCKFROST_DEMETER_URL?: string;
  readonly VITE_BLOCKFROST_DEMETER_KEY?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_NETWORK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
