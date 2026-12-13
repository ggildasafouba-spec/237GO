import React, { useEffect } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createStackNavigator } from '@react-navigation/stack';
import { ActivityIndicator, View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { useAuthStore } from '../store/authStore';
import { colors } from '../theme';

// Screens
import LoginScreen from '../screens/LoginScreen';
import ForgotPasswordScreen from '../screens/ForgotPasswordScreen';
import HomeScreen from '../screens/HomeScreen';
import RideScreen from '../screens/RideScreen';
import WalletScreen from '../screens/WalletScreen';
import DeliveryScreen from '../screens/DeliveryScreen';
import MarketScreen from '../screens/MarketScreen';
import CarpoolScreen from '../screens/CarpoolScreen';
import ProfileScreen from '../screens/ProfileScreen';
import RatingScreen from '../screens/RatingScreen';
import DriverScreen from '../screens/DriverScreen';
import HistoryScreen from '../screens/HistoryScreen';
import RentalScreen from '../screens/RentalScreen';
import BusinessScreen from '../screens/BusinessScreen';
import PlaceholderScreen from '../screens/PlaceholderScreen';
import BecomeDriverScreen from '../screens/BecomeDriverScreen';
import BecomeMerchantScreen from '../screens/BecomeMerchantScreen';
import AssistantScreen from '../screens/AssistantScreen';
import HelpScreen from '../screens/HelpScreen';
import DeleteAccountScreen from '../screens/DeleteAccountScreen';
import MerchantScreen from '../screens/MerchantScreen';
import MessagesScreen from '../screens/MessagesScreen';
import ChatScreen from '../screens/ChatScreen';
import NotificationsScreen from '../screens/NotificationsScreen';

const Stack = createStackNavigator();
const Tab = createBottomTabNavigator();

function TabIcon({ label, focused }: { label: string; focused: boolean }) {
  const icons: Record<string, string> = {
    Accueil: '🏠',
    Course: '🚗',
    Portefeuille: '💰',
    Chauffeur: '🚕',
    Boutique: '🏪',
    Plus: '⚙️',
  };
  return (
    <Text style={{ fontSize: focused ? 22 : 18, opacity: focused ? 1 : 0.5 }}>
      {icons[label] || '📱'}
    </Text>
  );
}

function PassengerTabs() {
  return (
    <Tab.Navigator
      id="PassengerTabs"
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarStyle: { height: 60, paddingBottom: 8, paddingTop: 4 },
        tabBarIcon: ({ focused }) => <TabIcon label={route.name} focused={focused} />,
      })}
    >
      <Tab.Screen
        name="Accueil"
        component={HomeScreen}
        options={{ tabBarAccessibilityLabel: "Page d'accueil" }}
      />
      <Tab.Screen
        name="Course"
        component={RideScreen}
        options={{ tabBarAccessibilityLabel: 'Commander une course' }}
      />
      <Tab.Screen
        name="Portefeuille"
        component={WalletScreen}
        options={{ tabBarAccessibilityLabel: 'Mon portefeuille' }}
      />
      <Tab.Screen
        name="Plus"
        component={ProfileScreen}
        options={{ tabBarAccessibilityLabel: "Plus d'options" }}
      />
    </Tab.Navigator>
  );
}

function DriverTabs() {
  return (
    <Tab.Navigator
      id="DriverTabs"
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarStyle: { height: 60, paddingBottom: 8, paddingTop: 4 },
        tabBarIcon: ({ focused }) => <TabIcon label={route.name} focused={focused} />,
      })}
    >
      <Tab.Screen
        name="Chauffeur"
        component={DriverScreen}
        options={{ tabBarAccessibilityLabel: 'Mode chauffeur' }}
      />
      <Tab.Screen
        name="Accueil"
        component={HomeScreen}
        options={{ tabBarAccessibilityLabel: "Page d'accueil" }}
      />
      <Tab.Screen
        name="Portefeuille"
        component={WalletScreen}
        options={{ tabBarAccessibilityLabel: 'Mon portefeuille' }}
      />
      <Tab.Screen
        name="Plus"
        component={ProfileScreen}
        options={{ tabBarAccessibilityLabel: "Plus d'options" }}
      />
    </Tab.Navigator>
  );
}

