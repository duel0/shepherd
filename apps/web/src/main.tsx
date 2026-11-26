import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { MapView } from "./MapView";
import { FleetPanel } from "./FleetPanel";
import { TopBar } from "./TopBar";
import { RightPanel } from "./RightPanel";
import { EventLog } from "./AlertFeed";
import { InjectPanel } from "./InjectPanel";
import { connect } from "./ws";
import { useStore } from "./store";
import { TwinGallery } from "./twin/Twin";
import { ConnectionStatus } from "./ConnectionStatus";

connect();

// ?select=ROVER-3 opens a vehicle's telemetry on load (handy for the wall screen and for testing).
const preselect = new URLSearchParams(location.search).get("select");
if (preselect) {
  const stop = useStore.subscribe((s) => {
    if (s.vehicles.some((v) => v.id === preselect)) {
      stop();
      s.select(preselect);
    }
  });
}

function App() {
  return (
    <div className="app">
      <TopBar />
      <ConnectionStatus />
      <div className="main">
        <FleetPanel />
        <div className="center">
          <MapView />
          <EventLog />
        </div>
        <RightPanel />
      </div>
    </div>
  );
}

// N toggles red-light (night) mode, like a blackout-compatible console.
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "n" && !(e.target instanceof HTMLInputElement)) document.documentElement.classList.toggle("redlight");
});

const gallery = new URLSearchParams(location.search).has("twins");
const instructor = new URLSearchParams(location.search).has("inject");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {gallery ? <TwinGallery /> : instructor ? <InjectPanel standalone /> : <App />}
  </StrictMode>,
);
