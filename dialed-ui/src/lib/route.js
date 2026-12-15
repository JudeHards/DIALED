// Strava sends each route as a Google encoded polyline. Dialed draws its shape
// as an SVG instead of a tiled map: no map provider, key or third-party request.
export function decodePolyline(encoded) {
  const points = [];
  if (typeof encoded !== 'string') return points;
  let index = 0; let lat = 0; let lng = 0;
  const next = () => {
    let result = 0; let shift = 0; let byte;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || shift > 30) return null;
      result |= (byte & 0x1f) << shift; shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next(); const dLng = next();
    if (dLat === null || dLng === null) break;
    lat += dLat; lng += dLng;
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

// Projects latitude/longitude into a box, keeping the route's real proportions.
export function routePath(points, { width = 320, height = 200, padding = 14 } = {}) {
  if (points.length < 2) return null;
  const meanLat = points.reduce((sum, [lat]) => sum + lat, 0) / points.length;
  const kx = Math.cos(meanLat * Math.PI / 180);
  const xy = points.map(([lat, lng]) => [lng * kx, -lat]);
  const xs = xy.map(([x]) => x); const ys = xy.map(([, y]) => y);
  const minX = Math.min(...xs); const minY = Math.min(...ys);
  const spanX = Math.max(...xs) - minX; const spanY = Math.max(...ys) - minY;
  if (spanX === 0 && spanY === 0) return null;
  const scale = Math.min(spanX ? (width - 2 * padding) / spanX : Infinity, spanY ? (height - 2 * padding) / spanY : Infinity);
  const offsetX = (width - spanX * scale) / 2; const offsetY = (height - spanY * scale) / 2;
  const project = ([x, y]) => [Math.round(((x - minX) * scale + offsetX) * 10) / 10, Math.round(((y - minY) * scale + offsetY) * 10) / 10];
  const projected = xy.map(project);
  return { d: projected.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' '), start: projected[0], end: projected.at(-1), width, height };
}
