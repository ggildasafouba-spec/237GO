/**
 * ZONES CHAUDES : où les passagers commandent en ce moment.
 *
 * Calculées AUTOMATIQUEMENT à partir des demandes de course de la dernière heure, regroupées
 * par carré d'environ 1 km, pour un type de véhicule. Partagé par l'écran « Où se placer »
 * des chauffeurs (routes/ride.routes.ts) et par les alertes envoyées aux chauffeurs disponibles
 * (services/hotZoneAlerts.service.ts).
 */
import { prisma } from './prisma';

/** Fenêtre d'analyse des demandes. */
export const ZONE_WINDOW_MS = 60 * 60 * 1000;
/** Un passager n'« attend » que si sa demande date de moins de 10 min (même durée que la reprise de recherche). */
export const WAITING_MAX_AGE_MS = 10 * 60 * 1000;
/** Taille d'un carré : 0,01° = environ 1,1 km. */
const ZONE_CELL_DEG = 0.01;

export interface HotZone {
  name: string;
  lat: number;
  lng: number;
  /** Demandes de la dernière heure (annulées comprises : c'est de la demande réelle). */
  requests: number;
  /** Passagers qui attendent un chauffeur maintenant. */
  waiting: number;
  /** Chauffeurs en ligne de ce type dans la zone. */
  drivers: number;
  /** high (violet) : 5 demandes ou plus en 1 h ; medium (bleu) : 2 à 4 ; low : 1. */
  level: 'high' | 'medium' | 'low';
  /** Demandes par chauffeur : plus c'est haut, plus il manque de chauffeurs. */
  score: number;
}

/** « Rue X, Akwa, Douala, Littoral, Cameroun » -> « Rue X, Akwa » */
export function shortPlaceName(address: string | null | undefined): string | null {
  const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const name = parts.slice(0, 2).join(', ');
  return name.length > 40 ? `${name.slice(0, 37)}...` : name;
}

/** Zones d'un type de véhicule, des plus chargées (par chauffeur) aux moins chargées. */
export async function computeHotZones(vehicleType: string, now: Date = new Date()): Promise<HotZone[]> {
  const [rides, drivers] = await Promise.all([
    prisma.ride.findMany({
      where: { createdAt: { gte: new Date(now.getTime() - ZONE_WINDOW_MS) }, vehicleType: vehicleType as any },
      select: { pickupLat: true, pickupLng: true, pickupAddress: true, status: true, createdAt: true },
      take: 1000,
    }),
    prisma.driverProfile.findMany({
      where: { isOnline: true, vehicleType: vehicleType as any, currentLat: { not: null }, currentLng: { not: null } },
      select: { currentLat: true, currentLng: true },
      take: 1000,
    }),
  ]);

  const cellOf = (lat: number, lng: number) => `${Math.round(lat / ZONE_CELL_DEG)}:${Math.round(lng / ZONE_CELL_DEG)}`;
  const cells = new Map<string, { latSum: number; lngSum: number; n: number; waiting: number; drivers: number; names: Map<string, number> }>();
  const cell = (key: string) => {
    let c = cells.get(key);
    if (!c) { c = { latSum: 0, lngSum: 0, n: 0, waiting: 0, drivers: 0, names: new Map() }; cells.set(key, c); }
    return c;
  };

  const waitingSince = now.getTime() - WAITING_MAX_AGE_MS;
  for (const r of rides) {
    const c = cell(cellOf(r.pickupLat, r.pickupLng));
    c.latSum += r.pickupLat; c.lngSum += r.pickupLng; c.n++;
    if (r.status === 'PENDING' && r.createdAt.getTime() >= waitingSince) c.waiting++;
    const name = shortPlaceName(r.pickupAddress);
    if (name) c.names.set(name, (c.names.get(name) || 0) + 1);
  }
  for (const d of drivers) {
    // Un chauffeur compte dans son carré, seulement s'il y a de la demande dans ce carré
    const key = cellOf(d.currentLat as number, d.currentLng as number);
    if (cells.has(key)) cells.get(key)!.drivers++;
  }

  return [...cells.values()]
    .map((c) => {
      const lat = c.latSum / c.n;
      const lng = c.lngSum / c.n;
      const name = [...c.names.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || `Zone ${lat.toFixed(3)}, ${lng.toFixed(3)}`;
      return {
        name,
        lat,
        lng,
        requests: c.n,
        waiting: c.waiting,
        drivers: c.drivers,
        level: (c.n >= 5 ? 'high' : c.n >= 2 ? 'medium' : 'low') as HotZone['level'],
        score: c.n / (c.drivers + 1),
      };
    })
    .sort((a, b) => b.score - a.score || b.requests - a.requests);
}
