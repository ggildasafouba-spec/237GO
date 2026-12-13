/**
 * ANNONCES : l'admin envoie une notification à un groupe d'utilisateurs
 * (tous, passagers, chauffeurs, marchands, comptes sans email…).
 *
 * Chaque destinataire reçoit :
 *  - une notification enregistrée dans son compte (historique) ;
 *  - un push sur son téléphone s'il a autorisé les notifications (token Expo).
 * Les envois Expo se font par paquets de 100 (limite de leur API).
 */
import axios from 'axios';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_CHUNK = 100;
/** Garde-fou : une annonce ne part jamais à plus de personnes que cela d'un coup. */
export const MAX_RECIPIENTS = 20000;

export type AudienceId = 'ALL' | 'PASSENGERS' | 'DRIVERS' | 'DRIVERS_PENDING' | 'MERCHANTS' | 'NO_EMAIL' | 'ME';

export const AUDIENCES: { id: AudienceId; label: string; hint: string }[] = [
  { id: 'ALL', label: 'Tous les utilisateurs', hint: 'Passagers, chauffeurs et marchands' },
  { id: 'PASSENGERS', label: 'Passagers', hint: 'Comptes passagers' },
  { id: 'DRIVERS', label: 'Chauffeurs validés', hint: 'Chauffeurs approuvés par l\'équipe' },
  { id: 'DRIVERS_PENDING', label: 'Chauffeurs en attente', hint: 'Dossier déposé, pas encore validé' },
  { id: 'MERCHANTS', label: 'Marchands', hint: 'Comptes marchands' },
  { id: 'NO_EMAIL', label: 'Comptes sans email', hint: 'Pour leur demander d\'ajouter un email' },
  { id: 'ME', label: 'Moi seulement (test)', hint: 'Pour voir le rendu avant l\'envoi' },
];

export const isAudience = (v: unknown): v is AudienceId => AUDIENCES.some((a) => a.id === v);

/** Condition de sélection des destinataires (comptes actifs, jamais les administrateurs). */
export function audienceWhere(audience: AudienceId, adminId: string): Prisma.UserWhereInput {
  const base: Prisma.UserWhereInput = { isActive: true, role: { not: 'ADMIN' } };
  switch (audience) {
    case 'PASSENGERS': return { ...base, role: 'PASSENGER' };
    case 'DRIVERS': return { ...base, role: 'DRIVER' };
    case 'DRIVERS_PENDING': return { ...base, driverProfile: { is: { verificationStatus: 'PENDING' } } };
    case 'MERCHANTS': return { ...base, role: 'MERCHANT' };
    case 'NO_EMAIL': return { ...base, email: null };
    case 'ME': return { id: adminId };
    default: return base;
  }
}

const HAS_PUSH: Prisma.UserWhereInput = { pushToken: { startsWith: 'Expo' } };

/** Nombre de personnes par groupe, et combien sont joignables par notification sur leur téléphone. */
export async function audienceCounts(adminId: string) {
  return Promise.all(
    AUDIENCES.map(async (a) => {
      const where = audienceWhere(a.id, adminId);
      const [total, withPush] = await Promise.all([
        prisma.user.count({ where }),
        prisma.user.count({ where: { AND: [where, HAS_PUSH] } }),
      ]);
      return { ...a, total, withPush };
    })
  );
}

export async function sendAnnouncement(input: { audience: AudienceId; title: string; body: string; adminId: string }) {
  const { audience, title, body, adminId } = input;
  const users = await prisma.user.findMany({
    where: audienceWhere(audience, adminId),
    select: { id: true, pushToken: true },
    take: MAX_RECIPIENTS + 1,
  });
  if (users.length > MAX_RECIPIENTS) {
    throw new Error(`Trop de destinataires (plus de ${MAX_RECIPIENTS}). Choisissez un groupe plus petit.`);
  }

  // 1) Historique dans chaque compte
  if (users.length > 0) {
    await prisma.notification.createMany({
      data: users.map((u) => ({ userId: u.id, title, body, type: 'announcement' })),
    });
  }

  // 2) Push sur les téléphones, par paquets de 100
  const tokens = users.map((u) => u.pushToken).filter((t): t is string => !!t && t.startsWith('Expo'));
  let pushed = 0;
  for (let i = 0; i < tokens.length; i += EXPO_CHUNK) {
    const chunk = tokens.slice(i, i + EXPO_CHUNK);
    try {
      const res = await axios.post(
        EXPO_PUSH_URL,
        chunk.map((to) => ({ to, title, body, sound: 'default', priority: 'high', data: { type: 'announcement' } })),
        { headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, timeout: 15000 }
      );
      const results: { status?: string }[] = Array.isArray(res.data?.data) ? res.data.data : [];
      pushed += results.filter((r) => r.status === 'ok').length;
    } catch (e) {
      console.error('Annonce : paquet push échoué (non bloquant):', (e as Error).message);
    }
  }

  const record = await prisma.announcement.create({
    data: { title, body, audience, recipients: users.length, pushed, sentById: adminId },
  });
  return { id: record.id, recipients: users.length, pushed };
}
