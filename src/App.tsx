import { useEffect, useState } from 'react';
import { apiClient, getStoredToken } from './api/client';
import { Layout, type ActiveNavSection } from './components/Layout';
import { SettingsModal } from './components/SettingsModal';
import { AgendaPage } from './pages/AgendaPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { BillingPage } from './pages/BillingPage';
import { CartaConsentimientoPage } from './pages/CartaConsentimientoPage';
import { InventoryPage } from './pages/InventoryPage';
import { LoginPage } from './pages/LoginPage';
import { MapaPodalPage } from './pages/MapaPodalPage';
import { OcrScannerPage } from './pages/OcrScannerPage';
import { PatientDetailPage } from './pages/PatientDetailPage';
import { PatientsPage } from './pages/PatientsPage';
import { ReportsPage } from './pages/ReportsPage';
import type { AppSettings, User } from './types';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  font_size: 'normal',
  border_style: 'rounded',
  custom_footer: 'Cuidando Tus Pies · Podología Clínica',
  auto_backup_enabled: true,
  auto_backup_retention: 7,
  last_auto_backup_date: '',
};

const SETTINGS_CACHE_KEY = 'podologia_ui_settings';

function loadCachedSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function applyUiSettings(settings: AppSettings) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', settings.theme === 'dark');
  document.documentElement.dataset.fontSize = settings.font_size;
  document.documentElement.dataset.borderStyle = settings.border_style || 'rounded';
  try {
    window.localStorage.setItem(
      SETTINGS_CACHE_KEY,
      JSON.stringify({
        theme: settings.theme,
        font_size: settings.font_size,
        border_style: settings.border_style || 'rounded',
        custom_footer: settings.custom_footer,
      })
    );
  } catch {
    // ignore storage errors
  }
}

