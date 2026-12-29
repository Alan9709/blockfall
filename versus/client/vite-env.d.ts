/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Game server address when the client is hosted apart from it; empty means the same origin. */
  readonly VITE_SERVER_URL?: string;
}
