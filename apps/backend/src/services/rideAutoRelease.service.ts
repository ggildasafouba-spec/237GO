/**
 * LIBÉRATION AUTOMATIQUE DU PAIEMENT D'UNE COURSE POUR UN PROCHE
 *
 * Quand on commande pour un proche, le payeur est souvent à l'étranger : on ne peut pas compter
 * sur lui pour confirmer l'arrivée tout de suite. 30 minutes après la fin de la course (confirmée
 * par le chauffeur), le paiement est libéré tout seul, sauf si le payeur a ouvert un litige
 * (le séquestre est alors « DISPUTED » et n'est plus concerné).
 */
import type { Server } from 'socket.io';
import { prisma } from '../lib/prisma';
import { confirmSide } from './escrow.service';
import { sendPushNotification } from './notification.service';

export const AUTO_RELEASE_DELAY_MS = 30 * 60 * 1000;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

export async function runRideAutoRelease(io: Server, now = new Date()): Promise<number> {
  // Séquestres de courses terminées par le chauffeur et pas encore validées par le payeur
  const waiting = await prisma.escrow.findMany({
    where: { serviceType: 'RIDE', status: 'HELD', providerConfirmed: true, clientConfirmed: false },
    select: { id: true, serviceId: true, payerId: true, payeeId: true },
    take: 200,
  });
  if (waiting.length === 0) return 0;

  const cutoff = new Date(now.getTime() - AUTO_RELEASE_DELAY_MS);
  const rides = await prisma.ride.findMany({
    where: {
      id: { in: waiting.map((e) => e.serviceId) },
      riderPhone: { not: null },
      status: 'COMPLETED',
      completedAt: { lte: cutoff },
    },
    select: { id: true, riderName: true },
  });
  const byId = new Map(rides.map((r) => [r.id, r]));

  let released = 0;
  for (const escrow of waiting) {
    const ride = byId.get(escrow.serviceId);
    if (!ride) continue;
    try {
      const result = await confirmSide('RIDE', ride.id, 'client', escrow.payerId);
      if (result.status === 'RELEASED') {
        released++;
        io.to(`user:${escrow.payeeId}`).emit('ride_payment_released', { rideId: ride.id });
        await sendPushNotification({
          userId: escrow.payerId,
          title: '✅ Course terminée, paiement versé',
          body: `La course de ${ride.riderName || 'votre proche'} s'est bien terminée : le chauffeur a été payé.`,
          type: 'ride',
          data: { rideId: ride.id },
        }).catch(() => {});
      }
    } catch (e) {
      console.error(`Libération automatique de la course ${ride.id} échouée:`, (e as Error).message);
    }
  }
  return released;
}

/** Lance le contrôle périodique (appelé une fois au démarrage du serveur). */
export function startRideAutoRelease(io: Server): void {
  const timer = setInterval(() => {
    runRideAutoRelease(io).catch((e) => console.error('Libération automatique échouée:', (e as Error).message));
  }, CHECK_INTERVAL_MS);
  timer.unref?.();
}
