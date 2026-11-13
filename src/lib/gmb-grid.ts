export type Pt = { lat: number; lng: number; enabled: boolean };
export type GridConfig = { shape: "square" | "circle" | "polygon"; size: number; spacing: number; unit: "mi" | "m" | "km"; radiusMode: boolean; radius: number; polygon?: [number, number][]; polygonMode?: "grid" | "random"; randomCount?: number };

const toMeters = (v: number, unit: string) => (unit === "mi" ? v * 1609.344 : unit === "km" ? v * 1000 : v);

export function offset(lat: number, lng: number, dNorthM: number, dEastM: number) {
  const dLat = dNorthM / 111320;
  const dLng = dEastM / (111320 * Math.cos((lat * Math.PI) / 180));
  return { lat: Number((lat + dLat).toFixed(6)), lng: Number((lng + dLng).toFixed(6)) };
}

export function pointInPolygon(p: [number, number], poly: [number, number][]) {
  let inside = false;
  for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) {
    const [xi, yi] = poly[i], [xk, yk] = poly[k];
    if (yi > p[1] !== yk > p[1] && p[0] < ((xk - xi) * (p[1] - yi)) / (yk - yi) + xi) inside = !inside;
  }
  return inside;
}

export function generateGrid(lat: number, lng: number, c: GridConfig): Pt[] {
  const pts: Pt[] = [];
  if (c.shape === "polygon" && c.polygon?.length) {
    const lats = c.polygon.map((p) => p[0]), lngs = c.polygon.map((p) => p[1]);
    const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
    if (c.polygonMode === "random") {
      let tries = 0;
      while (pts.length < (c.randomCount ?? 25) && tries++ < 20000) { const p: [number, number] = [minLat + Math.random() * (maxLat - minLat), minLng + Math.random() * (maxLng - minLng)]; if (pointInPolygon(p, c.polygon)) pts.push({ lat: Number(p[0].toFixed(6)), lng: Number(p[1].toFixed(6)), enabled: true }); }
      return pts;
    }
    const step = toMeters(c.spacing, c.unit);
    const dLat = step / 111320;
    for (let la = minLat; la <= maxLat; la += dLat) { const dLng = step / (111320 * Math.cos((la * Math.PI) / 180)); for (let lo = minLng; lo <= maxLng; lo += dLng) if (pointInPolygon([la, lo], c.polygon)) pts.push({ lat: Number(la.toFixed(6)), lng: Number(lo.toFixed(6)), enabled: true }); }
    return pts.slice(0, 400);
  }
  const n = Math.max(1, Math.min(25, c.size | 0));
  const half = (n - 1) / 2;
  const step = c.radiusMode ? (n > 1 ? toMeters(c.radius, c.unit) / half : 0) : toMeters(c.spacing, c.unit);
  const R = c.radiusMode ? toMeters(c.radius, c.unit) : step * half;
  for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) {
    const dn = (i - half) * step, de = (k - half) * step;
    if (c.shape === "circle" && Math.sqrt(dn * dn + de * de) > R + 1) continue;
    pts.push({ ...offset(lat, lng, dn, de), enabled: true });
  }
  return pts;
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000, toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
