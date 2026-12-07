import express, { Request } from 'express';
import { createHash } from 'crypto';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import helmet from 'helmet';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';

import { authRouter } from './routes/auth.routes';
import { rideRouter } from './routes/ride.routes';
import { deliveryRouter } from './routes/delivery.routes';
import { walletRouter } from './routes/wallet.routes';
import { marketRouter } from './routes/market.routes';
import { carpoolRouter } from './routes/carpool.routes';
import { rentalRouter } from './routes/rental.routes';
import { businessRouter } from './routes/business.routes';
import { userRouter } from './routes/user.routes';
import { adminRouter } from './routes/admin.routes';
import { webhookRouter } from './routes/webhook.routes';
import { uploadRouter, filesRouter, UPLOAD_DIR } from './routes/upload.routes';
import { migrateSensitiveDocuments } from './lib/privateDocs';
import { prisma } from './lib/prisma';
import { aiRouter } from './routes/ai.routes';
import { chatRouter } from './routes/chat.routes';
import { safetyRouter, trackPage } from './routes/safety.routes';
import { setupSocketHandlers } from './socket';
import { JWT_KEY, JWT_VERIFY_OPTIONS } from './lib/jwtSecret';
import { isAllowedOrigin } from './lib/allowedOrigins';
import { resumePendingDispatches } from './services/matching.service';
import { startHotZoneAlerts } from './services/hotZoneAlerts.service';
import { startRideAutoRelease } from './services/rideAutoRelease.service';
import { errorHandler } from './middleware/error.middleware';

dotenv.config();

const app = express();

// Railway (et la plupart des hébergeurs) placent l'app derrière un proxy qui
// ajoute l'en-tête X-Forwarded-For. Sans ce réglage, express-rate-limit lève
// l'erreur ERR_ERL_UNEXPECTED_X_FORWARDED_FOR et identifie mal les clients.
// '1' = faire confiance au premier proxy (Railway), suffisant et sûr.
app.set('trust proxy', 1);

const httpServer = createServer(app);

// Socket.IO pour le tracking temps réel.
// Seuls les sites 237GO (ou l'app installée, sans Origin) peuvent ouvrir une connexion.
// allowRequest s'applique aussi au WebSocket direct (l'option cors seule ne le filtre pas).
const io = new SocketServer(httpServer, {
  cors: {
    origin: (origin, cb) => cb(null, isAllowedOrigin(origin)),
    methods: ['GET', 'POST'],
  },
  allowRequest: (req, cb) => {
    const ok = isAllowedOrigin(req.headers.origin);
    if (!ok) console.warn(`⛔ Connexion temps réel refusée depuis ${req.headers.origin}`);
    cb(null, ok);
  },
});

// Middleware globaux
app.use(helmet());

// CORS : seuls les sites 237GO peuvent appeler l'API depuis un navigateur.
// Une requête venant d'un autre site est REFUSÉE (403) avant tout traitement :
// sans ça, certaines requêtes simples seraient exécutées même si le navigateur
// empêche ensuite le site pirate de lire la réponse.
// Les webhooks des prestataires de paiement n'envoient pas d'Origin : non concernés.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  // Notifications des prestataires de paiement : jamais bloquées (sécurisées par revérification)
  if (req.path.startsWith('/api/webhooks')) return next();
  if (isAllowedOrigin(origin)) return next();
  console.warn(`⛔ Requête refusée depuis le site ${origin} (${req.method} ${req.path})`);
  return res.status(403).json({ success: false, message: 'Origine non autorisée' });
});
app.use(cors({ origin: (origin, cb) => cb(null, isAllowedOrigin(origin)) }));
// Conserver le corps brut (nécessaire pour vérifier la signature des webhooks NotchPay)
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as any).rawBody = buf.toString('utf8');
    },
  })
);
app.use(express.urlencoded({ extended: true }));

