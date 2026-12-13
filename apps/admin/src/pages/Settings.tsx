import React, { useState, useEffect } from 'react';
import api from '../config/api';

type VehicleKey = 'MOTO' | 'CAR_ECONOMY' | 'CAR_COMFORT' | 'CAR_VIP';
type TariffField = 'minFare' | 'includedKm' | 'includedMin' | 'perKm' | 'perMin';
type Tariff = Record<TariffField, number>;

interface Pricing {
  tariffs: Record<VehicleKey, Tariff>;
  airportFare: number;
  commissionPercent: number;
  walletCommissionPercent: number;
  minCommission: number;
  peakCommissionPercent: number;
  peakWalletCommissionPercent: number;
  peakWindows: { start: number; end: number }[];
  hotZoneAlerts: boolean;
  loyaltyPointsPerXAF: number;
  bonusRechargeThreshold: number;
  bonusRechargePercent: number;
}

// Mêmes valeurs par défaut que le serveur (apps/backend/src/lib/pricingSettings.ts).
// Moto et Éco : tarifs maximums de Yango à Douala, avec un prix minimum inférieur de 30 F.
const DEFAULT_PRICING: Pricing = {
  tariffs: {
    MOTO: { minFare: 230, includedKm: 1.5, includedMin: 4, perKm: 59, perMin: 11 },
    CAR_ECONOMY: { minFare: 400, includedKm: 1.8, includedMin: 5, perKm: 90, perMin: 25 },
    CAR_COMFORT: { minFare: 1000, includedKm: 0, includedMin: 0, perKm: 450, perMin: 35 },
    CAR_VIP: { minFare: 2000, includedKm: 0, includedMin: 0, perKm: 700, perMin: 50 },
  },
  airportFare: 10000,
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
  bonusRechargePercent: 0,
};

const VEHICLES: { key: VehicleKey; label: string }[] = [
  { key: 'MOTO', label: '🏍️ Moto' },
  { key: 'CAR_ECONOMY', label: '🚗 Économique' },
  { key: 'CAR_COMFORT', label: '🚙 Confort' },
  { key: 'CAR_VIP', label: '✨ VIP' },
];

const FIELDS: { key: TariffField; label: string }[] = [
  { key: 'minFare', label: 'Prix minimum (XAF)' },
  { key: 'includedKm', label: 'Km inclus dans le minimum' },
  { key: 'includedMin', label: 'Minutes incluses' },
  { key: 'perKm', label: 'Par km en plus (XAF)' },
  { key: 'perMin', label: 'Par minute en plus (XAF)' },
];

const DEFAULT_SMS = {
  provider: 'africas_talking',
  senderId: '237GO',
  enabled: true,
};

// Même calcul que le serveur : prix minimum + km et minutes au-delà de ceux inclus, arrondi aux 10 F.
function exampleFare(t: Tariff, km: number): number {
  const min = Math.ceil(km * 3);
  const raw = t.minFare + t.perKm * Math.max(0, km - t.includedKm) + t.perMin * Math.max(0, min - t.includedMin);
  return Math.ceil(Math.round(raw * 100) / 100 / 10) * 10;
}

// Même calcul que le serveur (computeCommission) : pourcentage du mode de paiement, avec minimum par service.
function commissionExample(p: Pricing, amount: number, method: 'CASH' | 'WALLET'): number {
  const percent = method === 'WALLET' ? p.walletCommissionPercent : p.commissionPercent;
  if (percent <= 0) return 0;
  return Math.min(amount, Math.max(Math.round((amount * percent) / 100), p.minCommission > 0 ? Math.round(p.minCommission) : 0));
}

// Fusionne ce que renvoie le serveur avec les valeurs par défaut (champ manquant = défaut)
function mergePricing(data: Partial<Pricing> | undefined): Pricing {
  const merged: Pricing = {
    ...DEFAULT_PRICING,
    ...(data || {}),
    tariffs: { ...DEFAULT_PRICING.tariffs },
  };
  for (const v of VEHICLES) {
    merged.tariffs[v.key] = { ...DEFAULT_PRICING.tariffs[v.key], ...(data?.tariffs?.[v.key] || {}) };
  }
  return merged;
}

