import React, { useEffect } from "react";
import { installTpdfDitherTexture } from "./core/dither";
import { RadialOverlayWindow } from "./components/RadialOverlayWindow";
import { StudioDashboard } from "./components/StudioDashboard";
import { FloatingDropShelf } from "./components/FloatingDropShelf";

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
  return <StudioDashboard />;
};

export default App;