// ===== Rate limiting =====
// Limiteur global : généreux, car un seul utilisateur actif génère beaucoup de
// requêtes (carte, positions, listes...). Trop bas = on bloque de vrais clients,
// surtout plusieurs utilisateurs derrière une même IP (réseau mobile/wifi public).
// Surchargeable via RATE_LIMIT_MAX. On n'applique PAS de limite aux webhooks
// (prestataires de paiement) ni au health check.
// CLÉ DE LIMITATION : l'utilisateur connecté, pas l'IP.
// Au Cameroun, des centaines d'utilisateurs partagent la même IP publique (réseau mobile
// partagé, "CGNAT"). Limiter par IP bloquerait de vrais clients à cause de leurs voisins.
// On vérifie la signature du token (jwt.verify, pas jwt.decode) : sinon un attaquant
// pourrait fabriquer de faux identifiants pour contourner la limite.
// Les visiteurs sans token valide (login, inscription...) restent limités par IP.
const rateLimitKey = (req: Request): string => {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      const token = header.split(' ')[1];
      // Déjà vérifié pour cette requête (plusieurs limiteurs appellent cette fonction)
      const cached = (req as any).jwtVerified as { token: string; userId: string } | undefined;
      if (cached && cached.token === token) return `user:${cached.userId}`;

      const decoded = jwt.verify(token, JWT_KEY, JWT_VERIFY_OPTIONS) as { userId?: string };
      if (decoded?.userId) {
        // Mémorisé sur la requête : authenticate() ne revérifiera pas le même jeton.
        (req as any).jwtVerified = { token, userId: decoded.userId };
        return `user:${decoded.userId}`;
      }
    } catch {
      /* token invalide ou expiré : on retombe sur l'IP */
    }
  }
  return `ip:${req.ip}`;
};

const globalLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: Number(process.env.RATE_LIMIT_MAX || 300), // 300 req/min par utilisateur (ou par IP si anonyme)
  keyGenerator: rateLimitKey,
  standardHeaders: true,
  legacyHeaders: false,
  // Ne pas limiter le health check (pings d'uptime de Railway).
  skip: (req) => req.path === '/health' || req.path === '/api/health',
  message: { success: false, message: 'Trop de requêtes, veuillez réessayer dans un instant.' },
});

// Limiteur anti-bruteforce pour l'authentification (login, register, reset).
// Clé = IP + identifiant saisi : un attaquant qui vise UN compte est bloqué rapidement,
// mais les autres utilisateurs derrière la même IP partagée ne sont pas touchés.
// skipSuccessfulRequests : seules les tentatives ÉCHOUÉES comptent (un login réussi ne consomme rien).
const authAccountKey = (req: Request): string => {
  let id = String(req.body?.identifier || req.body?.phone || req.body?.email || '')
    .trim()
    .toLowerCase();
  // Étape 2 de la connexion admin (code par email) : compteur propre à CETTE tentative de
  // connexion, et non à toute l'adresse IP (sinon un tiers sur le même réseau pourrait bloquer
  // l'admin). Chaque code reste de toute façon limité à 5 essais.
  if (!id && typeof req.body?.challengeToken === 'string') {
    id = `2fa:${createHash('sha256').update(req.body.challengeToken).digest('hex').slice(0, 24)}`;
  }
  return `auth:${req.ip}|${id}`;
};

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10), // 10 échecs / 15 min / (IP + compte)
  keyGenerator: authAccountKey,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Trop de tentatives. Réessayez dans quelques minutes.' },
});

// "Mot de passe oublié" répond toujours succès (pour ne pas révéler si un compte existe) :
// le limiteur ci-dessus, qui ne compte que les échecs, ne l'arrêterait donc jamais.
// Cette limite compte TOUTES les demandes : elle évite le spam de codes (et de SMS payants).
const forgotPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.FORGOT_PASSWORD_RATE_LIMIT_MAX || 5),
  keyGenerator: authAccountKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Trop de demandes de code. Réessayez dans quelques minutes.' },
});

// Filet de sécurité par IP sur les routes d'authentification (très large, pour les
// IP partagées) : stoppe quand même un script qui tenterait des milliers de comptes.
const authIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_IP_RATE_LIMIT_MAX || 500),
  keyGenerator: (req: Request) => `authip:${req.ip}`,
  // Les requêtes déjà identifiées par un token valide (ex. /auth/me à l'ouverture de l'app)
  // sont limitées par le limiteur global par utilisateur, pas ici.
  skip: (req: Request) => rateLimitKey(req).startsWith('user:'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Trop de tentatives. Réessayez dans quelques minutes.' },
});

