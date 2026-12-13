import { Router, Response } from 'express';
import { Prisma } from '@prisma/client';
import { audienceCounts, sendAnnouncement, isAudience } from '../services/announcement.service';
import { prisma } from '../lib/prisma';
import { authenticate, authorize, AuthRequest, invalidateUserCache } from '../middleware/auth.middleware';
import { revokeAllSessions } from '../lib/session';
import {
  signedDocUrl,
  withSignedDocs,
  DRIVER_DOC_FIELDS,
  MERCHANT_DOC_FIELDS,
  VEHICLE_DOC_FIELDS,
} from '../lib/privateDocs';
import { generateOtp, hashOtp } from '../lib/security';

// Documents d'identité : l'admin reçoit des liens temporaires (15 min), jamais l'adresse du fichier
const signDriverDocs = <T extends { userId: string }>(d: T): T => withSignedDocs(d, d.userId, DRIVER_DOC_FIELDS);
const signMerchantDocs = <T extends { userId: string }>(m: T): T => withSignedDocs(m, m.userId, MERCHANT_DOC_FIELDS);
const signVehicleDocs = <T extends { ownerId: string }>(v: T): T => withSignedDocs(v, v.ownerId, VEHICLE_DOC_FIELDS);
import { releaseFunds, refundFunds } from '../services/escrow.service';
import { sendPushNotification } from '../services/notification.service';
import { aiVision, aiChat, isAiConfigured, parseAiJson, parseAiConfidence, AiResponseError } from '../services/ai.service';
import { importMenu } from '../lib/menuImport';
import { AppError } from '../middleware/error.middleware';
import { getPricingSettings, getCommissionRate, validatePricingInput, savePricingSettings } from '../lib/pricingSettings';

const router = Router();

// Middleware admin
router.use(authenticate);
router.use(authorize('ADMIN'));

// Stats globales
router.get('/stats', async (_req: AuthRequest, res: Response) => {
  try {
    const [
      totalUsers,
      totalDrivers,
      totalRides,
      totalDeliveries,
      activeRides,
      pendingDrivers,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.driverProfile.count({ where: { verificationStatus: 'VERIFIED' } }),
      prisma.ride.count(),
      prisma.delivery.count(),
      prisma.ride.count({ where: { status: { in: ['PENDING', 'ACCEPTED', 'IN_PROGRESS'] } } }),
      prisma.driverProfile.count({ where: { verificationStatus: 'PENDING' } }),
    ]);

    // Courses d'aujourd'hui
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayRides = await prisma.ride.count({
      where: { createdAt: { gte: today } },
    });

    // Revenus totaux
    const completedRides = await prisma.ride.aggregate({
      _sum: { finalPrice: true, estimatedPrice: true },
      where: { status: 'COMPLETED' },
    });
    const totalRevenue = completedRides._sum.finalPrice || completedRides._sum.estimatedPrice || 0;

    res.json({
      success: true,
      data: {
        totalUsers,
        totalDrivers,
        totalRides,
        totalDeliveries,
        activeRides,
        pendingDrivers,
        todayRides,
        totalRevenue,
      },
    });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Liste des utilisateurs
router.get('/users', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', limit = '50', role, search } = req.query;
    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

    const where: Record<string, unknown> = {};
    if (role && role !== 'ALL') where.role = role;
    if (search) {
      where.OR = [
        { firstName: { contains: search as string, mode: 'insensitive' } },
        { lastName: { contains: search as string, mode: 'insensitive' } },
        { phone: { contains: search as string } },
      ];
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit as string),
        select: {
          id: true, phone: true, firstName: true, lastName: true,
          role: true, isActive: true, createdAt: true, language: true,
          // Compteur d'annulations tardives (chauffeur avait accepté)
          _count: { select: { ridesAsPassenger: true } },
        },
      }),
      prisma.user.count({ where }),
    ]);

    // Récupérer les annulations tardives pour chaque utilisateur
    const userIds = users.map((u) => u.id);
    const cancelCounts = await prisma.ride.groupBy({
      by: ['passengerId'],
      where: {
        passengerId: { in: userIds },
        status: 'CANCELLED',
        driverId: { not: null },
      },
      _count: { _all: true },
    });
    const cancelMap = Object.fromEntries(cancelCounts.map((c) => [c.passengerId, c._count._all]));

    const enriched = users.map((u) => ({
      ...u,
      cancelCount: cancelMap[u.id] || 0,
    }));

    res.json({ success: true, data: { users: enriched, total, page: parseInt(page as string) } });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Activer/Désactiver un utilisateur
router.patch('/users/:id/toggle', async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ success: false, message: 'Utilisateur non trouvé' });

    await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive: !user.isActive },
    });
    // Effet immédiat : le compte désactivé ne doit pas rester valide dans le cache d'authentification
    invalidateUserCache(req.params.id);
    // … ni garder une connexion temps réel ouverte (chauffeur en ligne, etc.)
    if (user.isActive) {
      try { req.app.get('io')?.in(`user:${req.params.id}`).disconnectSockets(true); } catch { /* aucune */ }
    }

    res.json({ success: true, message: `Utilisateur ${user.isActive ? 'désactivé' : 'activé'}` });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// MOT DE PASSE OUBLIÉ via le support WhatsApp (comptes sans email) : l'admin génère un code
// et l'envoie lui-même par WhatsApp, UNIQUEMENT au numéro du compte (vérifié par l'admin).
// Le code n'est montré qu'à l'admin ; valable 15 minutes, 5 essais maximum.
router.post('/users/:id/reset-code', async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, phone: true, firstName: true, lastName: true, role: true, isActive: true },
    });
    if (!user) return res.status(404).json({ success: false, message: 'Utilisateur non trouvé' });
    // Jamais pour un administrateur : un admin piraté ne doit pas pouvoir prendre les autres comptes admin
    if (user.role === 'ADMIN') {
      return res.status(403).json({ success: false, message: 'Impossible pour un compte administrateur' });
    }
    if (!user.isActive) {
      return res.status(400).json({ success: false, message: 'Compte désactivé : réactivez-le d\'abord' });
    }
    const code = generateOtp();
    await prisma.user.update({
      where: { id: user.id },
      data: { resetOtp: hashOtp(user.id, 'reset', code), resetOtpExpiry: new Date(Date.now() + 15 * 60 * 1000), resetOtpAttempts: 0 },
    });
    console.log(`🔑 Code de réinitialisation généré par l'admin ${req.user!.id} pour ${user.id}`);
    res.json({
      success: true,
      message: 'Code généré',
      data: { code, expiresInMinutes: 15, phone: user.phone, name: `${user.firstName} ${user.lastName}` },
    });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Déconnecter de force tous les appareils d'un compte (compte suspect, téléphone volé…).
