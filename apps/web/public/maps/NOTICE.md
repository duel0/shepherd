# Offline corridor maps

`corridor.pmtiles` is a simplified vector map generated from this repository's
OpenStreetMap-derived road graph, waterway paths and geographic border data.
© OpenStreetMap contributors. The OSM-derived data is available under the
[Open Database License (ODbL)](https://www.openstreetmap.org/copyright).
The source data remains in `data/roads.json`, `data/water/` and
`data/graphics/frontier.json`; the reproducible conversion is
`scripts/build-offline-maps.mjs` (`npm run build:maps`).

`terrain.pmtiles` repackages the repository's Terrarium elevation tiles from
Mapzen / AWS Terrain Tiles, with generated overview levels. Source attribution:
[Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/).

The vector map contains roads, waterways and the border; it does not reproduce
the online CARTO basemap or satellite imagery. The full visual offline rehearsal
is still required. See `docs/ARCHITECTURE.md` for extent and approximation limits.
