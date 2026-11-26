import React, { useEffect } from "react";
import { installTpdfDitherTexture } from "./core/dither";
import { RadialOverlayWindow } from "./components/RadialOverlayWindow";
import { StudioDashboard } from "./components/StudioDashboard";
import { FloatingDropShelf } from "./components/FloatingDropShelf";
import { IS_WEB_EMBED } from "./web/webDemo";

// Démo web (Kaona Studio) seulement : roue dans la page et tutoriel d'accueil
const WebDemoLayer = IS_WEB_EMBED ? React.lazy(() => import("./web/WebDemoLayer")) : null;

export const App: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const windowMode = params.get("window") || "studio";

  useEffect(() => {
    installTpdfDitherTexture();
  }, []);

  if (windowMode === "overlay") {
    return <RadialOverlayWindow />;
  }
  if (windowMode === "shelf") {
    return <FloatingDropShelf />;
  }
  if (IS_WEB_EMBED && WebDemoLayer) {
    return (
      <>
        <StudioDashboard />
        <React.Suspense fallback={null}>
          <WebDemoLayer />
        </React.Suspense>
      </>
    );
  }
  return <StudioDashboard />;
};

export default App;