// Le compte reste actif : la personne peut se reconnecter avec son mot de passe.
router.post('/users/:id/logout-all', async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!user) return res.status(404).json({ success: false, message: 'Utilisateur non trouvé' });
    await revokeAllSessions(user.id, req.app.get('io'));
    res.json({ success: true, message: 'Tous les appareils de ce compte ont été déconnectés' });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Supprimer définitivement un utilisateur (nettoie d'abord ses données liées).
// Protégé : on ne supprime pas un ADMIN, ni soi-même.
router.delete('/users/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.params.id;
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return res.status(404).json({ success: false, message: 'Utilisateur non trouvé' });

    if (user.role === 'ADMIN') {
      return res.status(400).json({ success: false, message: 'Impossible de supprimer un administrateur' });
    }
    if (req.user!.id === userId) {
      return res.status(400).json({ success: false, message: 'Vous ne pouvez pas supprimer votre propre compte' });
    }

    // Récupérer le wallet pour effacer ses transactions
    const wallet = await prisma.wallet.findUnique({ where: { userId } });

    // Nettoyer les données liées puis supprimer l'utilisateur, en une transaction.
    await prisma.$transaction(async (tx) => {
      if (wallet) {
        await tx.transaction.deleteMany({ where: { walletId: wallet.id } });
        await tx.wallet.delete({ where: { id: wallet.id } });
      }
      await tx.loyaltyPoints.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.emergencyContact.deleteMany({ where: { userId } });
      await tx.message.deleteMany({
        where: { OR: [{ senderId: userId }, { receiverId: userId }] },
      });
      await tx.rating.deleteMany({
        where: { OR: [{ raterId: userId }, { ratedId: userId }] },
      });
      await tx.user.delete({ where: { id: userId } });
    });
    invalidateUserCache(userId);

    res.json({ success: true, message: `Compte "${user.firstName} ${user.lastName}" supprimé` });
  } catch (error: any) {
    // Souvent une contrainte de clé étrangère (l'utilisateur a des courses, véhicules, etc.)
    console.error('Suppression utilisateur:', error?.message || error);
    res.status(409).json({
      success: false,
      message: "Impossible de supprimer : ce compte a des activités liées (courses, véhicules...). Désactivez-le plutôt.",
    });
  }
});

