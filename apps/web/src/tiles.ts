// Bundled maps shared by the operator, injector and simulated sensor feed.
import maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import type { RasterDEMSourceSpecification, RasterSourceSpecification } from "maplibre-gl";

// Register once at module scope, not in individual React effects.
const protocol = new Protocol();
const localMap = (file: string) => new URL(`${import.meta.env.BASE_URL}maps/${file}`, location.href).href;
maplibregl.addProtocol("pmtiles", (params, controller) => protocol.tile({
  ...params,
  // A portable style cannot embed the laptop hostname or either frontend port.
  url: params.url.replace("pmtiles://corridor.pmtiles", `pmtiles://${localMap("corridor.pmtiles")}`),
}, controller));
/** VITE_ONLINE_IMAGERY=true: worldwide online basemap, terrain and camera imagery. Otherwise the
 *  bundled offline files, which only cover the mission corridor (the map ends beyond it). */
export const ONLINE = import.meta.env.VITE_ONLINE_IMAGERY === "true";
export const BASEMAP_STYLE = ONLINE
  ? "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json"
  : `${import.meta.env.BASE_URL}maps/style.json`;

/** Terrain: AWS Terrain Tiles (Mapzen terrarium encoding, open data). */
export const DEM_SOURCE: RasterDEMSourceSpecification = {
  type: "raster-dem",
  tiles: [ONLINE ? "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png" : `pmtiles://${localMap("terrain.pmtiles")}/{z}/{x}/{y}`],
  encoding: "terrarium",
  tileSize: 256,
  ...(ONLINE ? {} : { minzoom: 6 }),
  maxzoom: ONLINE ? 14 : 12,
  attribution: "Terrain: Mapzen / AWS Terrain Tiles",
};

/** Optional online imagery, enabled explicitly; the default camera uses local vectors. */
export const SATELLITE_SOURCE: RasterSourceSpecification = {
  type: "raster",
  tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
  tileSize: 256,
  // Esri returns "Map data not yet available" placeholders beyond z17 in this area;
  // capping the source makes MapLibre overzoom real z17 imagery instead.
  maxzoom: 17,
  attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
};

/** Lithuania is flat; exaggerate relief so the 3D view reads. */
export const EXAGGERATION = 2;
