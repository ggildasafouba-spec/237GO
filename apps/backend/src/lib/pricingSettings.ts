/**
 * TARIFS DES COURSES ET COMMISSION : source UNIQUE, réglable depuis l'admin (Paramètres).
 *
 * Avant : les tarifs étaient écrits en dur dans ride.routes.ts (deux fois) et la commission
 * (15 %) dans quatre fichiers. La page « Paramètres » de l'admin enregistrait des valeurs que
 * le serveur ne lisait jamais.
 *
 * Maintenant : tout passe par ce fichier. Les réglages sont lus dans la table AppSetting
 * (clé « pricingV2 »), gardés 30 s en mémoire, avec repli sur les valeurs par défaut si la
 * base ne répond pas : un incident de base ne doit jamais empêcher de calculer un prix.
 * (L'ancienne clé « pricing » n'est volontairement plus lue : elle vient d'une page qui n'avait
 * aucun effet, et ses anciennes valeurs auraient écrasé les nouveaux tarifs.)
 *
 * FORMULE (même principe que Yango) :
 *   prix = prix minimum
 *        + tarif au km     × (distance  − km inclus dans le minimum)
 *        + tarif à la min  × (durée     − minutes incluses dans le minimum)
 * arrondi aux 10 F supérieurs.
 *
 * Valeurs par défaut Moto et Éco : tarifs maximums publiés par Yango à Douala (kilomètres et
 * minutes inclus, tarif au km, tarif à la minute), avec un prix minimum inférieur de 30 F :
 *   Éco  : Yango 430 F -> 237GO 400 F      Moto : Yango 260 F -> 230 F
 */
import { prisma } from './prisma';

export type RideVehicleType = 'MOTO' | 'CAR_ECONOMY' | 'CAR_COMFORT' | 'CAR_VIP';
export const RIDE_VEHICLE_TYPES: RideVehicleType[] = ['MOTO', 'CAR_ECONOMY', 'CAR_COMFORT', 'CAR_VIP'];

export interface VehicleTariff {
  /** Prix minimum d'une course (XAF). Couvre les km et minutes « inclus ». */
  minFare: number;
  /** Kilomètres compris dans le prix minimum. */
  includedKm: number;
  /** Minutes comprises dans le prix minimum. */
  includedMin: number;
  /** XAF par km au-delà des km inclus. */
  perKm: number;
  /** XAF par minute au-delà des minutes incluses. */
  perMin: number;
}

export type RideTariffs = Record<RideVehicleType, VehicleTariff>;

export interface PeakWindow {
  start: number;
  end: number;
}

export interface PricingSettings {
  tariffs: RideTariffs;
  /**
   * Prix fixe d'une course VERS un aéroport (XAF), pour les voitures (éco, confort, VIP).
   * 0 = désactivé (le prix suit alors le tarif normal). Voir computeRideQuote.
   */
  airportFare: number;
  /**
   * Commission 237GO en pourcentage du prix, pour un service payé EN ESPÈCES (12 = 12 %).
   * Elle reste volontairement sous celle de Yango au Cameroun (17 à 23 %).
   */
  commissionPercent: number;
  /**
   * Commission pour un service payé PAR LE PORTEFEUILLE (en %). Plus haute qu'en espèces : 237GO
   * paie alors les frais d'encaissement (recharge) et de versement (retrait) de la passerelle.
   */
  walletCommissionPercent: number;
  /** Commission minimale par service (XAF) : évite de gagner presque rien sur une très petite course. 0 = aucun minimum. */
  minCommission: number;
  /**
   * Commission réduite sur les COURSES acceptées pendant les heures de pointe (en %).
   * Incite les chauffeurs à être disponibles aux heures de forte demande, sans coût en argent.
   * On applique toujours la plus basse des deux commissions (jamais plus que la normale).
   */
  peakCommissionPercent: number;
  /** Même chose pour les courses payées par le portefeuille (doit rester au-dessus des frais de passerelle). */
  peakWalletCommissionPercent: number;
  /** Heures de pointe (heure du Cameroun) : [start, end[ en heures entières, ex. 6 à 8 = 6h00-7h59. */
  peakWindows: PeakWindow[];
  /** Alertes envoyées aux chauffeurs libres quand des passagers attendent près d'eux (zones chaudes). */
  hotZoneAlerts: boolean;
  // Réglages affichés dans l'admin mais pas encore appliqués par le serveur :
  loyaltyPointsPerXAF: number;
  bonusRechargeThreshold: number;
  bonusRechargePercent: number;
}