// Les webhooks de paiement ne doivent JAMAIS être limités (sinon on rate des
// confirmations de paiement). Ils sont montés avant le limiteur global.
app.use('/api/webhooks', webhookRouter);

// Limiteur global pour le reste de l'API (hors webhooks déjà montés).
app.use('/api/', globalLimiter);

// Routes
// Limiteurs anti-force-brute UNIQUEMENT sur les routes qui reçoivent un identifiant.
// Avant, ils couvraient tout /api/auth, y compris GET /auth/me (appelé à chaque ouverture
// de l'app) : pour /auth/me l'identifiant est vide, donc TOUS les utilisateurs derrière une
// même IP partageaient un compteur de 10. Le test de charge l'a montré : à 600 utilisateurs,
// 100 % des /auth/me étaient refusés (429) pendant 15 min. /auth/me reste couvert par le
// limiteur global (par utilisateur).
const CREDENTIAL_ROUTES = ['/api/auth/login', '/api/auth/register', '/api/auth/reset-password'];
app.use('/api/auth/forgot-password', authIpLimiter, forgotPasswordLimiter);
app.use(CREDENTIAL_ROUTES, authIpLimiter, authLimiter);
app.use('/api/auth', authRouter);
app.use('/api/users', userRouter);
app.use('/api/rides', rideRouter);
app.use('/api/deliveries', deliveryRouter);
app.use('/api/wallet', walletRouter);
app.use('/api/market', marketRouter);
app.use('/api/carpools', carpoolRouter);
app.use('/api/rentals', rentalRouter);
app.use('/api/business', businessRouter);
app.use('/api/admin', adminRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/files', filesRouter); // documents d'identité : liens signés et temporaires uniquement
app.use('/api/ai', aiRouter);
app.use('/api/chat', chatRouter);
app.use('/api/safety', safetyRouter); // SOS, lien de suivi de trajet

// Page publique de suivi d'un trajet partagé (lien envoyé par WhatsApp/SMS, sans connexion)
const trackLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req: Request) => `track:${req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
});
app.get('/track/:token', trackLimiter, trackPage);

// Servir les photos PUBLIQUES téléversées (produits, boutiques, véhicules…).
// Les documents d'identité sont dans un autre dossier, jamais servi ici.
// Cross-Origin-Resource-Policy « cross-origin » : sans ça (helmet impose « same-origin »),
// le navigateur refusait d'afficher ces photos sur app.237go.app et admin.237go.app.
app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    setHeaders: (res) => res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'),
  })
);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: '237GO API',
    version: '1.0.0',
    timestamp: new Date().toISOString(),
  });
});

// Error handler
app.use(errorHandler);

// Socket.IO handlers
setupSocketHandlers(io);

// Rendre io accessible dans les routes
app.set('io', io);

const PORT = process.env.PORT || 3000;

httpServer.listen(PORT, () => {
  console.log(`🚀 237GO API démarrée sur le port ${PORT}`);
  console.log(`📍 Environnement: ${process.env.NODE_ENV || 'development'}`);

  // Alertes aux chauffeurs libres quand des passagers attendent près d'eux (zones chaudes)
  startHotZoneAlerts(io);

  // Courses commandées pour un proche : paiement libéré 30 min après la fin si pas de litige
  startRideAutoRelease(io);

  // Relancer la recherche de chauffeurs pour les demandes restées en attente
  // (les timers d'élargissement du rayon sont perdus à chaque redémarrage).
  // Petit délai pour laisser les chauffeurs se reconnecter au socket d'abord.
  setTimeout(() => {
    resumePendingDispatches(io)
      .then((n) => { if (n > 0) console.log(`🔁 Recherche relancée pour ${n} demande(s) en attente`); })
      .catch((e) => console.error('Reprise des recherches échouée:', (e as Error).message));
  }, 15_000);

  // Documents d'identité encore publics (enregistrés avant la mise en place du dossier privé) :
  // déplacés une fois pour toutes. Sans effet si c'est déjà fait.
  migrateSensitiveDocuments(prisma)
    .then(({ moved, updated }) => {
      if (updated > 0) console.log(`🔒 Documents d'identité rendus privés : ${moved} fichier(s) déplacé(s), ${updated} profil(s) mis à jour`);
    })
    .catch((e) => console.error('Migration des documents privés échouée:', (e as Error).message));
});

export { app, io };
