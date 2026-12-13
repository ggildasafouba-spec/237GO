-- Commissions rentables et inférieures à Yango (17 à 23 %) :
--   espèces 12 %, portefeuille 15 %, minimum 50 F par service,
--   heures de pointe : 8 % en espèces, 11 % par portefeuille,
--   bonus de recharge supprimé (0 %).
-- Ne touche qu'à ces clés des réglages de tarification déjà enregistrés (les tarifs des courses restent
-- inchangés). S'il n'existe aucun réglage enregistré, ce sont les valeurs par défaut du serveur qui s'appliquent.
-- Tout reste modifiable ensuite dans l'admin (Paramètres).
UPDATE "app_settings"
SET "value" = "value" || '{"commissionPercent":12,"walletCommissionPercent":15,"minCommission":50,"peakCommissionPercent":8,"peakWalletCommissionPercent":11,"bonusRechargePercent":0}'::jsonb
WHERE "key" = 'pricingV2';
