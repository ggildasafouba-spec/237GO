import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  FlatList,
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  Linking,
} from 'react-native';
import * as Location from 'expo-location';
import { sendSos, getTripShare, shareText } from '../config/safety';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRideStore, RideOffer } from '../store/rideStore';
import { useAuthStore } from '../store/authStore';
import { useLocation } from '../hooks/useLocation';
import RideMap from '../components/RideMap';
import DestinationPicker, { PickedPlace } from '../components/DestinationPicker';
import { colors, spacing, typography } from '../theme';
import { useDirectPayment, isDirectMethod, directPaymentFailureMessage } from '../hooks/useDirectPayment';

type VehicleType = 'MOTO' | 'CAR_ECONOMY' | 'CAR_COMFORT' | 'CAR_VIP';

interface VehicleOption {
  type: VehicleType;
  name: string;
  icon: string;
  description: string;
}

const vehicleOptions: VehicleOption[] = [
  { type: 'MOTO', name: 'Moto', icon: '🏍️', description: 'Rapide et économique' },
  { type: 'CAR_ECONOMY', name: 'Éco', icon: '🚗', description: 'Confortable et abordable' },
  { type: 'CAR_COMFORT', name: 'Confort', icon: '🚙', description: 'Plus d\'espace' },
  { type: 'CAR_VIP', name: 'VIP', icon: '✨', description: 'Expérience premium' },
];

type PaymentMethod = 'ORANGE_MONEY' | 'MTN_MOMO' | 'CASH' | 'WALLET';

// Orange Money / MTN : paiement direct CinetPay (encaissé AVANT la commande, voir useDirectPayment).
const paymentMethods: { id: PaymentMethod; name: string; icon: string }[] = [
  { id: 'ORANGE_MONEY', name: 'Orange Money', icon: '🟠' },
  { id: 'MTN_MOMO', name: 'MTN MoMo', icon: '🟡' },
  { id: 'WALLET', name: 'Portefeuille 237GO', icon: '👛' },
  { id: 'CASH', name: 'Espèces', icon: '💵' },
];