export default function Settings() {
  const [pricing, setPricing] = useState<Pricing>(DEFAULT_PRICING);
  const [smsConfig, setSmsConfig] = useState(DEFAULT_SMS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Charger les paramètres enregistrés au montage
  useEffect(() => {
    (async () => {
      try {
        const res = await api.get('/admin/settings');
        const data = res.data?.data;
        if (data?.pricing) setPricing(mergePricing(data.pricing));
        if (data?.sms) setSmsConfig({ ...DEFAULT_SMS, ...data.sms });
      } catch {
        // En cas d'erreur, on garde les valeurs par défaut
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const setTariff = (vehicle: VehicleKey, field: TariffField, value: number) => {
    setPricing((p) => ({
      ...p,
      tariffs: { ...p.tariffs, [vehicle]: { ...p.tariffs[vehicle], [field]: Number.isFinite(value) ? value : 0 } },
    }));
  };

  const setWindow = (index: number, field: 'start' | 'end', value: number) => {
    setPricing((p) => {
      const windows = p.peakWindows.map((w) => ({ ...w }));
      windows[index] = { ...windows[index], [field]: Number.isFinite(value) ? value : 0 };
      return { ...p, peakWindows: windows };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.put('/admin/settings', { pricing, sms: smsConfig });
      alert('Paramètres enregistrés ! Les nouveaux prix s\'appliquent tout de suite aux nouvelles courses.');
    } catch (err: any) {
      // Le serveur explique ce qui ne va pas (ex. « Moto : Tarif au km doit être entre 0 et 10000 »)
      alert(err?.response?.data?.message || "Échec de l'enregistrement. Réessayez.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div style={{ padding: 24 }}>Chargement des paramètres…</div>;
  }

  return (
    <div>
      <div style={styles.header}>
        <h1 style={styles.title}>Paramètres</h1>
        <button onClick={handleSave} disabled={saving} style={{ ...styles.saveBtn, opacity: saving ? 0.6 : 1 }}>
          {saving ? 'Enregistrement…' : '💾 Sauvegarder'}
        </button>
      </div>

      {/* Tarification */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>💰 Tarification des courses</h2>
        <p style={styles.help}>
          Prix = prix minimum + (km au-delà des km inclus × tarif au km) + (minutes au-delà des minutes incluses × tarif à la minute),
          arrondi aux 10 F supérieurs. La durée est estimée à 3 minutes par km. Les prix proposés aux passagers changent dès
          l'enregistrement.
        </p>
        <div style={styles.grid}>
          {VEHICLES.map((v) => (
            <div key={v.key} style={styles.card}>
              <h3 style={styles.cardTitle}>{v.label}</h3>
              {FIELDS.map((f) => (
                <div key={f.key} style={styles.fieldRow}>
                  <label style={styles.label}>{f.label}</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={pricing.tariffs[v.key][f.key]}
                    onChange={(e) => setTariff(v.key, f.key, parseFloat(e.target.value))}
                    style={styles.input}
                  />
                </div>
              ))}
              <p style={styles.example}>
                Exemples : 2 km = <strong>{exampleFare(pricing.tariffs[v.key], 2).toLocaleString('fr-FR')} F</strong> ·
                5 km = <strong>{exampleFare(pricing.tariffs[v.key], 5).toLocaleString('fr-FR')} F</strong> ·
                10 km = <strong>{exampleFare(pricing.tariffs[v.key], 10).toLocaleString('fr-FR')} F</strong>
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Aéroports */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>✈️ Courses vers l'aéroport</h2>
        <div style={styles.grid}>
          <div style={styles.card}>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Prix fixe (XAF), 0 = désactivé</label>
              <input
                type="number"
                min={0}
                step={500}
                value={pricing.airportFare}
                onChange={(e) => setPricing({ ...pricing, airportFare: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            <p style={styles.example}>
              S'applique aux voitures (éco, confort, VIP) dont la destination est l'aéroport de Douala ou de
              Yaoundé-Nsimalen (rayon de 2,5 km). La moto garde le tarif normal. Pour un trajet très long, le tarif
              normal s'applique s'il dépasse ce prix. Valeur autorisée : 0, ou entre 1 000 et 200 000 F.
            </p>
          </div>
        </div>
      </div>

      {/* Commission */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>⚙️ Commission</h2>
        <div style={styles.grid}>
          <div style={styles.card}>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Commission en espèces (%)</label>
              <input
                type="number"
                min={0}
                max={50}
                step="any"
                value={pricing.commissionPercent}
                onChange={(e) => setPricing({ ...pricing, commissionPercent: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Commission par portefeuille (%)</label>
              <input
                type="number"
                min={0}
                max={50}
                step="any"
                value={pricing.walletCommissionPercent}
                onChange={(e) => setPricing({ ...pricing, walletCommissionPercent: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Commission minimale par service (XAF)</label>
              <input
                type="number"
                min={0}
                max={1000}
                step={10}
                value={pricing.minCommission}
                onChange={(e) => setPricing({ ...pricing, minCommission: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            <p style={styles.example}>
              Prélevée sur les courses, livraisons, commandes du marché, covoiturages et locations. La commission
              portefeuille est plus haute qu'en espèces car 237GO paie alors les frais de recharge et de retrait de la
              passerelle de paiement. Le minimum évite de gagner presque rien sur une très petite course. Elle s'applique
              aux nouveaux paiements : les paiements déjà en cours gardent leur commission.
            </p>
            <p style={styles.example}>
              <strong>Course de 1 200 F</strong> : espèces = <strong>{commissionExample(pricing, 1200, 'CASH')} F</strong> (le chauffeur garde{' '}
              {(1200 - commissionExample(pricing, 1200, 'CASH')).toLocaleString('fr-FR')} F), portefeuille ={' '}
              <strong>{commissionExample(pricing, 1200, 'WALLET')} F</strong> (le chauffeur garde{' '}
              {(1200 - commissionExample(pricing, 1200, 'WALLET')).toLocaleString('fr-FR')} F). Pour comparaison, avec 17 à 23 %
              (fourchette indiquée pour Yango) le chauffeur garderait 924 à 996 F.
            </p>
          </div>

          <div style={styles.card}>
            <h3 style={styles.cardTitle}>🔥 Heures de pointe (courses)</h3>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Heure de pointe, en espèces (%)</label>
              <input
                type="number"
                min={0}
                max={50}
                step="any"
                value={pricing.peakCommissionPercent}
                onChange={(e) => setPricing({ ...pricing, peakCommissionPercent: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Heure de pointe, par portefeuille (%)</label>
              <input
                type="number"
                min={0}
                max={50}
                step="any"
                value={pricing.peakWalletCommissionPercent}
                onChange={(e) => setPricing({ ...pricing, peakWalletCommissionPercent: parseFloat(e.target.value) || 0 })}
                style={styles.input}
              />
            </div>
            {pricing.peakWindows.map((w, i) => (
              <div key={i} style={styles.fieldRow}>
                <label style={styles.label}>{i === 0 ? 'Matin' : i === 1 ? 'Soir' : `Plage ${i + 1}`} : de (h) à (h)</label>
                <span>
                  <input type="number" min={0} max={23} value={w.start} onChange={(e) => setWindow(i, 'start', parseInt(e.target.value, 10))} style={{ ...styles.input, width: 56 }} />
                  {' → '}
                  <input type="number" min={1} max={24} value={w.end} onChange={(e) => setWindow(i, 'end', parseInt(e.target.value, 10))} style={{ ...styles.input, width: 56 }} />
                </span>
              </div>
            ))}
            <div style={styles.fieldRow}>
              <label style={styles.label}>Alerter les chauffeurs libres (zones chaudes)</label>
              <input
                type="checkbox"
                checked={pricing.hotZoneAlerts}
                onChange={(e) => setPricing({ ...pricing, hotZoneAlerts: e.target.checked })}
              />
            </div>
            <p style={styles.example}>
              Alertes : quand au moins 3 passagers attendent dans une zone qui manque de chauffeurs, les chauffeurs libres
              proches reçoivent une notification (au plus une toutes les 30 minutes, jamais entre 22 h et 5 h).
            </p>
            <p style={styles.example}>
              Heure du Cameroun. « 6 → 8 » veut dire de 6 h 00 à 7 h 59. Pendant ces plages, les courses acceptées par un
              chauffeur ont cette commission réduite (jamais plus haute que la commission normale). Pour désactiver, mets
              la même valeur que la commission normale. Les chauffeurs voient le bandeau et les zones chaudes dans l'app.
            </p>
          </div>
        </div>
      </div>

      {/* Fidélité & recharge : enregistrés mais pas encore appliqués par le serveur */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>🎁 Fidélité & bonus de recharge</h2>
        <p style={styles.help}>
          Le bonus de recharge est appliqué par le serveur : c'est de l'argent offert en plus des frais de la passerelle de
          paiement, donc il est à 0 % par défaut (aucun bonus). Les points de fidélité ne sont pas encore réglables ici.
        </p>
        <div style={styles.grid}>
          <div style={styles.card}>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Points fidélité / XAF dépensé</label>
              <input type="number" value={pricing.loyaltyPointsPerXAF} onChange={(e) => setPricing({ ...pricing, loyaltyPointsPerXAF: +e.target.value })} style={styles.input} />
            </div>
          </div>
          <div style={styles.card}>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Seuil bonus recharge (XAF)</label>
              <input type="number" value={pricing.bonusRechargeThreshold} onChange={(e) => setPricing({ ...pricing, bonusRechargeThreshold: +e.target.value })} style={styles.input} />
            </div>
            <div style={styles.fieldRow}>
              <label style={styles.label}>Bonus recharge (%), 0 = aucun bonus</label>
              <input type="number" value={pricing.bonusRechargePercent} onChange={(e) => setPricing({ ...pricing, bonusRechargePercent: +e.target.value })} style={styles.input} />
            </div>
          </div>
        </div>
      </div>

      {/* SMS */}
      <div style={styles.section}>
        <h2 style={styles.sectionTitle}>📱 Configuration SMS</h2>
        <div style={styles.card}>
          <div style={styles.fieldRow}>
            <label style={styles.label}>Fournisseur</label>
            <select value={smsConfig.provider} onChange={(e) => setSmsConfig({ ...smsConfig, provider: e.target.value })} style={styles.input}>
              <option value="africas_talking">Africa's Talking</option>
              <option value="infobip">Infobip</option>
              <option value="twilio">Twilio</option>
            </select>
          </div>
          <div style={styles.fieldRow}>
            <label style={styles.label}>Sender ID</label>
            <input type="text" value={smsConfig.senderId} onChange={(e) => setSmsConfig({ ...smsConfig, senderId: e.target.value })} style={styles.input} />
          </div>
          <div style={styles.fieldRow}>
            <label style={styles.label}>SMS activés</label>
            <input type="checkbox" checked={smsConfig.enabled} onChange={(e) => setSmsConfig({ ...smsConfig, enabled: e.target.checked })} />
          </div>
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 32 },
  title: { fontSize: 28, fontWeight: 700 },
  saveBtn: { padding: '12px 24px', backgroundColor: '#1DB954', color: '#fff', borderRadius: 8, fontWeight: 700, fontSize: 14 },
  section: { marginBottom: 40 },
  sectionTitle: { fontSize: 20, fontWeight: 700, marginBottom: 16 },
  help: { fontSize: 13, color: '#757575', marginBottom: 16, lineHeight: 1.5, maxWidth: 760 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 16 },
  card: { backgroundColor: '#fff', padding: 20, borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.06)' },
  cardTitle: { fontSize: 16, fontWeight: 700, marginBottom: 16 },
  fieldRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  label: { fontSize: 13, color: '#757575' },
  input: { padding: '8px 12px', border: '1px solid #e0e0e0', borderRadius: 6, fontSize: 14, width: 120, textAlign: 'right' },
  example: { fontSize: 12, color: '#757575', marginTop: 8, lineHeight: 1.6 },
};
