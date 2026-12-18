// Variables Vite lues par le build web embarqué dans une page hôte (VITE_KAONA_WEB_EMBED=1).
interface ImportMetaEnv {
  readonly VITE_KAONA_WEB_EMBED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
