/**
 * ALERTES « ZONE CHAUDE » : prévient les chauffeurs LIBRES quand des passagers attendent près d'eux.
 *
 * Toutes les 3 minutes, pour chaque type de véhicule, on repère les zones où au moins 3 passagers
 * attendent un chauffeur ET où il y a moins de chauffeurs en ligne que de passagers. On alerte alors
 * les chauffeurs en ligne, libres et proches (pas déjà dans la zone), les plus proches d'abord, en
 * nombre limité : sinon toute la ville se précipiterait au même endroit.
 *
 * Garde-fous contre le harcèlement : un chauffeur reçoit au plus une alerte toutes les 30 minutes,
 * jamais la nuit (de 5 h à 22 h seulement), et l'administrateur peut tout couper dans Paramètres.
 *
 * L'état « déjà alerté » est en mémoire : le serveur tourne en un seul exemplaire (1 replica).
 * Avec plusieurs exemplaires, il faudrait le déplacer en base.
 */
import type { Server } from 'socket.io';
import { prisma } from '../lib/prisma';
import { computeHotZones } from '../lib/hotZones';
import { getPricingSettings, localHour, peakStatus } from '../lib/pricingSettings';
import { sendPushNotification } from './notification.service';

const CHECK_INTERVAL_MS = 3 * 60 * 1000;
const ACTIVE_FROM_HOUR = 5;   // pas d'alerte avant 5 h
const ACTIVE_TO_HOUR = 22;    // ni à partir de 22 h
const MIN_WAITING = 3;        // passagers qui attendent, au minimum, pour qu'une zone mérite une alerte
const MIN_DISTANCE_KM = 1.5;  // un chauffeur déjà dans la zone n'est pas alerté
const MAX_DRIVERS_PER_ZONE = 10;
const DRIVER_COOLDOWN_MS = 30 * 60 * 1000;
const RADIUS_KM: Record<string, number> = { MOTO: 5, CAR_ECONOMY: 8, CAR_COMFORT: 8, CAR_VIP: 8 };
const VEHICLE_TYPES = ['MOTO', 'CAR_ECONOMY', 'CAR_COMFORT', 'CAR_VIP'];
const BUSY_STATUSES = ['ACCEPTED', 'DRIVER_ARRIVING', 'IN_PROGRESS'] as const;

const lastAlert = new Map<string, number>(); // chauffeur -> dernier envoi

function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Un passage de contrôle. `now` est injectable pour les tests. */
export async function runHotZoneAlerts(io: Server, now: Date = new Date()): Promise<{ zones: number; alerted: number }> {
  const result = { zones: 0, alerted: 0 };

  const settings = await getPricingSettings();
  if (!settings.hotZoneAlerts) return result;
  const hour = localHour(now);
  if (hour < ACTIVE_FROM_HOUR || hour >= ACTIVE_TO_HOUR) return result;

  for (const [driverId, at] of lastAlert) {
    if (now.getTime() - at > DRIVER_COOLDOWN_MS) lastAlert.delete(driverId);
  }

  // Heure de pointe : on le rappelle dans le message (commission réduite)
  const peak = peakStatus(settings, now);
  const reducedPeak = peak.active && settings.peakCommissionPercent < settings.commissionPercent;

  for (const vehicleType of VEHICLE_TYPES) {
    const hot = (await computeHotZones(vehicleType, now)).filter((z) => z.waiting >= MIN_WAITING && z.drivers < z.waiting);
    if (hot.length === 0) continue;
    result.zones += hot.length;

    const online = await prisma.driverProfile.findMany({
      where: {
        isOnline: true,
        vehicleType: vehicleType as any,
        verificationStatus: 'VERIFIED',
        currentLat: { not: null },
        currentLng: { not: null },
      },
      select: { userId: true, currentLat: true, currentLng: true },
    });
    if (online.length === 0) continue;

    const busyRows = await prisma.ride.findMany({
      where: { driverId: { in: online.map((d) => d.userId) }, status: { in: [...BUSY_STATUSES] } },
      select: { driverId: true },
    });
    const busy = new Set(busyRows.map((r) => r.driverId));
    let free = online.filter((d) => !busy.has(d.userId) && !lastAlert.has(d.userId));

    for (const zone of hot) {
      // Combien de chauffeurs manquent ? On en prévient un peu plus (tous n'iront pas).
      const need = Math.min(MAX_DRIVERS_PER_ZONE, (zone.waiting - zone.drivers) * 2);
      const radius = RADIUS_KM[vehicleType] || 8;
      const picked = free
        .map((d) => ({ d, km: distanceKm(d.currentLat as number, d.currentLng as number, zone.lat, zone.lng) }))
        .filter((x) => x.km >= MIN_DISTANCE_KM && x.km <= radius)
        .sort((a, b) => a.km - b.km)
        .slice(0, need);

      for (const { d, km } of picked) {
        free = free.filter((x) => x.userId !== d.userId); // une seule alerte par chauffeur et par passage
        lastAlert.set(d.userId, now.getTime());
        const distance = Math.round(km * 10) / 10;
        const waitingText = `${zone.waiting} passager${zone.waiting > 1 ? 's attendent' : ' attend'} un chauffeur`;
        const driversText = zone.drivers === 0 ? 'aucun chauffeur en ligne' : `${zone.drivers} chauffeur${zone.drivers > 1 ? 's' : ''} en ligne`;
        const peakText = reducedPeak ? ` Heure de pointe : commission ${Math.min(settings.peakCommissionPercent, settings.commissionPercent)} %.` : '';

        io.to(`user:${d.userId}`).emit('hot_zone_alert', {
          zone: zone.name,
          lat: zone.lat,
          lng: zone.lng,
          waiting: zone.waiting,
          drivers: zone.drivers,
          distanceKm: distance,
          level: zone.level,
          peak: reducedPeak,
        });
        await sendPushNotification({
          userId: d.userId,
          title: `📍 Forte demande à ${zone.name}`,
          body: `${waitingText}, ${driversText}. À ${distance} km de vous.${peakText}`,
          type: 'driver',
          data: { kind: 'hot_zone', lat: zone.lat, lng: zone.lng },
        }).catch(() => {});
        result.alerted++;
      }
    }
  }
  return result;
}

/** Lance le contrôle périodique (appelé une fois au démarrage du serveur). */
export function startHotZoneAlerts(io: Server): void {
  const timer = setInterval(() => {
    runHotZoneAlerts(io).catch((e) => console.error('Alertes zones chaudes échouées:', (e as Error).message));
  }, CHECK_INTERVAL_MS);
  timer.unref?.(); // ne retient pas l'arrêt du serveur
}
