"use client";
import { MapContainer, TileLayer, Marker, Polygon, Circle, useMapEvents, Tooltip } from "react-leaflet";
import L from "leaflet";
import type { Pt } from "@/lib/gmb-grid";

export type MapPoint = Pt & { rank?: number | null; label?: string };

function colorFor(rank: number | null | undefined, enabled: boolean) {
  if (!enabled) return "#9ca3af";
  if (rank == null) return "#6b7280";
  if (rank <= 3) return "#16a34a";
  if (rank <= 10) return "#f59e0b";
  if (rank <= 20) return "#f97316";
  return "#dc2626";
}

function icon(rank: number | null | undefined, enabled: boolean, small: boolean, change?: number | null) {
  const size = small ? 22 : 30;
  const txt = !enabled ? "×" : rank == null ? "–" : rank > 20 ? "20+" : String(rank);
  const arrow = change == null || change === 0 ? "" : `<div style="position:absolute;top:-10px;right:-8px;font-size:10px;color:${change > 0 ? "#16a34a" : "#dc2626"}">${change > 0 ? "▲" : "▼"}${Math.abs(change)}</div>`;
  return L.divIcon({ className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2], html: `<div style="position:relative;width:${size}px;height:${size}px;border-radius:50%;background:${colorFor(rank, enabled)};color:#fff;font:600 ${small ? 10 : 12}px system-ui;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.4);opacity:${enabled ? 1 : 0.5}">${txt}${arrow}</div>` });
}

function Events({ onClick }: { onClick?: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onClick?.(e.latlng.lat, e.latlng.lng) });
  return null;
}

export default function GmbMap({ center, points, onPointClick, onMapClick, polygon, radiusM, small, height = 460, businesses, changes }: { center: [number, number]; points: MapPoint[]; onPointClick?: (i: number) => void; onMapClick?: (lat: number, lng: number) => void; polygon?: [number, number][]; radiusM?: number; small?: boolean; height?: number; businesses?: { lat: number; lng: number; title: string; me?: boolean }[]; changes?: (number | null)[] }) {
  return (
    <MapContainer center={center} zoom={13} style={{ height, width: "100%", borderRadius: 8 }} scrollWheelZoom>
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      <Events onClick={onMapClick} />
      {polygon && polygon.length > 2 && <Polygon positions={polygon} pathOptions={{ color: "#0f766e", weight: 1.5, fillOpacity: 0.05 }} />}
      {radiusM && <Circle center={center} radius={radiusM} pathOptions={{ color: "#0f766e", weight: 1, fillOpacity: 0.03 }} />}
      {points.map((p, i) => <Marker key={i} position={[p.lat, p.lng]} icon={icon(p.rank, p.enabled, !!small, changes?.[i])} eventHandlers={{ click: () => onPointClick?.(i) }}>{p.label && <Tooltip>{p.label}</Tooltip>}</Marker>)}
      {businesses?.map((b, i) => <Marker key={"b" + i} position={[b.lat, b.lng]} icon={L.divIcon({ className: "", iconSize: [14, 14], iconAnchor: [7, 7], html: `<div style="width:14px;height:14px;border-radius:3px;background:${b.me ? "#dc2626" : "#1d4ed8"};border:2px solid #fff;transform:rotate(45deg)"></div>` })}><Tooltip>{b.title}</Tooltip></Marker>)}
    </MapContainer>
  );
}