function MerchantTabs() {
  return (
    <Tab.Navigator
      id="MerchantTabs"
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textSecondary,
        tabBarStyle: { height: 60, paddingBottom: 8, paddingTop: 4 },
        tabBarIcon: ({ focused }) => <TabIcon label={route.name} focused={focused} />,
      })}
    >
      <Tab.Screen
        name="Boutique"
        component={MerchantScreen}
        options={{ tabBarAccessibilityLabel: 'Ma boutique' }}
      />
      <Tab.Screen
        name="Accueil"
        component={HomeScreen}
        options={{ tabBarAccessibilityLabel: "Page d'accueil" }}
      />
      <Tab.Screen
        name="Portefeuille"
        component={WalletScreen}
        options={{ tabBarAccessibilityLabel: 'Mon portefeuille' }}
      />
      <Tab.Screen
        name="Plus"
        component={ProfileScreen}
        options={{ tabBarAccessibilityLabel: "Plus d'options" }}
      />
    </Tab.Navigator>
  );
}

function getMainTabs(role?: string) {
  if (role === 'DRIVER') return DriverTabs;
  if (role === 'MERCHANT') return MerchantTabs;
  return PassengerTabs;
}

export default function AppNavigator() {
  const { isAuthenticated, isLoading, loadUser, user } = useAuthStore();
  // Sur grand écran (web/ordinateur), on encadre l'app dans un gabarit "téléphone"
  // centré, pour qu'aucun écran ne s'étire sur toute la largeur.
  const { width } = useWindowDimensions();
  const isWide = width >= 700;

  useEffect(() => {
    loadUser();
  }, []);

  if (isLoading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.primary }}>
        <Text style={{ fontSize: 36, fontWeight: '900', color: '#fff', marginBottom: 12 }}>237GO</Text>
        <ActivityIndicator size="large" color="#fff" />
      </View>
    );
  }

  const appTree = (
    <NavigationContainer>
      <Stack.Navigator id="AppStack" screenOptions={{ headerShown: false }}>
        {!isAuthenticated ? (
          <>
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
          </>
        ) : (
          <>
            <Stack.Screen
              name="Main"
              component={getMainTabs(user?.role)}
            />
            <Stack.Screen name="Ride" component={RideScreen} />
            <Stack.Screen name="Delivery" component={DeliveryScreen} />
            <Stack.Screen name="Market" component={MarketScreen} />
            <Stack.Screen name="Carpool" component={CarpoolScreen} />
            <Stack.Screen name="Rental" component={RentalScreen} />
            <Stack.Screen name="Business" component={BusinessScreen} />
            <Stack.Screen name="Profile" component={ProfileScreen} />
            <Stack.Screen name="Rating" component={RatingScreen} />
            <Stack.Screen name="DriverMode" component={DriverScreen} />
            <Stack.Screen name="History" component={HistoryScreen} />
            <Stack.Screen name="BecomeDriver" component={BecomeDriverScreen} />
            <Stack.Screen name="Assistant" component={AssistantScreen} />
            <Stack.Screen name="Help" component={HelpScreen} />
            <Stack.Screen name="DeleteAccount" component={DeleteAccountScreen} />
            <Stack.Screen name="Messages" component={MessagesScreen} />
            <Stack.Screen name="Chat" component={ChatScreen} />
            <Stack.Screen name="BecomeMerchant" component={BecomeMerchantScreen} />
            <Stack.Screen name="Wallet" component={WalletScreen} />
            <Stack.Screen name="Notifications" component={NotificationsScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );

  // Petit écran (téléphone) : plein écran normal.
  if (!isWide) return appTree;

  // Grand écran : gabarit téléphone centré sur un fond sombre.
  return (
    <View style={styles.webBackdrop}>
      <View style={styles.phoneFrame}>{appTree}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  webBackdrop: {
    flex: 1,
    backgroundColor: '#0C1310',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneFrame: {
    width: '100%',
    maxWidth: 480,
    height: '100%',
    maxHeight: 920,
    backgroundColor: colors.background,
    overflow: 'hidden',
    borderRadius: 24,
    // ombre (web)
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 40,
    shadowOffset: { width: 0, height: 20 },
  },
});