export const DEFAULT_PRICING: PricingSettings = {
  tariffs: {
    MOTO: { minFare: 230, includedKm: 1.5, includedMin: 4, perKm: 59, perMin: 11 },
    CAR_ECONOMY: { minFare: 400, includedKm: 1.8, includedMin: 5, perKm: 90, perMin: 25 },
    // Confort et VIP : mêmes tarifs qu'avant (prix de base + km + minutes, rien d'inclus)
    CAR_COMFORT: { minFare: 1000, includedKm: 0, includedMin: 0, perKm: 450, perMin: 35 },
    CAR_VIP: { minFare: 2000, includedKm: 0, includedMin: 0, perKm: 700, perMin: 50 },
  },
  airportFare: 10000,
  // Rentable (marge positive sur chaque course, y compris en heure de pointe) tout en restant bien
  // sous Yango (17 à 23 %). Détail des calculs : espèces ~ +0,81 x commission, portefeuille ~ 0,86 x commission - 4,5 %.
  commissionPercent: 12,
  walletCommissionPercent: 15,
  minCommission: 50,
  peakCommissionPercent: 8,
  peakWalletCommissionPercent: 11,
  peakWindows: [
    { start: 6, end: 8 },
    { start: 16, end: 19 },
  ],
  hotZoneAlerts: true,
  loyaltyPointsPerXAF: 100,
  bonusRechargeThreshold: 5000,
  // Bonus de recharge : coût direct pour 237GO (en plus des frais de la passerelle). Désactivé par défaut.
  bonusRechargePercent: 0,
};

// ---------- Heures de pointe ----------

/** Le Cameroun est à UTC+1 toute l'année (pas d'heure d'été). */
const LOCAL_UTC_OFFSET_HOURS = 1;