export default function RideScreen({ navigation, route }: { navigation: any; route: any }) {
  const [step, setStep] = useState<'location' | 'vehicle' | 'confirm' | 'waiting' | 'inride'>('location');
  const [pickupAddress, setPickupAddress] = useState('');
  const [dropoffAddress, setDropoffAddress] = useState('');
  const [landmark, setLandmark] = useState(''); // repère / indication pour la DESTINATION
  const [pickupLandmark, setPickupLandmark] = useState(''); // repère pour le point de DÉPART
  const [showDestPicker, setShowDestPicker] = useState(false);
  // Arrêts intermédiaires (détour : on dépose ou on récupère quelqu'un en chemin), 3 au plus
  const MAX_STOPS = 3;
  const [stops, setStops] = useState<{ lat: number; lng: number; address: string }[]>([]);
  // Arrêt en cours de choix : son index (= stops.length pour un nouvel arrêt), null = fermé
  const [stopEditIndex, setStopEditIndex] = useState<number | null>(null);
  // Course pour un proche (ex. depuis l'étranger) : le chauffeur appelle le proche, qui reçoit un code
  const [forSomeone, setForSomeone] = useState(false);
  const [riderName, setRiderName] = useState('');
  const [riderPhone, setRiderPhone] = useState('');
  const authUser = useAuthStore((s) => s.user);
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleType>(route?.params?.vehicleType || 'MOTO');
  const [selectedPayment, setSelectedPayment] = useState<PaymentMethod>('WALLET');
  const [proposedPrice, setProposedPrice] = useState('');
  const [passengerCount, setPassengerCount] = useState(1);
  const [luggageSize, setLuggageSize] = useState<'NONE' | 'SMALL' | 'LARGE'>('NONE');

  const {
    estimates,
    currentRide,
    isLoading,
    driverLocation,
    getAllEstimates,
    createRide,
    cancelRide,
    acceptOffer,
    declineOffer,
    boostRide,
    confirmArrival,
    openDispute,
    clearRide,
  } = useRideStore();

  const { getCurrentLocation, reverseGeocode } = useLocation();
  const { pay: payDirect, overlay: directPaymentOverlay } = useDirectPayment();
  const insets = useSafeAreaInsets();
  // Marges de sécurité adaptatives (encoche en haut, barre gestuelle en bas)
  const safeTop = { paddingTop: insets.top + spacing.md };
  const safeScroll = { paddingTop: insets.top + spacing.md, paddingBottom: insets.bottom + 120 };

  // Coordonnées réelles (remplies par le GPS / géocodage). Fallback Douala si indispo.
  const [pickupCoords, setPickupCoords] = useState({ lat: 4.0511, lng: 9.7679 });
  // VRAIE position de départ connue (GPS ou lieu choisi sur la carte) ?
  // Avant : si le GPS échouait, la course partait EN SILENCE du point par défaut (Douala),
  // quel que soit le texte saisi, et les chauffeurs proches du client ne la recevaient jamais.
  const [pickupLocated, setPickupLocated] = useState(false);
  const [showPickupPicker, setShowPickupPicker] = useState(false);
  const [dropoffCoords, setDropoffCoords] = useState({ lat: 4.0611, lng: 9.7879 });
  const [locating, setLocating] = useState(false);

  const pickup = { lat: pickupCoords.lat, lng: pickupCoords.lng, address: pickupAddress };
  const dropoff = { lat: dropoffCoords.lat, lng: dropoffCoords.lng, address: dropoffAddress };

  // 1) GÉOLOCALISATION : récupérer la position réelle du passager au démarrage
  useEffect(() => {
    (async () => {
      setLocating(true);
      const loc = await getCurrentLocation();
      if (loc) {
        setPickupCoords({ lat: loc.latitude, lng: loc.longitude });
        setPickupLocated(true);
        const addr = await reverseGeocode(loc.latitude, loc.longitude);
        if (addr && !pickupAddress) setPickupAddress(addr);
      }
      setLocating(false);
    })();
  }, []);

  // Utiliser ma position actuelle pour le départ (bouton)
  const useMyLocation = async () => {
    setLocating(true);
    const loc = await getCurrentLocation();
    if (loc) {
      setPickupCoords({ lat: loc.latitude, lng: loc.longitude });
      setPickupLocated(true);
      const addr = await reverseGeocode(loc.latitude, loc.longitude);
      // reverseGeocode renvoie déjà un libellé propre si aucun nom n'est trouvé.
      setPickupAddress(addr);
    } else {
      Alert.alert(
        'Localisation',
        "Impossible d'obtenir votre position. Activez le GPS (ou autorisez la localisation dans le navigateur), ou choisissez le départ sur la carte."
      );
    }
    setLocating(false);
  };

  // Départ choisi sur la carte / par recherche de lieu (quand le GPS est indisponible)
  const onPickupPicked = (place: PickedPlace) => {
    setPickupCoords({ lat: place.lat, lng: place.lng });
    setPickupAddress(place.label);
    setPickupLocated(true);
    setShowPickupPicker(false);
  };

  // Filet de sécurité : tant qu'une course est active, on relit son état toutes les 5 s.
  // Si un événement temps réel est manqué (socket coupé, onglet en veille), l'écran se met
  // quand même à jour (chauffeur trouvé, en route, course terminée…).
  const rideId = currentRide?.id;
  const rideStatus = currentRide?.status;
  useEffect(() => {
    if (!rideId || rideStatus === 'CANCELLED') return;
    const timer = setInterval(() => {
      useRideStore.getState().refreshRide();
    }, 5000);
    return () => clearInterval(timer);
  }, [rideId, rideStatus]);

  // Course annulée côté chauffeur/serveur : on prévient et on revient au départ.
  useEffect(() => {
    if (rideStatus !== 'CANCELLED') return;
    Alert.alert('Course annulée', 'Cette course a été annulée.');
    clearRide();
    setStep('location');
  }, [rideStatus]);

  const [confirming, setConfirming] = useState(false);

  // « Booster » : ajouter quelques francs pour attirer un chauffeur plus vite
  const [boostBusy, setBoostBusy] = useState(false);
  const [boostNote, setBoostNote] = useState<string | null>(null);

  const handleBoost = async (amount: number) => {
    if (!currentRide || boostBusy) return;
    setBoostBusy(true);
    setBoostNote(null);
    try {
      const price = await boostRide(currentRide.id, amount);
      setBoostNote(`🚀 Votre proposition passe à ${price.toLocaleString()} F. Les chauffeurs proches sont prévenus.`);
    } catch (error: any) {
      const message: string = error?.response?.data?.message || 'Impossible de booster pour le moment. Réessayez.';
      if (error?.response?.status === 402) {
        Alert.alert('Solde insuffisant 💰', message, [
          { text: 'Plus tard', style: 'cancel' },
          { text: 'Recharger', onPress: () => navigation.navigate('Wallet') },
        ]);
      } else {
        Alert.alert('Boost impossible', message);
      }
    } finally {
      setBoostBusy(false);
    }
  };

  // Négociation : le passager choisit (ou refuse) l'offre d'un chauffeur
  const [offerBusy, setOfferBusy] = useState<string | null>(null);

  const handleAcceptOffer = async (offer: RideOffer) => {
    if (!currentRide || offerBusy) return;
    setOfferBusy(offer.id);
    try {
      await acceptOffer(currentRide.id, offer.id);
      // L'écran passe tout seul à « chauffeur en route » (statut ACCEPTED)
    } catch (error: any) {
      const message: string = error?.response?.data?.message || 'Impossible de choisir ce chauffeur. Réessayez.';
      if (error?.response?.status === 400 && /solde/i.test(message)) {
        // Prix de l'offre supérieur au solde : proposer de recharger puis de réessayer
        Alert.alert('Solde insuffisant 💰', `${message}\n\nRechargez votre portefeuille, puis acceptez de nouveau l'offre (elle reste valable quelques minutes).`, [
          { text: 'Plus tard', style: 'cancel' },
          { text: 'Recharger', onPress: () => navigation.navigate('Wallet') },
        ]);
      } else {
        Alert.alert('Offre indisponible', message);
      }
      useRideStore.getState().refreshRide(); // retire l'offre si elle n'est plus valable
    } finally {
      setOfferBusy(null);
    }
  };

  const handleDeclineOffer = async (offer: RideOffer) => {
    if (!currentRide || offerBusy) return;
    setOfferBusy(offer.id);
    try {
      await declineOffer(currentRide.id, offer.id);
    } catch {
      useRideStore.getState().refreshRide();
    } finally {
      setOfferBusy(null);
    }
  };

  const handleConfirmArrival = async () => {
    if (!currentRide) return;
    setConfirming(true);
    try {
      const message = await confirmArrival(currentRide.id);
      const rideId = currentRide.id;
      const driverName = currentRide.driver ? `${currentRide.driver.firstName} ${currentRide.driver.lastName}` : undefined;
      // Course terminée : on remet l'écran à zéro. Avant, seule la course était effacée et
      // l'écran restait en mode « attente » : il affichait « Recherche d'un chauffeur… ».
      // Fait tout de suite (et pas seulement dans les boutons) : si la fenêtre est fermée
      // autrement, l'écran ne reste pas bloqué.
      clearRide();
      setStep('location');
      Alert.alert(
        'Course validée ✅',
        message,
        [
          { text: 'Évaluer', onPress: () => navigation.replace('Rating', { rideId, driverName }) },
          { text: 'Fermer', onPress: () => navigation.navigate('Main') },
        ],
        { cancelable: false }
      );
    } catch (error: any) {
      Alert.alert('Erreur', error?.response?.data?.message || 'Impossible de valider la course');
    } finally {
      setConfirming(false);
    }
  };

  const handleDispute = () => {
    if (!currentRide) return;
    Alert.prompt?.(
      'Signaler un problème',
      'Décrivez le problème rencontré :',
      async (reason?: string) => {
        if (!reason) return;
        try {
          await openDispute(currentRide.id, reason);
          Alert.alert('Litige ouvert', 'Un administrateur va examiner votre dossier. Le paiement reste bloqué en attendant.');
        } catch (error: any) {
          Alert.alert('Erreur', error?.response?.data?.message || 'Impossible d\'ouvrir le litige');
        }
      }
    );
    // Fallback Android (Alert.prompt n'existe pas) : litige avec motif générique
    if (!Alert.prompt) {
      Alert.alert('Signaler un problème', 'Confirmer l\'ouverture d\'un litige sur cette course ?', [
        { text: 'Annuler' },
        {
          text: 'Ouvrir le litige',
          style: 'destructive',
          onPress: async () => {
            try {
              await openDispute(currentRide.id, 'Problème signalé par le passager');
              Alert.alert('Litige ouvert', 'Un administrateur va examiner votre dossier.');
            } catch (error: any) {
              Alert.alert('Erreur', error?.response?.data?.message || 'Erreur');
            }
          },
        },
      ]);
    }
  };

  const [sosSending, setSosSending] = useState(false);
  const handleSOS = () => {
    if (!currentRide || sosSending) return;
    Alert.alert(
      '🚨 URGENCE',
      'Envoyer une alerte SOS ?\n\nL\'équipe 237GO recevra votre position et votre course.',
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: '🚨 ENVOYER SOS',
          style: 'destructive',
          onPress: async () => {
            setSosSending(true);
            try {
              // Position actuelle (et non le point de départ) ; à défaut, le point de départ
              const loc = await getCurrentLocation();
              const lat = loc?.latitude ?? pickup.lat;
              const lng = loc?.longitude ?? pickup.lng;
              const result = await sendSos(lat, lng, { serviceType: 'RIDE', serviceId: currentRide.id });
              Alert.alert(
                '✅ Alerte envoyée à 237GO',
                'Prévenez aussi un proche : un message avec votre position et le suivi de la course est prêt.',
                [
                  { text: '📲 Prévenir un proche', onPress: () => shareText(result.shareMessage, 'Alerte SOS') },
                  { text: '📞 Appeler le 117', onPress: () => Linking.openURL('tel:117') },
                  { text: 'Fermer', style: 'cancel' },
                ]
              );
            } catch {
              Alert.alert('Échec de l\'alerte', 'Pas de connexion. Appelez le 117 directement.', [
                { text: '📞 Appeler le 117', onPress: () => Linking.openURL('tel:117') },
                { text: 'Fermer', style: 'cancel' },
              ]);
            } finally {
              setSosSending(false);
            }
          },
        },
      ]
    );
  };

  // Partage du trajet : lien de suivi en direct envoyé par WhatsApp, SMS… (menu du téléphone)
  const handleShare = async () => {
    if (!currentRide) return;
    try {
      const share = await getTripShare(currentRide.id);
      await shareText(share.message, 'Suivre mon trajet');
    } catch (error: any) {
      Alert.alert('Partage impossible', error?.response?.data?.message || 'Vérifiez votre connexion et réessayez.');
    }
  };

  // Destination choisie via la carte (épingle) ou la recherche OSM
  const onDestinationPicked = (place: PickedPlace) => {
    setDropoffCoords({ lat: place.lat, lng: place.lng });
    setDropoffAddress(place.label);
    setShowDestPicker(false);
  };

  // Numéro camerounais saisi librement (6XX XX XX XX, +237…) -> 9 chiffres, ou null
  const cleanRiderPhone = (raw: string): string | null => {
    let d = raw.replace(/[\s.\-()]/g, '');
    if (d.startsWith('+237')) d = d.slice(4);
    else if (d.startsWith('00237')) d = d.slice(5);
    else if (d.startsWith('237') && d.length === 12) d = d.slice(3);
    return /^6\d{8}$/.test(d) ? d : null;
  };

  // Activer « pour un proche » : le départ doit être celui du proche, pas la position du payeur
  // (qui peut être à l'autre bout du monde).
  const toggleForSomeone = (value: boolean) => {
    setForSomeone(value);
    if (value) {
      setPickupLocated(false);
      setPickupAddress('');
    }
  };

  /** Message WhatsApp pour le proche : code de départ + lien de suivi en direct. */
  const sendToRider = async (ride: { riderName?: string | null; riderPhone?: string | null; startCode?: string; trackUrl?: string }) => {
    const name = ride.riderName || riderName.trim();
    const phone = ride.riderPhone || cleanRiderPhone(riderPhone);
    const message =
      `Bonjour ${name}, ${authUser?.firstName || 'votre proche'} vous a commandé une course 237GO 🚗\n\n` +
      `Code à donner au chauffeur avant de partir : ${ride.startCode}\n\n` +
      `Suivez votre chauffeur en direct ici : ${ride.trackUrl}`;
    if (phone) {
      try {
        await Linking.openURL(`https://wa.me/237${phone}?text=${encodeURIComponent(message)}`);
        return;
      } catch {
        /* WhatsApp absent : on passe par le menu de partage */
      }
    }
    await shareText(message, 'Course 237GO');
  };

  const onStopPicked = (place: PickedPlace) => {
    if (stopEditIndex === null) return;
    const stop = { lat: place.lat, lng: place.lng, address: place.label };
    setStops((prev) => {
      const next = [...prev];
      if (stopEditIndex >= next.length) next.push(stop);
      else next[stopEditIndex] = stop;
      return next.slice(0, MAX_STOPS);
    });
    setStopEditIndex(null);
  };

  const removeStop = (index: number) => setStops((prev) => prev.filter((_, i) => i !== index));

  const handleGetEstimates = async () => {
    if (!pickupLocated) {
      Alert.alert(
        'Point de départ',
        'Votre position de départ est inconnue. Appuyez sur « Utiliser ma position actuelle » ou « Choisir le départ sur la carte ».'
      );
      return;
    }
    if (!pickupAddress) {
      Alert.alert('Attention', 'Indiquez votre point de départ (ou utilisez votre position).');
      return;
    }
    if (!dropoffAddress) {
      Alert.alert('Attention', 'Choisissez votre destination sur la carte.');
      return;
    }
    if (forSomeone) {
      if (riderName.trim().length < 2) {
        Alert.alert('Votre proche', 'Indiquez le nom de la personne qui sera transportée.');
        return;
      }
      if (!cleanRiderPhone(riderPhone)) {
        Alert.alert('Votre proche', 'Indiquez son numéro mobile camerounais (ex. 6 90 12 34 56). Le chauffeur l\'appellera.');
        return;
      }
    }
    // La destination vient déjà du sélecteur (coordonnées exactes) : pas de géocodage incertain
    try {
      await getAllEstimates(pickup, dropoff, stops);
    } catch (error: any) {
      Alert.alert('Tarifs indisponibles', error?.response?.data?.message || 'Impossible de calculer les tarifs. Vérifiez votre connexion et réessayez.');
      return;
    }
    setStep('vehicle');
  };

  const handleConfirmRide = async () => {
    try {
      // On joint les repères aux adresses pour qu'ils parviennent au chauffeur.
      // Au Cameroun, le repère est souvent plus utile que l'adresse GPS elle-même.
      const pickupWithLandmark = pickupLandmark.trim()
        ? `${pickupAddress} — Repère : ${pickupLandmark.trim()}`
        : pickupAddress;
      const dropoffWithLandmark = landmark.trim()
        ? `${dropoffAddress} — Repère : ${landmark.trim()}`
        : dropoffAddress;

      // PAIEMENT DIRECT Orange Money / MTN : on encaisse D'ABORD le prix de la course.
      // Le montant est celui qui sera bloqué à l'acceptation : prix proposé, sinon prix estimé.
      let methodToSend: string = selectedPayment;
      if (isDirectMethod(selectedPayment)) {
        const proposed = proposedPrice ? parseFloat(proposedPrice) : NaN;
        const amount = !isNaN(proposed) && proposed > 0 ? proposed : selectedEstimate?.estimatedPrice;
        if (!amount) {
          Alert.alert('Prix indisponible', 'Impossible de calculer le prix de la course. Réessayez.');
          return;
        }
        const result = await payDirect(amount, selectedPayment);
        if (result !== 'COMPLETED') {
          Alert.alert('Course non commandée', directPaymentFailureMessage(result) || '');
          return;
        }
        // L'argent a été reçu et crédité : la course est payée depuis le portefeuille.
        methodToSend = 'WALLET';
      }

      await createRide({
        pickup: { ...pickup, address: pickupWithLandmark },
        dropoff: { ...dropoff, address: dropoffWithLandmark },
        stops,
        rider: forSomeone ? { name: riderName.trim(), phone: cleanRiderPhone(riderPhone) as string } : null,
        vehicleType: selectedVehicle,
        paymentMethod: methodToSend,
        proposedPrice: proposedPrice ? parseFloat(proposedPrice) : undefined,
        passengerCount,
        luggageSize,
      });
      setStep('waiting');
      // Course pour un proche : proposer tout de suite d'envoyer le code et le lien de suivi
      const created = useRideStore.getState().currentRide;
      if (forSomeone && created?.startCode) {
        Alert.alert(
          `Course commandée pour ${created.riderName || riderName.trim()} ✅`,
          `Envoyez-lui maintenant son code de départ (${created.startCode}) et le lien pour suivre le chauffeur. Il donnera ce code au chauffeur avant de partir.`,
          [
            { text: 'Plus tard', style: 'cancel' },
            { text: '📲 Envoyer par WhatsApp', onPress: () => { sendToRider(created); } },
          ]
        );
      }
    } catch (error: any) {
      Alert.alert(
        'Erreur',
        error?.response?.data?.message ||
          error?.response?.data?.errors?.[0]?.msg ||
          'Impossible de créer la course. Réessayez.'
      );
    }
  };

  const handleCancel = () => {
    if (!currentRide) return;

    // Construire un message d'avertissement adapté au stade et au mode de paiement.
    const status = currentRide.status;
    const method = selectedPayment;

    // Stade de la course
    const isDriverEnRoute = status === 'ACCEPTED' || status === 'DRIVER_ARRIVING';
    const stageMsg = isDriverEnRoute
      ? '⚠️ Le chauffeur est déjà en route pour vous récupérer.'
      : 'La course est en attente d\'un chauffeur.';

    // Message selon le mode de paiement
    let paymentWarning = '';
    if (method === 'WALLET') {
      paymentWarning = isDriverEnRoute
        ? '\n\n💳 Portefeuille 237GO : des frais d\'annulation pourront être prélevés sur votre solde lors d\'une prochaine mise à jour.'
        : '\n\n💳 Portefeuille 237GO : aucun frais pour cette annulation.';
    } else if (method === 'ORANGE_MONEY' || method === 'MTN_MOMO') {
      paymentWarning = isDriverEnRoute
        ? '\n\n📱 Mobile Money : des frais d\'annulation pourront s\'appliquer lors de la mise en place de la facturation.'
        : '\n\n📱 Mobile Money : aucun frais pour cette annulation.';
    } else if (method === 'CASH') {
      paymentWarning = isDriverEnRoute
        ? '\n\n💵 Espèces : aucun frais automatique, mais les annulations répétées peuvent entraîner la suspension de votre compte.'
        : '\n\n💵 Espèces : aucun frais pour cette annulation.';
    }

    // Avertissement si course en cours → risque de mauvaise note
    const reputationMsg = isDriverEnRoute
      ? '\n\n📊 Les annulations tardives sont enregistrées et peuvent affecter votre compte.'
      : '';

    Alert.alert(
      'Annuler la course ?',
      `${stageMsg}${paymentWarning}${reputationMsg}`,
      [
        { text: 'Non, garder la course', style: 'cancel' },
        {
          text: 'Oui, annuler',
          style: 'destructive',
          onPress: async () => {
            try {
              await cancelRide(currentRide.id);
              // Revenir à l'écran de départ après annulation
              setStep('location');
              clearRide();
            } catch {
              Alert.alert('Erreur', 'Impossible d\'annuler la course. Réessayez.');
            }
          },
        },
      ]
    );
  };

  const selectedEstimate = estimates.find((e) => e.vehicleType === selectedVehicle);

  // 3) ETA : estimer le temps d'arrivée du chauffeur à partir de sa position temps réel
  const haversineKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
    const R = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };

  const driverEta = (): { minutes: number; km: number } | null => {
    if (!driverLocation) return null;
    const km = haversineKm(driverLocation, pickupCoords);
    // Vitesse moyenne en ville ~22 km/h ; minimum 1 min
    const minutes = Math.max(1, Math.round((km / 22) * 60));
    return { minutes, km };
  };

  const eta = driverEta();

  // Course commandée pour un proche : code de départ à lui transmettre + envoi par WhatsApp
  const renderRiderCard = () => {
    if (!currentRide?.riderName || !currentRide.startCode) return null;
    return (
      <View style={styles.riderCard}>
        <Text style={styles.riderCardTitle}>👥 Course pour {currentRide.riderName}</Text>
        <Text style={styles.riderCode} accessibilityLabel={`Code de départ : ${currentRide.startCode.split('').join(' ')}`}>
          {currentRide.startCode}
        </Text>
        <Text style={styles.riderCardHint}>
          {currentRide.riderName} donne ce code au chauffeur avant de partir. Le chauffeur l'appelle directement.
        </Text>
        <TouchableOpacity
          style={styles.riderSendBtn}
          onPress={() => sendToRider(currentRide)}
          accessibilityRole="button"
          accessibilityLabel={`Envoyer le code et le lien de suivi à ${currentRide.riderName}`}
        >
          <Text style={styles.riderSendText}>📲 Envoyer le code et le suivi à {currentRide.riderName}</Text>
        </TouchableOpacity>
      </View>
    );
  };

  // Step: Entrer les adresses
  if (step === 'location') {
    return (
      <ScrollView style={styles.scrollBg} contentContainerStyle={[styles.confirmScroll, safeScroll]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Où allez-vous ?</Text>

        {/* Commander pour un proche (ex. depuis l'étranger) : vous payez, il voyage */}
        <TouchableOpacity
          style={[styles.riderToggle, forSomeone && styles.riderToggleOn]}
          onPress={() => toggleForSomeone(!forSomeone)}
          accessibilityRole="switch"
          accessibilityState={{ checked: forSomeone }}
          accessibilityLabel="Commander cette course pour un proche"
        >
          <Text style={styles.riderToggleText}>
            {forSomeone ? '✅' : '👥'} C'est pour un proche (je commande et je paie pour lui)
          </Text>
        </TouchableOpacity>
        {forSomeone && (
          <View style={styles.riderBox}>
            <TextInput
              style={styles.landmarkInput}
              placeholder="Nom de votre proche"
              value={riderName}
              onChangeText={setRiderName}
              maxLength={60}
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Nom de votre proche"
            />
            <TextInput
              style={styles.landmarkInput}
              placeholder="Son numéro au Cameroun (ex. 6 90 12 34 56)"
              value={riderPhone}
              onChangeText={setRiderPhone}
              keyboardType="phone-pad"
              maxLength={20}
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Numéro de votre proche"
            />
            <Text style={styles.stopsHint}>
              Choisissez ci-dessous le départ de votre proche sur la carte. Le chauffeur l'appellera. Votre proche
              recevra un code à 4 chiffres à lui donner avant de partir, et pourra suivre le chauffeur en direct.
            </Text>
          </View>
        )}

        {/* Carte avec la position du passager */}
        <RideMap pickup={pickupCoords} height={180} pickupLabel={pickupAddress} />

        <View style={styles.inputContainer}>
          <View style={styles.dotGreen} />
          <TextInput
            style={styles.input}
            placeholder="📍 Point de départ"
            value={pickupAddress}
            onChangeText={setPickupAddress}
            placeholderTextColor={colors.textLight}
            accessibilityLabel="Adresse de départ"
          />
        </View>

        <TouchableOpacity
          style={styles.myLocationBtn}
          onPress={useMyLocation}
          disabled={locating}
          accessibilityLabel="Utiliser ma position actuelle"
          accessibilityRole="button"
        >
          {locating ? (
            <ActivityIndicator color={colors.primary} size="small" />
          ) : (
            <Text style={styles.myLocationText}>📍 Utiliser ma position actuelle</Text>
          )}
        </TouchableOpacity>

        {/* Alternative au GPS : choisir le départ par recherche de lieu */}
        <TouchableOpacity
          style={styles.myLocationBtn}
          onPress={() => setShowPickupPicker(true)}
          accessibilityLabel="Choisir le point de départ sur la carte"
          accessibilityRole="button"
        >
          <Text style={styles.myLocationText}>🗺️ Choisir le départ sur la carte</Text>
        </TouchableOpacity>
        {!pickupLocated && !locating && (
          <Text style={styles.pickupWarning}>
            ⚠️ Position de départ inconnue : utilisez votre position ou choisissez le départ sur la carte.
          </Text>
        )}

        {/* Repère du point de DÉPART (très utile au Cameroun où l'adresse GPS est imprécise) */}
        <TextInput
          style={styles.landmarkInput}
          placeholder="🧭 Repère du départ (ex: carrefour Total, portail bleu)"
          value={pickupLandmark}
          onChangeText={setPickupLandmark}
          placeholderTextColor={colors.textLight}
          accessibilityLabel="Repère du point de départ"
        />

        {/* Arrêts en chemin : un détour pour déposer ou récupérer quelqu'un avant la destination */}
        {stops.map((stop, index) => (
          <View key={`${index}-${stop.lat}-${stop.lng}`} style={styles.inputContainer}>
            <View style={styles.dotStop} />
            <TouchableOpacity
              style={styles.destBtn}
              onPress={() => setStopEditIndex(index)}
              accessibilityLabel={`Modifier l'arrêt ${index + 1}`}
              accessibilityRole="button"
            >
              <Text style={styles.destBtnText} numberOfLines={1}>
                Arrêt {index + 1} : {stop.address}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.stopRemove}
              onPress={() => removeStop(index)}
              accessibilityLabel={`Retirer l'arrêt ${index + 1}`}
              accessibilityRole="button"
            >
              <Text style={styles.stopRemoveText}>✕</Text>
            </TouchableOpacity>
          </View>
        ))}
        {stops.length < MAX_STOPS && (
          <TouchableOpacity
            style={styles.myLocationBtn}
            onPress={() => setStopEditIndex(stops.length)}
            accessibilityLabel="Ajouter un arrêt en chemin"
            accessibilityRole="button"
          >
            <Text style={styles.myLocationText}>➕ Ajouter un arrêt en chemin (détour)</Text>
          </TouchableOpacity>
        )}
        {stops.length > 0 && (
          <Text style={styles.stopsHint}>
            Le chauffeur passera par vos arrêts dans cet ordre. Le prix est calculé sur tout l'itinéraire.
          </Text>
        )}

        {/* Destination : choisie sur la carte (pas de saisie d'adresse postale) */}
        <View style={styles.inputContainer}>
          <View style={styles.dotRed} />
          <TouchableOpacity
            style={styles.destBtn}
            onPress={() => setShowDestPicker(true)}
            accessibilityLabel="Choisir la destination sur la carte"
            accessibilityRole="button"
          >
            <Text style={[styles.destBtnText, !dropoffAddress && styles.destBtnPlaceholder]} numberOfLines={1}>
              {dropoffAddress ? dropoffAddress : '📍 Choisir la destination sur la carte'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Repère de la DESTINATION (adapté au Cameroun) */}
        <TextInput
          style={styles.landmarkInput}
          placeholder="🧭 Repère de l'arrivée (ex: après la pharmacie, immeuble rouge)"
          value={landmark}
          onChangeText={setLandmark}
          placeholderTextColor={colors.textLight}
          accessibilityLabel="Repère de la destination"
        />

        <TouchableOpacity
          style={[styles.button, (!pickupAddress || !dropoffAddress) && styles.buttonDisabled]}
          onPress={handleGetEstimates}
          disabled={!pickupAddress || !dropoffAddress || isLoading}
          accessibilityLabel="Rechercher un trajet"
          accessibilityRole="button"
        >
          {isLoading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>Voir les tarifs</Text>
          )}
        </TouchableOpacity>

        {/* Sélecteur du point de DÉPART (même composant que la destination) */}
        <DestinationPicker
          visible={showPickupPicker}
          initialCenter={pickupCoords}
          title="Choisir le point de départ"
          onConfirm={onPickupPicked}
          onClose={() => setShowPickupPicker(false)}
        />

        {/* Sélecteur d'un arrêt en chemin */}
        <DestinationPicker
          visible={stopEditIndex !== null}
          initialCenter={
            stopEditIndex !== null && stops[stopEditIndex]
              ? { lat: stops[stopEditIndex].lat, lng: stops[stopEditIndex].lng }
              : pickupCoords
          }
          title={stopEditIndex !== null ? `Choisir l'arrêt ${stopEditIndex + 1}` : 'Choisir un arrêt'}
          onConfirm={onStopPicked}
          onClose={() => setStopEditIndex(null)}
        />

        {/* Sélecteur de destination plein écran (carte OSM + recherche) */}
        <DestinationPicker
          visible={showDestPicker}
          initialCenter={dropoffCoords}
          onConfirm={onDestinationPicked}
          onClose={() => setShowDestPicker(false)}
        />
      </ScrollView>
    );
  }

  // Step: Choisir le véhicule
  if (step === 'vehicle') {
    return (
      <View style={[styles.container, safeTop, { paddingBottom: insets.bottom + spacing.md }]}>
        <Text style={styles.title}>Choisir votre véhicule</Text>
        {stops.length > 0 && (
          <Text style={styles.stopsHint}>
            🛑 {stops.length} arrêt{stops.length > 1 ? 's' : ''} en chemin : prix calculé sur tout l'itinéraire.
          </Text>
        )}

        <FlatList
          data={vehicleOptions}
          keyExtractor={(item) => item.type}
          renderItem={({ item }) => {
            const estimate = estimates.find((e) => e.vehicleType === item.type);
            const isSelected = selectedVehicle === item.type;

            return (
              <TouchableOpacity
                style={[styles.vehicleCard, isSelected && styles.vehicleCardSelected]}
                onPress={() => setSelectedVehicle(item.type)}
                accessibilityLabel={`${item.name}: ${estimate?.estimatedPrice || ''} francs. ${item.description}`}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
              >
                <Text style={styles.vehicleIcon}>{item.icon}</Text>
                <View style={styles.vehicleInfo}>
                  <Text style={styles.vehicleName}>{item.name}</Text>
                  <Text style={styles.vehicleDesc}>{item.description}</Text>
                  {estimate && (
                    <Text style={styles.vehicleEta}>{estimate.duration} min • {estimate.distance} km</Text>
                  )}
                  {estimate?.airport && (
                    <Text style={styles.airportTag}>✈️ {estimate.airport} : prix fixe</Text>
                  )}
                </View>
                <Text style={[styles.vehiclePrice, isSelected && styles.vehiclePriceSelected]}>
                  {estimate ? `${estimate.estimatedPrice.toLocaleString()} F` : '...'}
                </Text>
              </TouchableOpacity>
            );
          }}
        />

        <TouchableOpacity
          style={styles.button}
          onPress={() => setStep('confirm')}
          accessibilityLabel="Continuer"
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>Continuer</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // Step: Confirmer et payer
  if (step === 'confirm') {
    return (
      <ScrollView style={styles.scrollBg} contentContainerStyle={[styles.confirmScroll, safeScroll]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Confirmer votre course</Text>
        {directPaymentOverlay}

        {/* Résumé */}
        <View style={styles.summaryCard}>
          {forSomeone && (
            <>
              <Text style={styles.summaryLabel}>Passager :</Text>
              <Text style={styles.summaryValue}>{riderName.trim()} ({riderPhone.trim()})</Text>
            </>
          )}
          <Text style={styles.summaryLabel}>De:</Text>
          <Text style={styles.summaryValue}>{pickupAddress}</Text>
          {stops.map((stop, index) => (
            <React.Fragment key={`sum-${index}`}>
              <Text style={styles.summaryLabel}>Arrêt {index + 1}:</Text>
              <Text style={styles.summaryValue}>{stop.address}</Text>
            </React.Fragment>
          ))}
          <Text style={styles.summaryLabel}>À:</Text>
          <Text style={styles.summaryValue}>{dropoffAddress}</Text>
          <Text style={styles.summaryLabel}>Véhicule:</Text>
          <Text style={styles.summaryValue}>
            {vehicleOptions.find((v) => v.type === selectedVehicle)?.name}
          </Text>
          <Text style={styles.summaryLabel}>Prix estimé:</Text>
          <Text style={styles.summaryPrice}>
            {selectedEstimate?.estimatedPrice.toLocaleString()} XAF
          </Text>
          {selectedEstimate?.airport && (
            <Text style={styles.airportTag}>✈️ Course vers {selectedEstimate.airport} : prix fixe</Text>
          )}
        </View>

        {/* Négociation de prix */}
        <View style={styles.negotiateSection}>
          <Text style={styles.negotiateLabel}>💬 Proposer un prix (optionnel)</Text>
          <TextInput
            style={styles.negotiateInput}
            placeholder="Ex: 1500"
            value={proposedPrice}
            onChangeText={setProposedPrice}
            keyboardType="numeric"
            placeholderTextColor={colors.textLight}
            accessibilityLabel="Proposer un prix personnalisé"
          />
        </View>

        {/* Nombre de passagers (masqué pour les motos) */}
        {selectedVehicle !== 'MOTO' && (
          <View style={styles.optionSection}>
            <Text style={styles.optionTitle}>👥 Nombre de passagers</Text>
            <View style={styles.optionRow}>
              {[1, 2, 3, 4].map((n) => (
                <TouchableOpacity
                  key={n}
                  style={[styles.optionChip, passengerCount === n && styles.optionChipSelected]}
                  onPress={() => setPassengerCount(n)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: passengerCount === n }}
                  accessibilityLabel={`${n} passager${n > 1 ? 's' : ''}`}
                >
                  <Text style={[styles.optionChipText, passengerCount === n && styles.optionChipTextSelected]}>
                    {n}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {/* Bagages */}
        <View style={styles.optionSection}>
          <Text style={styles.optionTitle}>🧳 Bagages</Text>
          <View style={styles.optionRow}>
            {([
              { id: 'NONE', label: 'Aucun', icon: '🚫' },
              { id: 'SMALL', label: 'Petit sac', icon: '👜' },
              { id: 'LARGE', label: 'Valise', icon: '🧳' },
            ] as { id: 'NONE' | 'SMALL' | 'LARGE'; label: string; icon: string }[]).map((opt) => (
              <TouchableOpacity
                key={opt.id}
                style={[styles.optionChipWide, luggageSize === opt.id && styles.optionChipSelected]}
                onPress={() => setLuggageSize(opt.id)}
                accessibilityRole="radio"
                accessibilityState={{ selected: luggageSize === opt.id }}
                accessibilityLabel={opt.label}
              >
                <Text style={styles.optionChipIcon}>{opt.icon}</Text>
                <Text style={[styles.optionChipText, luggageSize === opt.id && styles.optionChipTextSelected]}>
                  {opt.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Méthode de paiement */}
        <Text style={styles.paymentTitle}>Paiement</Text>
        {paymentMethods.map((method) => (
          <TouchableOpacity
            key={method.id}
            style={[styles.paymentOption, selectedPayment === method.id && styles.paymentSelected]}
            onPress={() => setSelectedPayment(method.id)}
            accessibilityRole="radio"
            accessibilityState={{ selected: selectedPayment === method.id }}
            accessibilityLabel={method.name}
          >
            <Text style={styles.paymentIcon}>{method.icon}</Text>
            <Text style={styles.paymentName}>{method.name}</Text>
            {selectedPayment === method.id && <Text style={styles.checkmark}>✓</Text>}
          </TouchableOpacity>
        ))}

        <TouchableOpacity
          style={styles.button}
          onPress={handleConfirmRide}
          disabled={isLoading}
          accessibilityLabel="Commander la course"
          accessibilityRole="button"
        >
          {isLoading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>Commander 🚀</Text>
          )}
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // Step: En attente d'un chauffeur
  // (Avant : `step === 'waiting'` gardait cet écran affiché même après acceptation.)
  if (currentRide?.status === 'PENDING' || (step === 'waiting' && !currentRide)) {
    const offers = currentRide?.offers || [];
    return (
      <ScrollView
        style={styles.scrollBg}
        contentContainerStyle={[styles.waitScroll, safeTop, { paddingBottom: insets.bottom + spacing.lg }]}
        keyboardShouldPersistTaps="handled"
      >
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={styles.waitingTitle}>Recherche d'un chauffeur...</Text>
        <Text style={styles.waitingSubtitle}>
          {offers.length > 0 ? 'Des chauffeurs vous font une offre' : 'Veuillez patienter'}
        </Text>
        {currentRide && (
          <Text style={styles.waitingPrice}>
            {currentRide.proposedPrice
              ? `Votre proposition : ${currentRide.proposedPrice.toLocaleString()} F`
              : `Prix estimé : ${currentRide.estimatedPrice.toLocaleString()} F`}
          </Text>
        )}

        {renderRiderCard()}

        {/* Booster : pas de chauffeur ? On ajoute quelques francs pour attirer les chauffeurs proches */}
        <View style={styles.boostBox}>
          <Text style={styles.boostTitle}>🚀 Pas de chauffeur ? Boostez votre prix</Text>
          <Text style={styles.boostHint}>Ajoutez un montant : les chauffeurs proches sont prévenus tout de suite.</Text>
          <View style={styles.boostRow}>
            {[100, 200, 500].map((amount) => (
              <TouchableOpacity
                key={amount}
                style={[styles.boostChip, boostBusy && styles.buttonDisabled]}
                onPress={() => handleBoost(amount)}
                disabled={boostBusy}
                accessibilityRole="button"
                accessibilityLabel={`Ajouter ${amount} francs à ma proposition`}
              >
                <Text style={styles.boostChipText}>+{amount} F</Text>
              </TouchableOpacity>
            ))}
          </View>
          {boostNote && <Text style={styles.boostNote}>{boostNote}</Text>}
        </View>

        {/* Offres des chauffeurs (négociation) : le passager choisit le chauffeur et le prix */}
        {offers.length > 0 && (
          <View style={styles.offersBox}>
            <Text style={styles.offersTitle}>💬 Offres des chauffeurs ({offers.length})</Text>
            {offers.map((offer) => {
              const d = offer.driver;
              const busy = offerBusy === offer.id;
              return (
                <View key={offer.id} style={styles.offerCard}>
                  <View style={styles.offerTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.offerDriver}>{d.firstName} {d.lastName}</Text>
                      <Text style={styles.offerMeta}>
                        {d.averageRating != null ? `⭐ ${Number(d.averageRating).toFixed(1)}` : '⭐ nouveau'}
                        {d.totalTrips ? ` • ${d.totalTrips} course${d.totalTrips > 1 ? 's' : ''}` : ''}
                      </Text>
                      {(d.vehicleBrand || d.vehiclePlate) && (
                        <Text style={styles.offerMeta}>
                          {[d.vehicleBrand, d.vehicleModel].filter(Boolean).join(' ')}{d.vehiclePlate ? ` • ${d.vehiclePlate}` : ''}
                        </Text>
                      )}
                      {offer.etaMin != null && (
                        <Text style={styles.offerMeta}>
                          🕒 Arrive dans ~{offer.etaMin} min{offer.distanceToPickup != null ? ` (${offer.distanceToPickup} km)` : ''}
                        </Text>
                      )}
                    </View>
                    <Text style={styles.offerPrice}>{offer.price.toLocaleString()} F</Text>
                  </View>
                  <View style={styles.offerActions}>
                    <TouchableOpacity
                      style={[styles.offerAccept, busy && styles.buttonDisabled]}
                      onPress={() => handleAcceptOffer(offer)}
                      disabled={!!offerBusy}
                      accessibilityRole="button"
                      accessibilityLabel={`Accepter l'offre de ${d.firstName} à ${offer.price} francs`}
                    >
                      <Text style={styles.offerAcceptText}>{busy ? '...' : `✅ Accepter ${offer.price.toLocaleString()} F`}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.offerDecline, !!offerBusy && styles.buttonDisabled]}
                      onPress={() => handleDeclineOffer(offer)}
                      disabled={!!offerBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Refuser cette offre"
                    >
                      <Text style={styles.offerDeclineText}>✕</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {/* Partage possible dès la commande : le proche verra le chauffeur dès qu'il accepte */}
        {currentRide?.id && (
          <TouchableOpacity
            style={[styles.shareButton, { marginTop: spacing.lg }]}
            onPress={handleShare}
            accessibilityLabel="Partager le trajet"
            accessibilityRole="button"
          >
            <Text style={styles.shareText}>📤 Partager mon trajet</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.button, styles.cancelButton]}
          onPress={handleCancel}
          accessibilityLabel="Annuler la course"
          accessibilityRole="button"
        >
          <Text style={[styles.buttonText, { color: colors.error }]}>Annuler</Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  // Step: Course terminée → confirmation d'arrivée (escrow)
  if (currentRide?.status === 'COMPLETED') {
    return (
      <View style={[styles.container, styles.centerContent, safeTop, { paddingBottom: insets.bottom + spacing.md }]}>
        <Text style={{ fontSize: 56, marginBottom: spacing.md }}>🏁</Text>
        <Text style={styles.waitingTitle}>Course terminée</Text>
        <Text style={styles.waitingSubtitle}>
          Prix : {(currentRide.finalPrice || currentRide.estimatedPrice).toLocaleString()} XAF
        </Text>
        <Text style={[styles.waitingSubtitle, { textAlign: 'center', marginTop: spacing.md, paddingHorizontal: spacing.lg }]}>
          {currentRide.riderName
            ? `Si ${currentRide.riderName} est bien arrivé, confirmez pour payer le chauffeur. Sans action de votre part, le paiement lui sera versé automatiquement dans 30 minutes. Un problème ? Signalez-le avant.`
            : 'Confirmez votre arrivée pour libérer le paiement au chauffeur. Le paiement reste protégé jusqu\'à votre validation.'}
        </Text>

        <TouchableOpacity
          style={[styles.button, { width: '100%' }, confirming && styles.buttonDisabled]}
          onPress={handleConfirmArrival}
          disabled={confirming}
          accessibilityLabel="Confirmer mon arrivée"
          accessibilityRole="button"
        >
          {confirming ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.buttonText}>✅ Confirmer mon arrivée</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.button, styles.cancelButton, { width: '100%' }]}
          onPress={handleDispute}
          accessibilityLabel="Signaler un problème"
          accessibilityRole="button"
        >
          <Text style={[styles.buttonText, { color: colors.error }]}>⚠️ Signaler un problème</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // Step: Course en cours
  return (
    <View style={[styles.container, safeTop, { paddingBottom: insets.bottom + spacing.md }]}>
      {/* Carte temps réel : passager + chauffeur */}
      <RideMap
        pickup={pickupCoords}
        pickupLabel={pickupAddress}
        dropoffLabel={dropoffAddress}
        dropoff={currentRide?.status === 'IN_PROGRESS' ? dropoffCoords : null}
        driver={driverLocation}
        height={220}
      />

      {/* Bandeau ETA / temps d'attente du chauffeur */}
      {(currentRide?.status === 'ACCEPTED' || currentRide?.status === 'DRIVER_ARRIVING') && (
        <View style={styles.etaBanner}>
          {eta ? (
            <>
              <Text style={styles.etaMinutes}>{eta.minutes} min</Text>
              <Text style={styles.etaLabel}>
                Votre chauffeur arrive • {eta.km.toFixed(1)} km
              </Text>
            </>
          ) : (
            <Text style={styles.etaLabel}>📡 En attente de la position du chauffeur...</Text>
          )}
        </View>
      )}

      <View style={styles.rideActiveCard}>
        <Text style={styles.rideStatus}>
          {currentRide?.status === 'ACCEPTED' && '🚗 Chauffeur en route'}
          {currentRide?.status === 'DRIVER_ARRIVING' && '🚗 Chauffeur arrive'}
          {currentRide?.status === 'IN_PROGRESS' && '🛣️ En course'}
        </Text>

        {renderRiderCard()}

        {!!currentRide?.stops?.length && (
          <Text style={styles.stopsHint}>
            🛑 Arrêts : {currentRide.stops.map((s, i) => `${i + 1}. ${s.address}`).join('  •  ')}
          </Text>
        )}

        {currentRide?.driver && (
          <View style={styles.driverInfo}>
            <Text style={styles.driverName}>
              {currentRide.driver.firstName} {currentRide.driver.lastName}
            </Text>
            {currentRide.driver.driverProfile && (
              <>
                <Text style={styles.driverVehicle}>
                  {currentRide.driver.driverProfile.vehicleBrand} • {currentRide.driver.driverProfile.vehiclePlate}
                </Text>
                <Text style={styles.driverRating}>
                  ⭐ {currentRide.driver.driverProfile.averageRating.toFixed(1)}
                </Text>
              </>
            )}
          </View>
        )}

        {/* Actions */}
        <View style={styles.rideActions}>
          <TouchableOpacity
            style={styles.sosButton}
            onPress={handleSOS}
            disabled={sosSending}
            accessibilityLabel="Bouton SOS urgence"
            accessibilityRole="button"
          >
            <Text style={styles.sosText}>{sosSending ? 'Envoi…' : '🚨 SOS'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.shareButton}
            onPress={handleShare}
            accessibilityLabel="Partager le trajet"
            accessibilityRole="button"
          >
            <Text style={styles.shareText}>📤 Partager</Text>
          </TouchableOpacity>
        </View>

        {/* Contacter le chauffeur par chat */}
        {currentRide?.driver?.id && currentRide.id && (
          <TouchableOpacity
            style={styles.chatButton}
            onPress={() => navigation.navigate('Chat', {
              serviceType: 'RIDE',
              serviceId: currentRide.id,
              interlocutor: {
                id: currentRide.driver!.id,
                firstName: currentRide.driver!.firstName,
                lastName: currentRide.driver!.lastName,
              },
            })}
            accessibilityRole="button"
          >
            <Text style={styles.chatButtonText}>💬 Contacter le chauffeur</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.lg,
    // paddingTop / paddingBottom appliqués dynamiquement via les insets
  },
  scrollBg: {
    flex: 1,
    backgroundColor: colors.background,
  },
  confirmScroll: {
    paddingHorizontal: spacing.lg,
    // paddingTop / paddingBottom appliqués dynamiquement via les insets (safeScroll)
  },
  centerContent: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  waitScroll: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  waitingPrice: {
    fontSize: typography.sm,
    fontWeight: '600',
    color: colors.text,
    marginTop: spacing.sm,
  },
  boostBox: {
    alignSelf: 'stretch',
    marginTop: spacing.lg,
    backgroundColor: '#FFF8E1',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#FFE082',
    padding: spacing.md,
  },
  boostTitle: { fontSize: typography.sm, fontWeight: '800', color: colors.text },
  boostHint: { fontSize: typography.xs, color: colors.textSecondary, marginTop: 2 },
  boostRow: { flexDirection: 'row', marginTop: spacing.sm },
  boostChip: {
    flex: 1,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 10,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    marginRight: spacing.sm,
  },
  boostChipText: { color: colors.primary, fontWeight: '800', fontSize: typography.sm },
  boostNote: { fontSize: typography.xs, color: '#8D6E00', marginTop: spacing.sm, fontWeight: '600' },
  offersBox: {
    alignSelf: 'stretch',
    marginTop: spacing.lg,
  },
  offersTitle: {
    fontSize: typography.md,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.sm,
  },
  offerCard: {
    backgroundColor: '#fff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  offerTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  offerDriver: {
    fontSize: typography.md,
    fontWeight: '700',
    color: colors.text,
  },
  offerMeta: {
    fontSize: typography.xs,
    color: colors.textSecondary,
    marginTop: 2,
  },
  offerPrice: {
    fontSize: typography.xl,
    fontWeight: '800',
    color: colors.primary,
    marginLeft: spacing.sm,
  },
  offerActions: {
    flexDirection: 'row',
    marginTop: spacing.md,
  },
  offerAccept: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: spacing.sm + 2,
    alignItems: 'center',
  },
  offerAcceptText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: typography.sm,
  },
  offerDecline: {
    marginLeft: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  offerDeclineText: {
    color: colors.textSecondary,
    fontWeight: '700',
  },
  title: {
    fontSize: typography.xl,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.lg,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  dotGreen: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.success,
    marginRight: spacing.sm,
  },
  riderToggle: {
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  riderToggleOn: {
    borderColor: colors.primary,
    backgroundColor: '#E8F5E9',
  },
  riderToggleText: {
    fontSize: typography.sm,
    fontWeight: '700',
    color: colors.text,
  },
  riderBox: {
    marginBottom: spacing.sm,
  },
  riderCard: {
    alignSelf: 'stretch',
    backgroundColor: '#E8F5E9',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#A5D6A7',
    padding: spacing.md,
    marginTop: spacing.lg,
  },
  riderCardTitle: { fontSize: typography.sm, fontWeight: '800', color: colors.text },
  riderCode: {
    fontSize: 34,
    fontWeight: '900',
    letterSpacing: 8,
    color: colors.primary,
    textAlign: 'center',
    marginVertical: spacing.sm,
  },
  riderCardHint: { fontSize: typography.xs, color: colors.textSecondary, textAlign: 'center' },
  riderSendBtn: {
    backgroundColor: '#25D366',
    borderRadius: 10,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  riderSendText: { color: '#fff', fontWeight: '800', fontSize: typography.sm },
  dotStop: {
    width: 12,
    height: 12,
    borderRadius: 3,
    backgroundColor: colors.secondary,
    marginRight: spacing.sm,
  },
  stopRemove: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  stopRemoveText: {
    fontSize: typography.md,
    color: colors.error,
    fontWeight: '800',
  },
  stopsHint: {
    fontSize: typography.xs,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  dotRed: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.error,
    marginRight: spacing.sm,
  },
  input: {
    flex: 1,
    backgroundColor: '#fff',
    padding: spacing.md,
    borderRadius: 12,
    fontSize: typography.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  button: {
    backgroundColor: colors.primary,
    padding: spacing.md,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: spacing.lg,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  buttonText: {
    color: '#fff',
    fontSize: typography.md,
    fontWeight: '700',
  },
  vehicleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    backgroundColor: '#fff',
    borderRadius: 12,
    marginBottom: spacing.sm,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  vehicleCardSelected: {
    borderColor: colors.primary,
    backgroundColor: '#E8F5E9',
  },
  vehicleIcon: {
    fontSize: 28,
    marginRight: spacing.md,
  },
  vehicleInfo: {
    flex: 1,
  },
  vehicleName: {
    fontSize: typography.md,
    fontWeight: '700',
    color: colors.text,
  },
  vehicleDesc: {
    fontSize: typography.xs,
    color: colors.textSecondary,
  },
  airportTag: {
    fontSize: typography.xs,
    fontWeight: '700',
    color: colors.info,
    marginTop: 2,
  },
  vehicleEta: {
    fontSize: typography.xs,
    color: colors.primary,
    marginTop: 2,
  },
  vehiclePrice: {
    fontSize: typography.lg,
    fontWeight: '800',
    color: colors.text,
  },
  vehiclePriceSelected: {
    color: colors.primary,
  },
  summaryCard: {
    backgroundColor: '#fff',
    padding: spacing.lg,
    borderRadius: 12,
    marginBottom: spacing.md,
  },
  summaryLabel: {
    fontSize: typography.xs,
    color: colors.textSecondary,
    marginTop: spacing.sm,
  },
  summaryValue: {
    fontSize: typography.md,
    color: colors.text,
    fontWeight: '500',
  },
  summaryPrice: {
    fontSize: typography.xl,
    fontWeight: '800',
    color: colors.primary,
    marginTop: 4,
  },
  negotiateSection: {
    marginBottom: spacing.md,
  },
  negotiateLabel: {
    fontSize: typography.sm,
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  negotiateInput: {
    backgroundColor: '#fff',
    padding: spacing.md,
    borderRadius: 12,
    fontSize: typography.md,
    borderWidth: 1,
    borderColor: colors.secondary,
  },
  paymentTitle: {
    fontSize: typography.md,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.sm,
  },
  paymentOption: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    backgroundColor: '#fff',
    borderRadius: 8,
    marginBottom: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  paymentSelected: {
    borderColor: colors.primary,
    backgroundColor: '#E8F5E9',
  },
  paymentIcon: {
    fontSize: 20,
    marginRight: spacing.sm,
  },
  paymentName: {
    flex: 1,
    fontSize: typography.sm,
    color: colors.text,
  },
  checkmark: {
    fontSize: typography.md,
    color: colors.primary,
    fontWeight: '700',
  },
  waitingTitle: {
    fontSize: typography.lg,
    fontWeight: '700',
    color: colors.text,
    marginTop: spacing.lg,
  },
  waitingSubtitle: {
    fontSize: typography.sm,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  cancelButton: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: colors.error,
  },
  destBtn: {
    flex: 1,
    backgroundColor: '#fff',
    padding: spacing.md,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  destBtnText: {
    fontSize: typography.md,
    color: colors.text,
  },
  destBtnPlaceholder: {
    color: colors.textLight,
  },
  landmarkInput: {
    backgroundColor: '#fff',
    padding: spacing.md,
    borderRadius: 12,
    fontSize: typography.sm,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.sm,
  },
  myLocationBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E8F5E9',
    paddingVertical: spacing.sm,
    borderRadius: 10,
    marginBottom: spacing.sm,
  },
  pickupWarning: {
    fontSize: typography.xs,
    color: '#B8860B',
    backgroundColor: '#FFF8E1',
    padding: spacing.sm,
    borderRadius: 8,
    marginBottom: spacing.sm,
  },
  myLocationText: {
    color: colors.primary,
    fontWeight: '700',
    fontSize: typography.sm,
  },
  etaBanner: {
    backgroundColor: colors.primary,
    borderRadius: 14,
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  etaMinutes: {
    color: '#fff',
    fontSize: 30,
    fontWeight: '900',
  },
  etaLabel: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: typography.sm,
    fontWeight: '600',
    marginTop: 2,
  },
  rideActiveCard: {
    backgroundColor: '#fff',
    padding: spacing.lg,
    borderRadius: 16,
    elevation: 4,
  },
  rideStatus: {
    fontSize: typography.lg,
    fontWeight: '700',
    color: colors.primary,
    marginBottom: spacing.md,
  },
  driverInfo: {
    marginBottom: spacing.md,
  },
  driverName: {
    fontSize: typography.md,
    fontWeight: '700',
    color: colors.text,
  },
  driverVehicle: {
    fontSize: typography.sm,
    color: colors.textSecondary,
    marginTop: 2,
  },
  driverRating: {
    fontSize: typography.sm,
    marginTop: 2,
  },
  rideActions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginTop: spacing.md,
  },
  sosButton: {
    backgroundColor: '#FFEBEE',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: 8,
  },
  sosText: {
    color: colors.error,
    fontWeight: '700',
  },
  shareButton: {
    backgroundColor: '#E3F2FD',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: 8,
  },
  shareText: {
    color: colors.info,
    fontWeight: '700',
  },
  chatButton: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: '#E8F5E9',
  },
  chatButtonText: {
    color: colors.primary,
    fontWeight: '700',
    fontSize: typography.md,
  },
  // --- Passagers & Bagages ---
  optionSection: {
    marginBottom: spacing.md,
  },
  optionTitle: {
    fontSize: typography.sm,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.xs,
  },
  optionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
  optionChip: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
    borderWidth: 2,
    borderColor: colors.border,
  },
  optionChipWide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 24,
    backgroundColor: '#fff',
    borderWidth: 2,
    borderColor: colors.border,
  },
  optionChipSelected: {
    borderColor: colors.primary,
    backgroundColor: '#E8F5E9',
  },
  optionChipIcon: {
    fontSize: 16,
  },
  optionChipText: {
    fontSize: typography.sm,
    fontWeight: '600',
    color: colors.text,
  },
  optionChipTextSelected: {
    color: colors.primary,
  },
});
