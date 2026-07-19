import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const inputPath = process.argv[2];
const outputPath = process.argv[3] ?? "src/assets/earth-land-points.bin";
if (!inputPath) throw new Error("Usage: node scripts/generate-earth-land-points.mjs <ne_10m_land.geojson> [output.bin]");

const geojson = JSON.parse(await readFile(resolve(inputPath), "utf8"));
const polygons = [];

function addPolygon(coordinates) {
  if (!coordinates?.length || coordinates[0].length < 3) return;
  const outer = coordinates[0];
  let minLongitude = Infinity;
  let maxLongitude = -Infinity;
  let minLatitude = Infinity;
  let maxLatitude = -Infinity;
  for (const [longitude, latitude] of outer) {
    minLongitude = Math.min(minLongitude, longitude);
    maxLongitude = Math.max(maxLongitude, longitude);
    minLatitude = Math.min(minLatitude, latitude);
    maxLatitude = Math.max(maxLatitude, latitude);
  }
  if (maxLatitude < -60) return;
  polygons.push({ outer, holes: coordinates.slice(1), minLongitude, maxLongitude, minLatitude, maxLatitude });
}

for (const feature of geojson.features ?? []) {
  const geometry = feature.geometry;
  if (!geometry) continue;
  if (geometry.type === "Polygon") addPolygon(geometry.coordinates);
  if (geometry.type === "MultiPolygon") geometry.coordinates.forEach(addPolygon);
}

function ringIntervalsAtLatitude(ring, latitude) {
  const intersections = [];
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[previous];
    if ((y1 > latitude) === (y2 > latitude)) continue;
    intersections.push(x1 + (latitude - y1) * (x2 - x1) / (y2 - y1));
  }
  intersections.sort((a, b) => a - b);
  const intervals = [];
  for (let index = 0; index + 1 < intersections.length; index += 2) intervals.push([intersections[index], intersections[index + 1]]);
  return intervals;
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [intervals[0].slice()];
  for (let index = 1; index < intervals.length; index += 1) {
    const interval = intervals[index];
    const previous = merged[merged.length - 1];
    if (interval[0] <= previous[1]) previous[1] = Math.max(previous[1], interval[1]);
    else merged.push(interval.slice());
  }
  return merged;
}

const intervalCache = new Map();
function intervalsAtLatitude(latitude) {
  const key = latitude.toFixed(4);
  const cached = intervalCache.get(key);
  if (cached) return cached;
  const outer = [];
  const holes = [];
  for (const polygon of polygons) {
    if (latitude < polygon.minLatitude || latitude > polygon.maxLatitude) continue;
    outer.push(...ringIntervalsAtLatitude(polygon.outer, latitude));
    for (const hole of polygon.holes) holes.push(...ringIntervalsAtLatitude(hole, latitude));
  }
  const result = { outer: mergeIntervals(outer), holes: mergeIntervals(holes) };
  intervalCache.set(key, result);
  return result;
}

function containsLongitude(intervals, longitude) {
  let low = 0;
  let high = intervals.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [start, end] = intervals[middle];
    if (longitude < start) high = middle - 1;
    else if (longitude > end) low = middle + 1;
    else return true;
  }
  return false;
}

function isLand(longitude, latitude) {
  if (latitude < -60 || latitude > 85) return false;
  const normalizedLongitude = ((longitude + 540) % 360) - 180;
  const intervals = intervalsAtLatitude(latitude);
  return containsLongitude(intervals.outer, normalizedLongitude) && !containsLongitude(intervals.holes, normalizedLongitude);
}

const STEP = 0.52;
const samples = [];
let row = 0;
for (let latitude = -59.8; latitude <= 84.8; latitude += STEP, row += 1) {
  const longitudeStep = Math.min(2.2, STEP / Math.max(0.24, Math.cos(latitude * Math.PI / 180)));
  const offset = row % 2 ? longitudeStep * 0.5 : 0;
  for (let longitude = -180 + offset; longitude < 180; longitude += longitudeStep) {
    if (isLand(longitude, latitude)) samples.push([longitude, latitude]);
  }
}

const packed = new Int16Array(samples.length * 3);
samples.forEach(([longitude, latitude], index) => {
  const probe = STEP * 1.18;
  const coast = !isLand(longitude - probe, latitude)
    || !isLand(longitude + probe, latitude)
    || !isLand(longitude, latitude - probe)
    || !isLand(longitude, latitude + probe);
  packed[index * 3] = Math.round(longitude * 100);
  packed[index * 3 + 1] = Math.round(latitude * 100);
  packed[index * 3 + 2] = coast ? 1 : 0;
});

await mkdir(dirname(resolve(outputPath)), { recursive: true });
await writeFile(resolve(outputPath), new Uint8Array(packed.buffer));
console.log(`Generated ${samples.length.toLocaleString()} Natural Earth land points (${packed.byteLength.toLocaleString()} bytes).`);
