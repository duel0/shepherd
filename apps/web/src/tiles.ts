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
export const BASEMAP_STYLE = `${import.meta.env.BASE_URL}maps/style.json`;

/** Terrain: AWS Terrain Tiles (Mapzen terrarium encoding, open data). */
export const DEM_SOURCE: RasterDEMSourceSpecification = {
  type: "raster-dem",
  tiles: [`pmtiles://${localMap("terrain.pmtiles")}/{z}/{x}/{y}`],
  encoding: "terrarium",
  tileSize: 256,
  minzoom: 6,
  maxzoom: 12,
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
