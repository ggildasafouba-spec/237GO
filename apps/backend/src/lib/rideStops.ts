/**
 * ARRÊTS INTERMÉDIAIRES D'UNE COURSE
 *
 * Un passager peut ajouter jusqu'à 3 arrêts entre son départ et sa destination finale
 * (il dépose ou récupère quelqu'un en chemin). Le prix suit l'itinéraire complet :
 * départ → arrêt 1 → arrêt 2 → … → destination, plus un temps d'attente par arrêt.
 */
export const MAX_STOPS = 3;
/** Minutes d'attente comptées par arrêt (le chauffeur s'arrête, le compteur tourne). */
export const STOP_WAIT_MIN = 3;

// « type » et non « interface » : Prisma exige un type avec signature d'index pour les colonnes JSON
export type RideStop = {
  lat: number;
  lng: number;
  address: string;
};

/**
 * Nettoie la liste d'arrêts reçue du client (jamais fiable) : au plus 3 arrêts, coordonnées
 * valides, adresse non vide (200 caractères au plus). Renvoie null si la liste est invalide.
 */
export function parseStops(raw: unknown): RideStop[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_STOPS) return null;
  const stops: RideStop[] = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') return null;
    const lat = Number((s as any).lat);
    const lng = Number((s as any).lng);
    const address = typeof (s as any).address === 'string' ? (s as any).address.trim().slice(0, 200) : '';
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || !address) {
      return null;
    }
    stops.push({ lat, lng, address });
  }
  return stops;
}

/** Stops enregistrés en base (JSON) -> liste typée, vide si la valeur est absente ou abîmée. */
export function storedStops(value: unknown): RideStop[] {
  return parseStops(value) ?? [];
}

/** Longueur de l'itinéraire départ → arrêts → arrivée (km, ligne droite entre chaque point). */
export function routeDistanceKm(
  pickup: { lat: number; lng: number },
  stops: RideStop[],
  dropoff: { lat: number; lng: number },
  distanceFn: (aLat: number, aLng: number, bLat: number, bLng: number) => number
): number {
  const points = [pickup, ...stops, dropoff];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distanceFn(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
  }
  return total;
}
