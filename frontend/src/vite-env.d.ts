/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_MAX_UPLOAD_MB?: string;
  readonly VITE_MAX_QUESTION_CHARS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