/** Heure locale (0-23) et minutes écoulées depuis minuit, à Douala. */
function localClock(at: Date): { hour: number; minutes: number } {
  const local = new Date(at.getTime() + LOCAL_UTC_OFFSET_HOURS * 3600_000);
  return { hour: local.getUTCHours(), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

export const peakWindowLabel = (w: PeakWindow): string => `${w.start}h–${w.end}h`;

/** Heure locale (0-23) à Douala. */
export function localHour(at: Date = new Date()): number {
  return localClock(at).hour;
}

/** Sommes-nous dans une heure de pointe ? Indique aussi la fenêtre en cours ou la prochaine. */
export function peakStatus(
  settings: PricingSettings,
  at: Date = new Date()
): { active: boolean; current: PeakWindow | null; next: PeakWindow | null } {
  const { hour } = localClock(at);
  const windows = [...settings.peakWindows].sort((a, b) => a.start - b.start);
  const current = windows.find((w) => hour >= w.start && hour < w.end) || null;
  // Prochaine fenêtre : la première qui commence plus tard aujourd'hui, sinon la première de demain
  const next = current ? null : windows.find((w) => w.start > hour) || windows[0] || null;
  return { active: !!current, current, next };
}

/**
 * Commission (en %) applicable à un service à un instant donné.
 * La commission de pointe ne concerne que les COURSES : elles sont attribuées au moment où le
 * chauffeur accepte, c'est ce moment qui compte.
 */
export function commissionPercentAt(
  settings: PricingSettings,
  serviceType?: string,
  at: Date = new Date(),
  paymentMethod?: string
): number {
  // Sans mode de paiement connu : taux « espèces » (le plus bas). Tout paiement électronique = portefeuille.
  const wallet = !!paymentMethod && paymentMethod !== 'CASH';
  const base = wallet ? settings.walletCommissionPercent : settings.commissionPercent;
  const peak = wallet ? settings.peakWalletCommissionPercent : settings.peakCommissionPercent;
  if (serviceType === 'RIDE' && peakStatus(settings, at).active) {
    return Math.min(base, peak);
  }
  return base;
}

/**
 * Montant de la commission (XAF) sur un paiement : pourcentage du mode de paiement, avec un minimum
 * par service, sans jamais dépasser le montant payé.
 */
export function computeCommission(
  settings: PricingSettings,
  amount: number,
  opts?: { serviceType?: string; paymentMethod?: string; at?: Date }
): number {
  if (!(amount > 0)) return 0;
  const percent = commissionPercentAt(settings, opts?.serviceType, opts?.at ?? new Date(), opts?.paymentMethod);
  if (percent <= 0) return 0;
  const raw = Math.round((amount * percent) / 100);
  return Math.min(amount, Math.max(raw, settings.minCommission > 0 ? Math.round(settings.minCommission) : 0));
}

// ---------- Aéroports (prix fixe vers l'aéroport) ----------

export interface Airport {
  name: string;
  lat: number;
  lng: number;
  /** Une destination à moins de ce rayon (km) du point est « l'aéroport ». */
  radiusKm: number;
}

// Coordonnées officielles (metar-taf.com / skybrary). Rayon 2,5 km : couvre le terminal, le parking
// et le point que renvoie la recherche de lieux (OpenStreetMap), sans englober de quartier.
export const AIRPORTS: Airport[] = [
  { name: 'Aéroport de Douala', lat: 4.00608, lng: 9.71948, radiusKm: 2.5 },
  { name: 'Aéroport de Yaoundé-Nsimalen', lat: 3.72256, lng: 11.5533, radiusKm: 2.5 },
];

/** Le prix aéroport ne concerne pas la moto (pas de bagages, accès souvent restreint). */
const AIRPORT_FARE_VEHICLES: RideVehicleType[] = ['CAR_ECONOMY', 'CAR_COMFORT', 'CAR_VIP'];

function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Aéroport situé à ces coordonnées (le plus proche dans son rayon), ou null. */
export function airportAt(lat: number, lng: number): Airport | null {
  let best: { airport: Airport; d: number } | null = null;
  for (const airport of AIRPORTS) {
    const d = distanceKm(lat, lng, airport.lat, airport.lng);
    if (d <= airport.radiusKm && (!best || d < best.d)) best = { airport, d };
  }
  return best ? best.airport : null;
}

/** Durée estimée : 3 minutes par km (inchangé). */
export function estimateDurationMin(distanceKm: number): number {
  return Math.ceil(distanceKm * 3);
}

/** Arrondi aux 10 F supérieurs (sans erreur de virgule flottante). */
function roundUpTo10(value: number): number {
  return Math.ceil(Math.round(value * 100) / 100 / 10) * 10;
}

/** Prix d'une course pour un tarif donné. */
export function computeRidePrice(tariff: VehicleTariff, distanceKm: number, durationMin: number): number {
  const extraKm = Math.max(0, distanceKm - tariff.includedKm);
  const extraMin = Math.max(0, durationMin - tariff.includedMin);
  const raw = tariff.minFare + tariff.perKm * extraKm + tariff.perMin * extraMin;
  return roundUpTo10(raw);
}

/**
 * Prix d'une course : tarif normal, sauf course VERS un aéroport en voiture (prix fixe).
 *
 * Le prix aéroport est un PLANCHER : on garde le plus élevé des deux (prix fixe ou tarif
 * normal). Sans cela, un trajet très long (ex. Yaoundé → aéroport de Douala) coûterait
 * seulement le prix fixe, bien en dessous de son coût réel.
 */
export function computeRideQuote(
  settings: PricingSettings,
  vehicleType: RideVehicleType,
  distanceKm: number,
  durationMin: number,
  dropoff: { lat: number; lng: number }
): { price: number; airport: string | null } {
  const metered = computeRidePrice(settings.tariffs[vehicleType], distanceKm, durationMin);
  if (settings.airportFare > 0 && AIRPORT_FARE_VEHICLES.includes(vehicleType)) {
    const airport = airportAt(dropoff.lat, dropoff.lng);
    if (airport) return { price: Math.max(settings.airportFare, metered), airport: airport.name };
  }
  return { price: metered, airport: null };
}

// ---------- Lecture / écriture des réglages ----------

const SETTINGS_KEY = 'pricingV2';
const CACHE_TTL_MS = 30_000;
let cache: { at: number; value: PricingSettings } | null = null;

const num = (v: unknown, fallback: number, min = 0): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min ? v : fallback;

/** Fenêtre valide : heures entières, début 0-23, fin 1-24, début < fin. */
const isValidWindow = (w: any): w is PeakWindow =>
  !!w && Number.isInteger(w.start) && Number.isInteger(w.end) && w.start >= 0 && w.start <= 23 && w.end >= 1 && w.end <= 24 && w.start < w.end;

/** Fusionne une valeur enregistrée avec les valeurs par défaut (champ invalide = défaut). */
function withDefaults(raw: unknown): PricingSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const tariffs = {} as RideTariffs;
  for (const type of RIDE_VEHICLE_TYPES) {
    const d = DEFAULT_PRICING.tariffs[type];
    const t = (r.tariffs && typeof r.tariffs === 'object' ? r.tariffs[type] : null) || {};
    tariffs[type] = {
      minFare: num(t.minFare, d.minFare),
      includedKm: num(t.includedKm, d.includedKm),
      includedMin: num(t.includedMin, d.includedMin),
      perKm: num(t.perKm, d.perKm),
      perMin: num(t.perMin, d.perMin),
    };
  }
  return {
    tariffs,
    airportFare: num(r.airportFare, DEFAULT_PRICING.airportFare),
    commissionPercent: Math.min(num(r.commissionPercent, DEFAULT_PRICING.commissionPercent), 50),
    walletCommissionPercent: Math.min(num(r.walletCommissionPercent, DEFAULT_PRICING.walletCommissionPercent), 50),
    minCommission: Math.min(num(r.minCommission, DEFAULT_PRICING.minCommission), 1000),
    peakCommissionPercent: Math.min(num(r.peakCommissionPercent, DEFAULT_PRICING.peakCommissionPercent), 50),
    peakWalletCommissionPercent: Math.min(num(r.peakWalletCommissionPercent, DEFAULT_PRICING.peakWalletCommissionPercent), 50),
    peakWindows: Array.isArray(r.peakWindows) ? r.peakWindows.filter(isValidWindow) : DEFAULT_PRICING.peakWindows,
    hotZoneAlerts: typeof r.hotZoneAlerts === 'boolean' ? r.hotZoneAlerts : DEFAULT_PRICING.hotZoneAlerts,
    loyaltyPointsPerXAF: num(r.loyaltyPointsPerXAF, DEFAULT_PRICING.loyaltyPointsPerXAF),
    bonusRechargeThreshold: num(r.bonusRechargeThreshold, DEFAULT_PRICING.bonusRechargeThreshold),
    bonusRechargePercent: num(r.bonusRechargePercent, DEFAULT_PRICING.bonusRechargePercent),
  };
}

export async function getPricingSettings(): Promise<PricingSettings> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: SETTINGS_KEY } });
    const value = withDefaults(row?.value);
    cache = { at: Date.now(), value };
    return value;
  } catch (e) {
    console.error('Lecture des réglages de tarification impossible, valeurs en mémoire/défaut utilisées:', (e as Error).message);
    return cache?.value ?? DEFAULT_PRICING;
  }
}