interface PatientPreset {
  id: number;
  apellidos: string;
  nombres: string;
  telefono?: string | null;
  visitId?: number;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeNav, setActiveNav] = useState<ActiveNavSection>('patients');
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(null);
  const [pendingVisitAppointmentId, setPendingVisitAppointmentId] = useState<number | null>(null);
  const [ocrPresetPatient, setOcrPresetPatient] = useState<PatientPreset | null>(null);
  const [mapaPresetPatient, setMapaPresetPatient] = useState<PatientPreset | null>(null);
  const [consentPresetPatient, setConsentPresetPatient] = useState<PatientPreset | null>(null);
  const [billingPresetPatient, setBillingPresetPatient] = useState<PatientPreset | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => loadCachedSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    applyUiSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    apiClient
      .getSettings()
      .then((res) => {
        if (active) {
          setSettings(res.settings);
        }
      })
      .catch(() => {
        // Keep current cached settings if fetch fails
      });
    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    let active = true;
    const token = getStoredToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }

    apiClient
      .getCurrentUser()
      .then((currentUser) => {
        if (active) {
          setUser(currentUser);
        }
      })
      .catch(() => {
        if (active) {
          setUser(null);
        }
      })
      .finally(() => {
        if (active) {
          setCheckingSession(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleLogout() {
    await apiClient.logout();
    setSelectedPatientId(null);
    setPendingVisitAppointmentId(null);
    setOcrPresetPatient(null);
    setMapaPresetPatient(null);
    setConsentPresetPatient(null);
    setBillingPresetPatient(null);
    setActiveNav('patients');
    setUser(null);
  }

  function handleSelectNav(nav: ActiveNavSection) {
    if (nav === 'logs' && user?.role !== 'podologa') {
      return;
    }
    setActiveNav(nav);
    setSelectedPatientId(null);
    setPendingVisitAppointmentId(null);
    if (nav !== 'ocr') {
      setOcrPresetPatient(null);
    }
    if (nav !== 'mapa_podal') {
      setMapaPresetPatient(null);
    }
    if (nav !== 'consentimiento') {
      setConsentPresetPatient(null);
    }
    if (nav !== 'billing') {
      setBillingPresetPatient(null);
    }
  }

  function handleOpenPatient(id: number) {
    setSelectedPatientId(id);
    setActiveNav('patients');
  }

  function handleStartVisitForAppointment(patientId: number, appointmentId: number) {
    setPendingVisitAppointmentId(appointmentId);
    setSelectedPatientId(patientId);
    setActiveNav('patients');
  }

  function handleScanForPatient(patient: PatientPreset) {
    setOcrPresetPatient(patient);
    setSelectedPatientId(null);
    setActiveNav('ocr');
  }

  function handleOpenMapaPodalForPatient(patient: PatientPreset) {
    setMapaPresetPatient(patient);
    setSelectedPatientId(null);
    setActiveNav('mapa_podal');
  }

  function handleOpenConsentForPatient(patient: PatientPreset) {
    setConsentPresetPatient(patient);
    setSelectedPatientId(null);
    setActiveNav('consentimiento');
  }

  function handleOpenBillingForPatient(patient: PatientPreset) {
    setBillingPresetPatient(patient);
    setSelectedPatientId(null);
    setActiveNav('billing');
  }

  if (checkingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-base font-semibold text-slate-600">
        Iniciando Podología Clínica...
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLoginSuccess={(loggedInUser) => setUser(loggedInUser)} />;
  }

  return (
    <>
      <Layout
        user={user}
        activeNav={activeNav}
        onSelectNav={handleSelectNav}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={() => void handleLogout()}
        customFooter={settings.custom_footer}
      >
        <div key={dataVersion}>
          {activeNav === 'mapa_podal' ? (
            <MapaPodalPage
              currentUser={user}
              presetPatient={mapaPresetPatient}
              onClearPresetPatient={() => setMapaPresetPatient(null)}
              onOpenPatient={handleOpenPatient}
            />
          ) : activeNav === 'consentimiento' ? (
            <CartaConsentimientoPage
              currentUser={user}
              presetPatient={consentPresetPatient}
              onClearPresetPatient={() => setConsentPresetPatient(null)}
              onOpenPatient={handleOpenPatient}
            />
          ) : activeNav === 'agenda' ? (
            <AgendaPage
              currentUser={user}
              onOpenPatient={handleOpenPatient}
              onStartVisitForAppointment={handleStartVisitForAppointment}
            />
          ) : activeNav === 'inventory' ? (
            <InventoryPage currentUser={user} />
          ) : activeNav === 'billing' ? (
            <BillingPage
              currentUser={user}
              presetPatient={billingPresetPatient}
              onClearPresetPatient={() => setBillingPresetPatient(null)}
              onOpenPatient={handleOpenPatient}
            />
          ) : activeNav === 'ocr' ? (
            <OcrScannerPage
              currentUser={user}
              presetPatient={ocrPresetPatient}
              onClearPresetPatient={() => setOcrPresetPatient(null)}
              onOpenPatient={handleOpenPatient}
            />
          ) : activeNav === 'reports' ? (
            <ReportsPage onOpenPatient={handleOpenPatient} />
          ) : activeNav === 'logs' ? (
            <AuditLogsPage currentUser={user} />
          ) : selectedPatientId !== null ? (
            <PatientDetailPage
              patientId={selectedPatientId}
              currentUser={user}
              initialAppointmentId={pendingVisitAppointmentId}
              onConsumedInitialAppointment={() => setPendingVisitAppointmentId(null)}
              onScanDocument={handleScanForPatient}
              onOpenMapaPodal={handleOpenMapaPodalForPatient}
              onOpenConsent={handleOpenConsentForPatient}
              onOpenBilling={handleOpenBillingForPatient}
              onBack={() => {
                setSelectedPatientId(null);
                setPendingVisitAppointmentId(null);
              }}
              onDeleted={() => {
                setSelectedPatientId(null);
                setPendingVisitAppointmentId(null);
              }}
            />
          ) : (
            <PatientsPage
              currentUserRole={user.role}
              onOpenPatient={handleOpenPatient}
              onNavigate={handleSelectNav}
            />
          )}
        </div>
      </Layout>

      <SettingsModal
        open={settingsOpen}
        user={user}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSettingsUpdated={(next) => setSettings(next)}
        onDataRestored={() => {
          setSelectedPatientId(null);
          setDataVersion((v) => v + 1);
        }}
      />
    </>
  );
}

export default App;
