// Tile sources shared by the main map and the sensor feed.
// Dev: public endpoints. For the offline demo these get mirrored locally.
import type { RasterDEMSourceSpecification, RasterSourceSpecification } from "maplibre-gl";

/** Terrain: AWS Terrain Tiles (Mapzen terrarium encoding, open data). */
export const DEM_SOURCE: RasterDEMSourceSpecification = {
  type: "raster-dem",
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  encoding: "terrarium",
  tileSize: 256,
  maxzoom: 14,
  attribution: "Terrain: Mapzen / AWS Terrain Tiles",
};

/** Satellite imagery for the camera views. */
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