/**
 * Commission 237GO sous forme de fraction (0.10 pour 10 %).
 * Sans argument : le taux normal. Avec serviceType 'RIDE' : tient compte des heures de pointe.
 */
export async function getCommissionRate(opts?: { serviceType?: string; at?: Date; paymentMethod?: string }): Promise<number> {
  const settings = await getPricingSettings();
  return commissionPercentAt(settings, opts?.serviceType, opts?.at, opts?.paymentMethod) / 100;
}

/** Commission en XAF sur un montant (voir computeCommission). */
export async function getCommissionAmount(
  amount: number,
  opts?: { serviceType?: string; paymentMethod?: string; at?: Date }
): Promise<number> {
  return computeCommission(await getPricingSettings(), amount, opts);
}

export function invalidatePricingCache(): void {
  cache = null;
}

// Plages acceptées à l'enregistrement : empêchent une faute de frappe (ex. 100000 F le km).
const LIMITS: Record<keyof VehicleTariff, { min: number; max: number; label: string }> = {
  minFare: { min: 0, max: 100_000, label: 'Prix minimum' },
  includedKm: { min: 0, max: 100, label: 'Km inclus' },
  includedMin: { min: 0, max: 600, label: 'Minutes incluses' },
  perKm: { min: 0, max: 10_000, label: 'Tarif au km' },
  perMin: { min: 0, max: 1_000, label: 'Tarif à la minute' },
};
const TYPE_LABELS: Record<RideVehicleType, string> = {
  MOTO: 'Moto', CAR_ECONOMY: 'Économique', CAR_COMFORT: 'Confort', CAR_VIP: 'VIP',
};

