// Downloads the corridor road network from OpenStreetMap (Overpass API) into data/raw/.
// Usage: npm run fetch:roads   (then: npm run build:roads)
import { mkdirSync, writeFileSync } from "node:fs";
import { CORRIDOR_BBOX } from "../packages/shared/src/geo.ts";

const MIRRORS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const [w, s, e, n] = CORRIDOR_BBOX;
const query = `[out:json][timeout:170];(way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|track)$"](${s},${w},${n},${e}););out geom;`;

for (const url of MIRRORS) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "shepherd-hackathon" },
      body: new URLSearchParams({ data: query }),
    });
    const text = await res.text();
    JSON.parse(text); // throws on an HTML/plain error page
    mkdirSync("data/raw", { recursive: true });
    writeFileSync("data/raw/roads-osm.json", text);
    console.log(`saved data/raw/roads-osm.json from ${url} (${(text.length / 1e6).toFixed(1)} MB)`);
    process.exit(0);
  } catch (err) {
    console.warn(`${url} failed: ${(err as Error).message.slice(0, 80)}`);
  }
}
console.error("all Overpass mirrors failed; retry later");
process.exit(1);