// Véhicules de location en attente de vérification
// Liste des véhicules de location (filtrable par statut de vérification)
router.get('/vehicles', async (req: AuthRequest, res: Response) => {
  try {
    const { status } = req.query;
    const where: Record<string, unknown> = {};
    if (status) where.verificationStatus = status;

    const vehicles = await prisma.vehicle.findMany({
      where,
      include: { owner: { select: { firstName: true, lastName: true, phone: true } } },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: vehicles.map(signVehicleDocs) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

router.get('/vehicles/pending', async (_req: AuthRequest, res: Response) => {
  try {
    const vehicles = await prisma.vehicle.findMany({
      where: { verificationStatus: 'PENDING' },
      include: { owner: { select: { firstName: true, lastName: true, phone: true } } },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: vehicles.map(signVehicleDocs) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

router.patch('/vehicles/:id/verify', async (req: AuthRequest, res: Response) => {
  try {
    const { status, reason } = req.body;
    if (!['VERIFIED', 'REJECTED'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Statut invalide' });
    }

    const vehicle = await prisma.vehicle.update({
      where: { id: req.params.id },
      data: {
        verificationStatus: status,
        rejectionReason: reason || null,
        isAvailable: status === 'VERIFIED',
      },
      include: { owner: { select: { firstName: true, lastName: true, phone: true } } },
    });

    res.json({
      success: true,
      message: `Véhicule ${status === 'VERIFIED' ? 'approuvé' : 'rejeté'}`,
      data: signVehicleDocs(vehicle),
    });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Chauffeurs en attente de vérification
router.get('/drivers/pending', async (_req: AuthRequest, res: Response) => {
  try {
    const drivers = await prisma.driverProfile.findMany({
      where: { verificationStatus: 'PENDING' },
      include: { user: { select: { firstName: true, lastName: true, phone: true } } },
      orderBy: { createdAt: 'asc' },
    });

    res.json({ success: true, data: drivers.map(signDriverDocs) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Tous les chauffeurs (filtrable par statut de vérification / en ligne)
router.get('/drivers', async (req: AuthRequest, res: Response) => {
  try {
    const { status, online } = req.query;
    const where: Record<string, unknown> = {};
    if (status) where.verificationStatus = status;
    if (online === 'true') where.isOnline = true;

    const drivers = await prisma.driverProfile.findMany({
      where,
      include: { user: { select: { firstName: true, lastName: true, phone: true } } },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: drivers.map(signDriverDocs) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Approuver/Rejeter un chauffeur
router.patch('/drivers/:id/verify', async (req: AuthRequest, res: Response) => {
  try {
    const { status } = req.body; // 'VERIFIED', 'REJECTED', ou 'PENDING' (retirer la validation)
    if (!['VERIFIED', 'REJECTED', 'PENDING'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Statut invalide' });
    }

    const io = req.app.get('io');

    // RETIRER LA VALIDATION : un chauffeur validé repasse « en attente » (documents à revérifier).
    // Il n'est plus en ligne, ne reçoit plus de courses ni de livraisons, et redevient passager
    // jusqu'à une nouvelle décision (Approuver ou Rejeter).
    if (status === 'PENDING') {
      const current = await prisma.driverProfile.findUnique({
        where: { id: req.params.id },
        select: { userId: true, verificationStatus: true },
      });
      if (!current) {
        return res.status(404).json({ success: false, message: 'Chauffeur non trouvé' });
      }
      if (current.verificationStatus !== 'VERIFIED') {
        return res.status(409).json({ success: false, message: 'Seul un chauffeur validé peut repasser en attente' });
      }

      // Pas pendant une course ou une livraison : le chauffeur ne pourrait plus la terminer,
      // et le client resterait bloqué.
      const activeJobs = () => Promise.all([
        prisma.ride.count({ where: { driverId: current.userId, status: { in: ['ACCEPTED', 'DRIVER_ARRIVING', 'IN_PROGRESS'] } } }),
        prisma.delivery.count({ where: { driverId: current.userId, status: { in: ['ACCEPTED', 'PICKING_UP', 'IN_TRANSIT'] } } }),
      ]).then(([rides, deliveries]) => rides + deliveries);
      const busyMessage = 'Ce chauffeur a une course ou une livraison en cours. Attendez qu\'elle se termine (ou annulez-la) avant de retirer sa validation.';
      if ((await activeJobs()) > 0) {
        return res.status(409).json({ success: false, message: busyMessage });
      }

      await prisma.driverProfile.update({
        where: { id: req.params.id },
        data: { verificationStatus: 'PENDING', isOnline: false },
      });
      await prisma.user.update({ where: { id: current.userId }, data: { role: 'PASSENGER' } }).catch(() => {});
      invalidateUserCache(current.userId);

      // Une demande acceptée à la même seconde : on annule le retrait plutôt que de bloquer le client
      if ((await activeJobs()) > 0) {
        await prisma.driverProfile.update({ where: { id: req.params.id }, data: { verificationStatus: 'VERIFIED' } });
        await prisma.user.update({ where: { id: current.userId }, data: { role: 'DRIVER' } }).catch(() => {});
        invalidateUserCache(current.userId);
        return res.status(409).json({ success: false, message: busyMessage });
      }

      // Ses offres de prix en attente ne doivent plus pouvoir être choisies par un passager
      await prisma.rideOffer.updateMany({ where: { driverId: current.userId, status: 'PENDING' }, data: { status: 'EXPIRED' } });

      io.to(`user:${current.userId}`).emit('driver_verified', { status: 'PENDING' });
      await sendPushNotification({
        userId: current.userId,
        title: 'Votre compte chauffeur est en cours de revérification',
        body: 'L\'équipe 237GO revérifie vos documents. Vous ne recevez plus de courses en attendant. Nous reviendrons vers vous.',
        type: 'driver',
      }).catch(() => {});
      // Coupe sa connexion temps réel : il se reconnecte avec son nouveau rôle, et ses positions
      // ne le remettent plus « en ligne » (le serveur renvoie sinon sa position à toute nouvelle course).
      io.in(`user:${current.userId}`).disconnectSockets(true);

      return res.json({ success: true, message: 'Validation retirée : le chauffeur est repassé en attente' });
    }

    const profile = await prisma.driverProfile.update({
      where: { id: req.params.id },
      data: { verificationStatus: status },
    });

    // À l'approbation : attribuer le rôle DRIVER à l'utilisateur
    if (status === 'VERIFIED') {
      await prisma.user.update({
        where: { id: profile.userId },
        data: { role: 'DRIVER' },
      });
      invalidateUserCache(profile.userId);
      io.to(`user:${profile.userId}`).emit('driver_verified', { status: 'VERIFIED' });
      await sendPushNotification({
        userId: profile.userId,
        title: '✅ Compte chauffeur approuvé !',
        body: 'Félicitations ! Vous pouvez maintenant accepter des courses sur 237GO.',
        type: 'driver',
      });
    } else if (status === 'REJECTED') {
      // Au rejet : s'assurer que l'utilisateur n'a pas le rôle DRIVER
      await prisma.user.update({
        where: { id: profile.userId },
        data: { role: 'PASSENGER' },
      }).catch(() => {});
      invalidateUserCache(profile.userId);
      io.to(`user:${profile.userId}`).emit('driver_verified', { status: 'REJECTED' });
      await sendPushNotification({
        userId: profile.userId,
        title: 'Demande chauffeur refusée',
        body: 'Votre demande n\'a pas été approuvée. Contactez le support pour plus d\'informations.',
        type: 'driver',
      });
    }

    res.json({ success: true, message: `Chauffeur ${status === 'VERIFIED' ? 'approuvé' : 'rejeté'}` });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Corriger les numéros de permis / CNI d'un chauffeur (faute de frappe à la saisie)
router.patch('/drivers/:id/numbers', async (req: AuthRequest, res: Response) => {
  try {
    const NUMBER_RE = /^[\p{L}\p{N}][\p{L}\p{N} \-\/.]*$/u;
    const labels: Record<string, string> = { licenseNumber: 'Permis', cniNumber: 'CNI' };
    const body = req.body || {};
    const changes: Record<string, string> = {};
    for (const field of ['licenseNumber', 'cniNumber']) {
      if (body[field] === undefined) continue;
      if (typeof body[field] !== 'string') {
        return res.status(400).json({ success: false, message: `${labels[field]} : valeur invalide` });
      }
      const value = body[field].trim();
      if (value.length < 3 || value.length > 40 || !NUMBER_RE.test(value)) {
        return res.status(400).json({ success: false, message: `${labels[field]} : 3 à 40 caractères (lettres, chiffres, espace, - / .)` });
      }
      changes[field] = value;
    }
    if (Object.keys(changes).length === 0) {
      return res.status(400).json({ success: false, message: 'Aucun numéro à corriger' });
    }

    const profile = await prisma.driverProfile.findUnique({
      where: { id: req.params.id },
      select: { userId: true, licenseNumber: true, cniNumber: true, adminCorrections: true },
    });
    if (!profile) return res.status(404).json({ success: false, message: 'Chauffeur non trouvé' });
    if (profile.licenseNumber === 'supprimé') {
      return res.status(409).json({ success: false, message: 'Compte supprimé : correction impossible' });
    }

    const at = new Date().toISOString();
    const entries: any[] = [];
    for (const [field, to] of Object.entries(changes)) {
      const from = (profile as any)[field] ?? null;
      if (from !== to) entries.push({ at, by: req.user!.id, field, from, to });
    }
    if (entries.length === 0) {
      return res.status(400).json({ success: false, message: 'Aucun changement : les numéros sont identiques' });
    }

    const previous = Array.isArray(profile.adminCorrections) ? (profile.adminCorrections as any[]) : [];
    const data: any = {
      adminCorrections: [...previous, ...entries].slice(-20),
      // L'ancienne analyse IA ne correspond plus aux numéros : à refaire
      aiVerification: Prisma.DbNull,
      aiVerifiedAt: null,
    };
    for (const e of entries) data[e.field] = e.to;

    const updated = await prisma.driverProfile.update({
      where: { id: req.params.id },
      data,
      select: { licenseNumber: true, cniNumber: true, adminCorrections: true },
    });

    console.log(`[admin] numéros corrigés (${entries.map((e) => e.field).join(', ')}) chauffeur ${req.params.id}`);
    await sendPushNotification({
      userId: profile.userId,
      title: 'Vos informations ont été corrigées',
      body: 'L\'équipe 237GO a corrigé un numéro de vos documents chauffeur. Vérifiez votre profil.',
      type: 'driver',
    }).catch(() => {});

    res.json({ success: true, data: updated, message: 'Numéros corrigés' });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// ========== ANNONCES : notification envoyée à un groupe d'utilisateurs ==========
// Groupes et effectifs (avec le nombre de personnes joignables par notification sur leur téléphone)
router.get('/announcements/audiences', async (req: AuthRequest, res: Response) => {
  try {
    res.json({ success: true, data: await audienceCounts(req.user!.id) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

router.get('/announcements', async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await prisma.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 30 });
    res.json({ success: true, data: rows });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Anti double-envoi : un même admin ne peut envoyer qu'une vraie annonce toutes les 20 s
const lastAnnouncementAt = new Map<string, number>();
const ANNOUNCEMENT_COOLDOWN_MS = 20_000;

router.post('/announcements', async (req: AuthRequest, res: Response) => {
  try {
    const { audience } = req.body || {};
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!isAudience(audience)) {
      return res.status(400).json({ success: false, message: 'Choisissez à qui envoyer l\'annonce' });
    }
    if (title.length < 3 || title.length > 60) {
      return res.status(400).json({ success: false, message: 'Le titre doit faire entre 3 et 60 caractères' });
    }
    if (body.length < 5 || body.length > 400) {
      return res.status(400).json({ success: false, message: 'Le message doit faire entre 5 et 400 caractères' });
    }

    const adminId = req.user!.id;
    if (audience !== 'ME') {
      const last = lastAnnouncementAt.get(adminId) || 0;
      const wait = ANNOUNCEMENT_COOLDOWN_MS - (Date.now() - last);
      if (wait > 0) {
        return res.status(429).json({ success: false, message: `Patientez ${Math.ceil(wait / 1000)} s avant d'envoyer une autre annonce` });
      }
      lastAnnouncementAt.set(adminId, Date.now());
    }

    const result = await sendAnnouncement({ audience, title, body, adminId });
    console.log(`[admin] annonce « ${title} » envoyée au groupe ${audience} : ${result.recipients} personne(s), ${result.pushed} notification(s) téléphone`);
    res.status(201).json({
      success: true,
      message: result.recipients === 0 ? 'Aucun destinataire dans ce groupe' : 'Annonce envoyée',
      data: result,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error?.message?.startsWith('Trop de destinataires') ? error.message : 'Erreur lors de l\'envoi' });
  }
});

// Toutes les courses (avec filtres)
router.get('/rides', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', limit = '50', status } = req.query;
    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

    const where: Record<string, unknown> = {};
    if (status) where.status = status;

    const [rides, total] = await Promise.all([
      prisma.ride.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit as string),
        include: {
          passenger: { select: { firstName: true, lastName: true, phone: true } },
          driver: { select: { firstName: true, lastName: true, phone: true } },
        },
      }),
      prisma.ride.count({ where }),
    ]);

    res.json({ success: true, data: { rides, total } });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Toutes les livraisons (avec filtres)
router.get('/deliveries', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', limit = '50', status } = req.query;
    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

    const where: Record<string, unknown> = {};
    if (status) where.status = status;

    const [deliveries, total] = await Promise.all([
      prisma.delivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit as string),
        include: {
          sender: { select: { firstName: true, lastName: true, phone: true } },
          driver: { select: { firstName: true, lastName: true, phone: true } },
        },
      }),
      prisma.delivery.count({ where }),
    ]);

    res.json({ success: true, data: { deliveries, total } });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Tous les marchands
router.get('/merchants', async (_req: AuthRequest, res: Response) => {
  try {
    const merchants = await prisma.merchantProfile.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { firstName: true, lastName: true, phone: true } },
        _count: { select: { products: true, orders: true } },
      },
    });

    res.json({ success: true, data: merchants.map(signMerchantDocs) });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Importer le menu d'un restaurant pour son compte (aperçu : POST /market/menu-import/parse?merchantId=...)
router.post('/merchants/:id/menu-import', async (req: AuthRequest, res: Response) => {
  try {
    const merchant = await prisma.merchantProfile.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!merchant) return res.status(404).json({ success: false, message: 'Marchand non trouvé' });
    const result = await importMenu(merchant.id, req.body?.items);
    res.json({
      success: true,
      message: `Menu importé : ${result.created} plat(s) ajouté(s), ${result.updated} mis à jour`,
      data: result,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    res.status(500).json({ success: false, message: 'Import du menu impossible' });
  }
});

// Approuver / Rejeter un marchand
router.patch('/merchants/:id/verify', async (req: AuthRequest, res: Response) => {
  try {
    const { status, reason } = req.body; // 'VERIFIED' ou 'REJECTED'
    if (!['VERIFIED', 'REJECTED'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Statut invalide' });
    }

    const merchant = await prisma.merchantProfile.update({
      where: { id: req.params.id },
      data: {
        verificationStatus: status,
        rejectionReason: reason || null,
        isOpen: status === 'VERIFIED',
      },
    });

    const io = req.app.get('io');
    if (status === 'VERIFIED') {
      // Attribuer le rôle MERCHANT à l'approbation
      await prisma.user.update({
        where: { id: merchant.userId },
        data: { role: 'MERCHANT' },
      });
      invalidateUserCache(merchant.userId);
      io.to(`user:${merchant.userId}`).emit('merchant_verified', { status: 'VERIFIED' });
      await sendPushNotification({
        userId: merchant.userId,
        title: '✅ Boutique approuvée !',
        body: 'Votre boutique est validée. Vous pouvez maintenant vendre sur 237GO.',
        type: 'merchant',
      }).catch(() => {});
    } else {
      await prisma.user.update({
        where: { id: merchant.userId },
        data: { role: 'PASSENGER' },
      }).catch(() => {});
      invalidateUserCache(merchant.userId);
      io.to(`user:${merchant.userId}`).emit('merchant_verified', { status: 'REJECTED' });
      await sendPushNotification({
        userId: merchant.userId,
        title: 'Demande marchand refusée',
        body: 'Votre demande n\'a pas été approuvée. Contactez le support pour plus d\'informations.',
        type: 'merchant',
      }).catch(() => {});
    }

    res.json({ success: true, message: `Marchand ${status === 'VERIFIED' ? 'approuvé' : 'rejeté'}`, data: merchant });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Revenus par période
router.get('/finance/summary', async (req: AuthRequest, res: Response) => {
  try {
    const { period = 'month' } = req.query;

    const now = new Date();
    let startDate = new Date();

    if (period === 'week') startDate.setDate(now.getDate() - 7);
    else if (period === 'month') startDate.setMonth(now.getMonth() - 1);
    else startDate.setFullYear(now.getFullYear() - 1);

    const [rideRevenue, deposits, withdrawals] = await Promise.all([
      prisma.ride.aggregate({
        _sum: { finalPrice: true },
        where: { status: 'COMPLETED', completedAt: { gte: startDate } },
      }),
      prisma.transaction.aggregate({
        _sum: { amount: true },
        where: { type: 'DEPOSIT', status: 'COMPLETED', createdAt: { gte: startDate } },
      }),
      prisma.transaction.aggregate({
        _sum: { amount: true },
        where: { type: 'WITHDRAWAL', status: 'COMPLETED', createdAt: { gte: startDate } },
      }),
    ]);

    const totalRevenue = rideRevenue._sum.finalPrice || 0;
    // Taux actuel (approximation : les courses plus anciennes ont pu être payées à un autre taux)
    const commissionRate = await getCommissionRate();

    // Transactions récentes
    const recentTransactions = await prisma.transaction.findMany({
      orderBy: { createdAt: 'desc' },
      take: 15,
      include: {
        wallet: { include: { user: { select: { firstName: true, lastName: true } } } },
      },
    });

    res.json({
      success: true,
      data: {
        totalRevenue,
        commission: totalRevenue * commissionRate,
        commissionPercent: Math.round(commissionRate * 1000) / 10,
        walletDeposits: deposits._sum.amount || 0,
        walletWithdrawals: withdrawals._sum.amount || 0,
        period,
        recentTransactions: recentTransactions.map((tx) => ({
          id: tx.id,
          type: tx.type,
          amount: tx.amount,
          method: tx.paymentMethod,
          status: tx.status,
          date: tx.createdAt,
          user: tx.wallet?.user ? `${tx.wallet.user.firstName} ${tx.wallet.user.lastName}` : '-',
        })),
      },
    });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Alertes SOS (par défaut les actives ; ?status=RESOLVED pour l'historique)
router.get('/sos-alerts', async (req: AuthRequest, res: Response) => {
  try {
    const { status = 'ACTIVE' } = req.query;
    const where: Record<string, unknown> = {};
    if (status && status !== 'ALL') where.status = status;

    const alerts = await prisma.sosAlert.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: { select: { firstName: true, lastName: true, phone: true } },
      },
    });

    res.json({ success: true, data: alerts });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Marquer une alerte SOS comme traitée
router.patch('/sos-alerts/:id/resolve', async (req: AuthRequest, res: Response) => {
  try {
    const alert = await prisma.sosAlert.update({
      where: { id: req.params.id },
      data: {
        status: 'RESOLVED',
        resolvedBy: req.user!.id,
        resolvedAt: new Date(),
      },
    });
    res.json({ success: true, message: 'Alerte marquée comme traitée', data: alert });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// ========== PARAMÈTRES DE L'APPLICATION ==========

// Valeurs par défaut si aucun paramètre n'a encore été enregistré.
// La tarification (courses + commission) est gérée par lib/pricingSettings.ts : c'est elle
// que le serveur lit pour calculer les prix et la commission.
const DEFAULT_SETTINGS = {
  sms: {
    provider: 'africas_talking',
    senderId: '237GO',
    enabled: true,
  },
};

// Lire les paramètres (fusionne les valeurs enregistrées avec les défauts)
router.get('/settings', async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await prisma.appSetting.findMany();
    const stored = rows.reduce((acc, row) => {
      acc[row.key] = row.value;
      return acc;
    }, {} as Record<string, unknown>);

    res.json({
      success: true,
      data: {
        pricing: await getPricingSettings(),
        sms: { ...DEFAULT_SETTINGS.sms, ...(stored.sms as object || {}) },
      },
    });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Enregistrer les paramètres (upsert par clé : pricing, sms)
router.put('/settings', async (req: AuthRequest, res: Response) => {
  try {
    const { pricing, sms } = req.body || {};
    const hasPricing = pricing && typeof pricing === 'object' && pricing.tariffs;
    const hasSms = sms && typeof sms === 'object';

    if (!hasPricing && !hasSms) {
      return res.status(400).json({ success: false, message: 'Aucun paramètre fourni' });
    }

    // Tarification : validée avant tout enregistrement (une valeur absurde ferait payer
    // n'importe quel prix à tous les passagers). Une ancienne version de l'admin qui envoie
    // l'ancien format (sans « tariffs ») est ignorée pour la tarification, sans bloquer le reste.
    if (hasPricing) {
      const checked = validatePricingInput(pricing);
      if (!checked.value) {
        return res.status(400).json({ success: false, message: checked.error || 'Tarification invalide' });
      }
      await savePricingSettings(checked.value);
    }

    if (hasSms) {
      await prisma.appSetting.upsert({
        where: { key: 'sms' },
        create: { key: 'sms', value: sms as any },
        update: { value: sms as any },
      });
    }

    res.json({ success: true, message: 'Paramètres enregistrés' });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// ========== RÉINITIALISATION DES DONNÉES DE TEST ==========
// Vide les données financières/d'activité de test et remet les soldes à 0.
// NE SUPPRIME PAS les comptes utilisateurs, chauffeurs, marchands, véhicules, produits.
// Protégé : réservé admin + nécessite { confirm: "RESET" } dans le corps.
router.post('/reset-test-data', async (req: AuthRequest, res: Response) => {
  try {
    if (req.body?.confirm !== 'RESET') {
      return res.status(400).json({
        success: false,
        message: 'Confirmation requise : envoyez { "confirm": "RESET" } pour réinitialiser.',
      });
    }

    // Ordre de suppression : enfants d'abord, puis parents (contraintes FK).
    const result = await prisma.$transaction(async (tx) => {
      const ratings = await tx.rating.deleteMany({});
      const orderItems = await tx.orderItem.deleteMany({});
      const marketOrders = await tx.marketOrder.deleteMany({});
      const rentalBookings = await tx.rentalBooking.deleteMany({});
      const carpoolBookings = await tx.carpoolBooking.deleteMany({});
      const carpools = await tx.carpool.deleteMany({});
      const rides = await tx.ride.deleteMany({});
      const deliveries = await tx.delivery.deleteMany({});
      const escrows = await tx.escrow.deleteMany({});
      const transactions = await tx.transaction.deleteMany({});
      // Remettre tous les soldes de portefeuille à 0
      const wallets = await tx.wallet.updateMany({ data: { balance: 0 } });
      // Remettre les points de fidélité à 0
      const loyalty = await tx.loyaltyPoints.updateMany({ data: { points: 0, tier: 'BRONZE' } });

      return {
        transactions: transactions.count,
        escrows: escrows.count,
        rides: rides.count,
        deliveries: deliveries.count,
        carpools: carpools.count,
        carpoolBookings: carpoolBookings.count,
        rentalBookings: rentalBookings.count,
        marketOrders: marketOrders.count,
        orderItems: orderItems.count,
        ratings: ratings.count,
        walletsReset: wallets.count,
        loyaltyReset: loyalty.count,
      };
    });

    res.json({
      success: true,
      message: 'Données de test réinitialisées. Comptes, chauffeurs, marchands et véhicules conservés.',
      data: result,
    });
  } catch (error: any) {
    console.error('reset-test-data error:', error?.message || error);
    res.status(500).json({ success: false, message: 'Erreur lors de la réinitialisation' });
  }
});

// ========== GESTION DES ESCROWS ==========

// Lister les escrows (filtrable par statut)
router.get('/escrows', async (req: AuthRequest, res: Response) => {
  try {
    const { page = '1', limit = '50', status, serviceType } = req.query;
    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (serviceType) where.serviceType = serviceType;

    const [escrows, total] = await Promise.all([
      prisma.escrow.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: parseInt(limit as string),
        include: {
          payer: { select: { firstName: true, lastName: true, phone: true } },
          payee: { select: { firstName: true, lastName: true, phone: true } },
        },
      }),
      prisma.escrow.count({ where }),
    ]);

    res.json({ success: true, data: { escrows, total, page: parseInt(page as string) } });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Litiges en attente de décision
router.get('/escrows/disputes', async (_req: AuthRequest, res: Response) => {
  try {
    const disputes = await prisma.escrow.findMany({
      where: { status: 'DISPUTED' },
      orderBy: { updatedAt: 'asc' },
      include: {
        payer: { select: { firstName: true, lastName: true, phone: true } },
        payee: { select: { firstName: true, lastName: true, phone: true } },
      },
    });

    res.json({ success: true, data: disputes });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// ========== DEMANDES DE RETRAIT ==========
// Aucun versement automatique n'est branché : l'admin envoie l'argent par Orange Money / MTN,
// puis marque la demande comme payée. S'il la refuse, le montant est rendu au portefeuille.

router.get('/withdrawals', async (req: AuthRequest, res: Response) => {
  try {
    const status = (req.query.status as string) || 'PENDING';
    const withdrawals = await prisma.transaction.findMany({
      where: { type: 'WITHDRAWAL', ...(status !== 'ALL' ? { status: status as any } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        wallet: {
          select: {
            balance: true,
            user: { select: { id: true, firstName: true, lastName: true, phone: true } },
          },
        },
      },
    });
    res.json({ success: true, data: withdrawals });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Marquer un retrait comme payé (l'admin a envoyé l'argent)
router.post('/withdrawals/:id/complete', async (req: AuthRequest, res: Response) => {
  try {
    const { operatorRef } = req.body || {};
    const tx = await prisma.transaction.findUnique({ where: { id: req.params.id } });
    if (!tx || tx.type !== 'WITHDRAWAL') {
      return res.status(404).json({ success: false, message: 'Demande de retrait introuvable' });
    }

    // Bascule ATOMIQUE PENDING → COMPLETED : deux admins ne peuvent pas la traiter deux fois
    const claimed = await prisma.transaction.updateMany({
      where: { id: tx.id, type: 'WITHDRAWAL', status: 'PENDING' },
      data: {
        status: 'COMPLETED',
        metadata: {
          ...((tx.metadata as object) || {}),
          processedBy: req.user!.id,
          processedAt: new Date().toISOString(),
          ...(operatorRef ? { operatorRef: String(operatorRef) } : {}),
        },
      },
    });
    if (claimed.count !== 1) {
      return res.status(409).json({ success: false, message: 'Demande déjà traitée' });
    }

    const wallet = await prisma.wallet.findUnique({ where: { id: tx.walletId }, select: { userId: true } });
    if (wallet) {
      await sendPushNotification({
        userId: wallet.userId,
        title: '💸 Retrait effectué',
        body: `Votre retrait de ${tx.amount.toLocaleString()} XAF a été envoyé.`,
        type: 'payment',
      }).catch(() => {});
    }

    res.json({ success: true, message: 'Retrait marqué comme payé' });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// Refuser un retrait : le montant réservé est recrédité au portefeuille
router.post('/withdrawals/:id/reject', async (req: AuthRequest, res: Response) => {
  try {
    const { reason } = req.body || {};
    const tx = await prisma.transaction.findUnique({ where: { id: req.params.id } });
    if (!tx || tx.type !== 'WITHDRAWAL') {
      return res.status(404).json({ success: false, message: 'Demande de retrait introuvable' });
    }

    // Annulation + recrédit dans UNE transaction : soit les deux, soit rien
    const done = await prisma.$transaction(async (db) => {
      const claimed = await db.transaction.updateMany({
        where: { id: tx.id, type: 'WITHDRAWAL', status: 'PENDING' },
        data: {
          status: 'CANCELLED',
          metadata: {
            ...((tx.metadata as object) || {}),
            processedBy: req.user!.id,
            processedAt: new Date().toISOString(),
            rejectReason: reason ? String(reason) : null,
          },
        },
      });
      if (claimed.count !== 1) return false;

      await db.wallet.update({
        where: { id: tx.walletId },
        data: { balance: { increment: tx.amount } },
      });
      await db.transaction.create({
        data: {
          walletId: tx.walletId,
          type: 'REFUND',
          amount: tx.amount,
          paymentMethod: 'WALLET',
          status: 'COMPLETED',
          description: `Retrait refusé, montant recrédité${reason ? ` (${String(reason)})` : ''}`,
          reference: tx.id,
        },
      });
      return true;
    });

    if (!done) {
      return res.status(409).json({ success: false, message: 'Demande déjà traitée' });
    }

    const wallet = await prisma.wallet.findUnique({ where: { id: tx.walletId }, select: { userId: true } });
    if (wallet) {
      await sendPushNotification({
        userId: wallet.userId,
        title: 'Retrait refusé',
        body: `Votre retrait de ${tx.amount.toLocaleString()} XAF a été refusé. Le montant a été recrédité sur votre portefeuille.`,
        type: 'payment',
      }).catch(() => {});
    }

    res.json({ success: true, message: 'Retrait refusé, montant recrédité' });
  } catch {
    res.status(500).json({ success: false, message: 'Erreur' });
  }
});

// L'admin libère les fonds au prestataire (constat de service effectué)
router.post('/escrows/:id/release', async (req: AuthRequest, res: Response) => {
  try {
    const result = await releaseFunds(req.params.id, req.user!.id);
    res.json({ success: true, message: 'Fonds libérés au prestataire', data: result });
  } catch (error: any) {
    const code = error?.statusCode || 500;
    res.status(code).json({ success: false, message: error?.message || 'Erreur' });
  }
});

// L'admin rembourse le client (litige tranché en faveur du client)
router.post('/escrows/:id/refund', async (req: AuthRequest, res: Response) => {
  try {
    const result = await refundFunds(req.params.id, req.user!.id);
    res.json({ success: true, message: 'Fonds remboursés au client', data: result });
  } catch (error: any) {
    const code = error?.statusCode || 500;
    res.status(code).json({ success: false, message: error?.message || 'Erreur' });
  }
});

// ========== IA : VÉRIFICATION DES DOCUMENTS CHAUFFEUR ==========

// Consignes communes aux deux documents. « confidence » mesure la certitude de l'IA sur SON analyse,
// pas la conformité du document : une CNI lue avec 97 % de certitude peut très bien ne pas correspondre.
const AI_DOC_RULES =
  'nameMatches : le nom lu sur le document correspond au nom déclaré (null si illisible). ' +
  'numberMatches : le numéro lu sur le document correspond au numéro déclaré (null si illisible). ' +
  'hasIssues : true si tu relèves la moindre incohérence, une différence avec les données déclarées ou un signe de falsification. ' +
  'confidence : ta certitude sur ton analyse, de 0 à 100.';

/** Vrai si l'IA répond « non » (booléen, ou texte « false »/« non »). */
const aiSaysNo = (v: unknown): boolean => v === false || (typeof v === 'string' && /^(false|non|no)$/i.test(v.trim()));
const aiSaysYes = (v: unknown): boolean => v === true || (typeof v === 'string' && /^(true|oui|yes)$/i.test(v.trim()));

/** Ce qui empêche de recommander l'approbation d'un document (liste vide = rien à signaler). */
function docProblems(label: string, d: Record<string, any> | undefined, typeKey: 'isLicense' | 'isCni'): string[] {
  if (!d) return [];
  const problems: string[] = [];
  if (aiSaysNo(d[typeKey])) problems.push(`${label} : ne semble pas être le bon type de document`);
  if (aiSaysNo(d.readable)) problems.push(`${label} : illisible`);
  if (aiSaysNo(d.nameMatches)) problems.push(`${label} : le nom ne correspond pas à celui déclaré`);
  if (aiSaysNo(d.numberMatches)) problems.push(`${label} : le numéro ne correspond pas à celui déclaré`);
  if (aiSaysYes(d.hasIssues)) problems.push(`${label} : l'IA signale une anomalie`);
  return problems;
}

// Analyse par IA les documents d'un chauffeur et renvoie une recommandation
router.post('/drivers/:id/ai-verify', async (req: AuthRequest, res: Response) => {
  try {
    if (!isAiConfigured()) {
      return res.status(503).json({ success: false, message: 'Service IA non configuré' });
    }

    const profile = await prisma.driverProfile.findUnique({
      where: { id: req.params.id },
      include: { user: { select: { firstName: true, lastName: true } } },
    });
    if (!profile) {
      return res.status(404).json({ success: false, message: 'Chauffeur non trouvé' });
    }
    if (!profile.licensePhoto && !profile.cniPhoto) {
      return res.status(400).json({ success: false, message: 'Aucun document à analyser' });
    }

    const fullName = `${profile.user.firstName} ${profile.user.lastName}`;
    const system =
      'Tu es un agent de vérification de documents pour une plateforme VTC au Cameroun. ' +
      'Tu analyses des photos de permis de conduire et de CNI (carte nationale d\'identité camerounaise). ' +
      'Tu vérifies : la lisibilité, le type de document, la cohérence du nom, les signes de falsification évidents. ' +
      'Tu réponds UNIQUEMENT en JSON valide, sans texte autour.';

    // Une réponse de l'IA sans note de confiance est inexploitable (texte libre, refus, JSON cassé) :
    // on ne l'enregistre PAS, sinon le chauffeur apparaîtrait « analysé » avec un avis vide.
    // On garde ce que l'IA a répondu pour l'afficher à l'administrateur (et dans les journaux).
    const analyses: Record<string, unknown> = {};
    const failures: string[] = [];
    const readReply = (label: string, raw: string): Record<string, any> | null => {
      const parsed = parseAiJson<Record<string, any>>(raw);
      const confidence = parseAiConfidence(parsed?.confidence);
      if (!parsed || confidence === null) {
        const excerpt = raw.replace(/\s+/g, ' ').trim().slice(0, 200) || '(réponse vide)';
        console.error(`AI verify : réponse inexploitable pour ${label} (${raw.length} caractères) : ${excerpt.slice(0, 120)}`);
        failures.push(`${label} : ${excerpt}`);
        return null;
      }
      return { ...parsed, confidence };
    };

    if (profile.licensePhoto) {
      const prompt =
        `Analyse cette photo censée être un PERMIS DE CONDUIRE. ` +
        `Le chauffeur déclaré est "${fullName}", numéro de permis "${profile.licenseNumber}". ` +
        `Réponds en JSON: {"isLicense": bool, "readable": bool, "nameMatches": bool|null, "numberMatches": bool|null, "hasIssues": bool, "concerns": "texte court", "confidence": 0-100}. ` +
        AI_DOC_RULES;
      const raw = await aiVision({ system, prompt, imageUrl: signedDocUrl(profile.licensePhoto, profile.userId) || '' });
      const reply = readReply('Permis', raw);
      if (reply) analyses.license = reply;
    }

    if (profile.cniPhoto) {
      const prompt =
        `Analyse cette photo censée être une CNI (carte nationale d'identité camerounaise). ` +
        `La personne déclarée est "${fullName}", numéro CNI "${profile.cniNumber}". ` +
        `Réponds en JSON: {"isCni": bool, "readable": bool, "nameMatches": bool|null, "numberMatches": bool|null, "hasIssues": bool, "concerns": "texte court", "confidence": 0-100}. ` +
        AI_DOC_RULES;
      const raw = await aiVision({ system, prompt, imageUrl: signedDocUrl(profile.cniPhoto, profile.userId) || '' });
      const reply = readReply('CNI', raw);
      if (reply) analyses.cni = reply;
    }

    if (failures.length > 0) {
      return res.status(502).json({
        success: false,
        message: 'L\'IA n\'a pas donné de réponse exploitable. Réessayez dans un instant.',
        detail: failures.join(' | '),
      });
    }

    const lic = analyses.license as any;
    const cni = analyses.cni as any;

    // Recommandation globale : « conforme » SEULEMENT si aucun document n'a de problème signalé.
    // (Avant, seule la lisibilité comptait : une CNI au numéro différent pouvait sortir « conforme ».)
    const avgConfidence = [lic?.confidence, cni?.confidence].filter((c) => typeof c === 'number');
    const meanConf = avgConfidence.length ? avgConfidence.reduce((a: number, b: number) => a + b, 0) / avgConfidence.length : 0;
    const reasons = [...docProblems('Permis', lic, 'isLicense'), ...docProblems('CNI', cni, 'isCni')];
    if (meanConf < 70) reasons.push(`Confiance de l'IA trop faible (${Math.round(meanConf)} %)`);
    const recommendation = reasons.length === 0 ? 'APPROVE' : 'REVIEW';

    // Enregistré en base : l'avis reste affiché après un rechargement de la page, avec sa date.
    // (Réservé à l'administration : cette donnée n'est jamais renvoyée au chauffeur.)
    // version 2 = règle ci-dessus ; les avis enregistrés sans version sont affichés « à refaire ».
    const verification = { version: 2, analyses, recommendation, reasons, meanConfidence: Math.round(meanConf) };
    const analyzedAt = new Date();
    await prisma.driverProfile.update({
      where: { id: profile.id },
      data: { aiVerification: verification as any, aiVerifiedAt: analyzedAt },
    });

    res.json({
      success: true,
      data: {
        driver: fullName,
        ...verification,
        analyzedAt,
        note: 'Recommandation IA — la décision finale reste à l\'administrateur.',
      },
    });
  } catch (error: any) {
    console.error('AI verify error:', error.message);
    // L'IA a répondu sans texte (refus, blocage de sécurité, réponse coupée) : on l'explique
    if (error instanceof AiResponseError) {
      return res.status(502).json({ success: false, message: 'L\'IA n\'a pas donné de réponse exploitable. Réessayez dans un instant.', detail: error.message });
    }
    res.status(500).json({ success: false, message: 'Erreur lors de l\'analyse IA' });
  }
});

// ========== IA : AIDE À LA DÉCISION SUR LES LITIGES ==========

// Suggère une résolution de litige (release/refund) à partir du contexte
router.post('/escrows/:id/ai-suggest', async (req: AuthRequest, res: Response) => {
  try {
    if (!isAiConfigured()) {
      return res.status(503).json({ success: false, message: 'Service IA non configuré' });
    }

    const escrow = await prisma.escrow.findUnique({
      where: { id: req.params.id },
      include: {
        payer: { select: { firstName: true, lastName: true } },
        payee: { select: { firstName: true, lastName: true } },
      },
    });
    if (!escrow) {
      return res.status(404).json({ success: false, message: 'Escrow non trouvé' });
    }

    const system =
      'Tu es un médiateur de litiges pour une plateforme de services au Cameroun (VTC, livraison, etc.). ' +
      'Tu analyses un litige sur un paiement en séquestre et tu suggères une décision équitable. ' +
      'Options : RELEASE (payer le prestataire), REFUND (rembourser le client), ou SPLIT (partage/enquête). ' +
      'Réponds UNIQUEMENT en JSON: {"suggestion":"RELEASE|REFUND|SPLIT","reasoning":"explication courte en français","confidence":0-100}';

    const context =
      `Service: ${escrow.serviceType}\n` +
      `Montant: ${escrow.amount} XAF\n` +
      `Client: ${escrow.payer.firstName} ${escrow.payer.lastName}\n` +
      `Prestataire: ${escrow.payee.firstName} ${escrow.payee.lastName}\n` +
      `Client a confirmé la fin: ${escrow.clientConfirmed}\n` +
      `Prestataire a confirmé la fin: ${escrow.providerConfirmed}\n` +
      `Motif du litige: ${escrow.disputeReason || 'non précisé'}`;

    const raw = await aiChat({
      system,
      messages: [{ role: 'user', content: context }],
      maxTokens: 500,
    });
    const parsed = parseAiJson(raw);

    res.json({
      success: true,
      data: parsed || { suggestion: 'SPLIT', reasoning: raw, confidence: 0 },
      note: 'Suggestion IA — la décision finale reste à l\'administrateur.',
    });
  } catch (error: any) {
    console.error('AI suggest error:', error.message);
    res.status(500).json({ success: false, message: 'Erreur lors de l\'analyse IA' });
  }
});

export { router as adminRouter };