/** Valide ce que l'admin envoie. Renvoie le réglage nettoyé ou un message d'erreur lisible. */
export function validatePricingInput(input: unknown): { value?: PricingSettings; error?: string } {
  const r = input as Record<string, any> | null;
  if (!r || typeof r !== 'object' || !r.tariffs || typeof r.tariffs !== 'object') {
    return { error: 'Tarifs manquants' };
  }
  const value = withDefaults({});
  for (const type of RIDE_VEHICLE_TYPES) {
    const t = r.tariffs[type];
    if (!t || typeof t !== 'object') return { error: `Tarif ${TYPE_LABELS[type]} manquant` };
    for (const field of Object.keys(LIMITS) as (keyof VehicleTariff)[]) {
      const v = Number(t[field]);
      const { min, max, label } = LIMITS[field];
      if (!Number.isFinite(v) || v < min || v > max) {
        return { error: `${TYPE_LABELS[type]} : « ${label} » doit être entre ${min} et ${max}` };
      }
      value.tariffs[type][field] = v;
    }
  }
  const commission = Number(r.commissionPercent);
  if (!Number.isFinite(commission) || commission < 0 || commission > 50) {
    return { error: 'La commission doit être entre 0 et 50 %' };
  }
  value.commissionPercent = commission;

  // Commission par portefeuille et minimum par service (absents = valeurs par défaut)
  const walletCommission = r.walletCommissionPercent === undefined || r.walletCommissionPercent === null
    ? DEFAULT_PRICING.walletCommissionPercent
    : Number(r.walletCommissionPercent);
  if (!Number.isFinite(walletCommission) || walletCommission < 0 || walletCommission > 50) {
    return { error: 'La commission portefeuille doit être entre 0 et 50 %' };
  }
  value.walletCommissionPercent = walletCommission;
  const minCommission = r.minCommission === undefined || r.minCommission === null
    ? DEFAULT_PRICING.minCommission
    : Number(r.minCommission);
  if (!Number.isFinite(minCommission) || minCommission < 0 || minCommission > 1000) {
    return { error: 'La commission minimale doit être entre 0 et 1 000 F' };
  }
  value.minCommission = minCommission;

  // Heures de pointe : commission réduite + fenêtres horaires (absentes = valeurs par défaut)
  const peakCommission = r.peakCommissionPercent === undefined || r.peakCommissionPercent === null
    ? DEFAULT_PRICING.peakCommissionPercent
    : Number(r.peakCommissionPercent);
  if (!Number.isFinite(peakCommission) || peakCommission < 0 || peakCommission > 50) {
    return { error: 'La commission des heures de pointe doit être entre 0 et 50 %' };
  }
  value.peakCommissionPercent = peakCommission;
  const peakWalletCommission = r.peakWalletCommissionPercent === undefined || r.peakWalletCommissionPercent === null
    ? DEFAULT_PRICING.peakWalletCommissionPercent
    : Number(r.peakWalletCommissionPercent);
  if (!Number.isFinite(peakWalletCommission) || peakWalletCommission < 0 || peakWalletCommission > 50) {
    return { error: 'La commission de pointe (portefeuille) doit être entre 0 et 50 %' };
  }
  value.peakWalletCommissionPercent = peakWalletCommission;
  if (r.peakWindows !== undefined && r.peakWindows !== null) {
    if (!Array.isArray(r.peakWindows) || r.peakWindows.length > 4 || !r.peakWindows.every(isValidWindow)) {
      return { error: 'Heures de pointe invalides : « de » entre 0 et 23, « à » entre 1 et 24, et « de » avant « à »' };
    }
    value.peakWindows = r.peakWindows.map((w: PeakWindow) => ({ start: w.start, end: w.end }));
  }

  if (r.hotZoneAlerts !== undefined && r.hotZoneAlerts !== null) {
    if (typeof r.hotZoneAlerts !== 'boolean') return { error: 'Alertes des zones chaudes : valeur invalide' };
    value.hotZoneAlerts = r.hotZoneAlerts;
  }

  // Prix aéroport : absent = valeur par défaut ; 0 = désactivé ; sinon entre 1 000 et 200 000 F
  const airportFare = r.airportFare === undefined || r.airportFare === null ? DEFAULT_PRICING.airportFare : Number(r.airportFare);
  if (!Number.isFinite(airportFare) || airportFare < 0 || airportFare > 200_000 || (airportFare > 0 && airportFare < 1000)) {
    return { error: 'Le prix aéroport doit être 0 (désactivé) ou entre 1 000 et 200 000 F' };
  }
  value.airportFare = airportFare;
  value.loyaltyPointsPerXAF = num(Number(r.loyaltyPointsPerXAF), DEFAULT_PRICING.loyaltyPointsPerXAF);
  value.bonusRechargeThreshold = num(Number(r.bonusRechargeThreshold), DEFAULT_PRICING.bonusRechargeThreshold);
  value.bonusRechargePercent = num(Number(r.bonusRechargePercent), DEFAULT_PRICING.bonusRechargePercent);
  return { value };
}

export async function savePricingSettings(value: PricingSettings): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: SETTINGS_KEY },
    create: { key: SETTINGS_KEY, value: value as any },
    update: { value: value as any },
  });
  invalidatePricingCache();
}
