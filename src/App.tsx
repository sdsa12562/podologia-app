import { useCallback, useEffect, useState } from 'react';
import { apiClient, getStoredToken } from './api/client';
import { Layout, type ActiveNavSection, type SidebarBadges } from './components/Layout';
import { QuickSearchModal } from './components/QuickSearchModal';
import { ScreenLockOverlay } from './components/ScreenLockOverlay';
import { SettingsModal } from './components/SettingsModal';
import { TitleBar } from './components/TitleBar';
import { ToastViewport, toast } from './components/ToastProvider';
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
import type { AppSettings, PublicBranding, User } from './types';
import { setDictationEnabled, setLoyaltyThreshold } from './utils/appPrefs';
import { clearAllPendingFinanceOps } from './utils/pendingFinanceOps';
import { applyAccentPalette } from './utils/themeEngine';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  font_size: 'normal',
  border_style: 'rounded',
  accent_color: 'emerald',
  accent_custom_hex: '#059669',
  reduced_motion: false,
  default_start_page: 'patients',
  login_bg_mode: 'gradient',
  pdf_style: 'color',
  custom_footer: '',
  auto_backup_enabled: true,
  auto_backup_retention: 7,
  last_auto_backup_date: '',
  idle_lock_minutes: 15,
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
  document.documentElement.dataset.reducedMotion = settings.reduced_motion ? 'true' : 'false';
  applyAccentPalette(settings.accent_color || 'emerald', settings.accent_custom_hex || '#059669');
  setDictationEnabled(settings.dictation_enabled !== false);
  if (typeof settings.loyalty_threshold === 'number') {
    setLoyaltyThreshold(settings.loyalty_threshold);
  }
  void window.podologiaAPI?.setTitleBarTheme?.(settings.theme === 'dark' ? 'dark' : 'light');
  try {
    window.localStorage.setItem(
      SETTINGS_CACHE_KEY,
      JSON.stringify({
        theme: settings.theme,
        font_size: settings.font_size,
        border_style: settings.border_style || 'rounded',
        accent_color: settings.accent_color || 'emerald',
        accent_custom_hex: settings.accent_custom_hex || '#059669',
        reduced_motion: Boolean(settings.reduced_motion),
        default_start_page: settings.default_start_page || 'patients',
        login_bg_mode: settings.login_bg_mode || 'gradient',
        pdf_style: settings.pdf_style || 'color',
        custom_footer: settings.custom_footer,
        idle_lock_minutes: settings.idle_lock_minutes ?? 15,
        dictation_enabled: settings.dictation_enabled !== false,
        loyalty_threshold: settings.loyalty_threshold ?? 6,
      })
    );
  } catch {
    // ignore storage errors
  }
}

function todayIsoDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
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
  const [splashMinDone, setSplashMinDone] = useState(false);
  const [activeNav, setActiveNav] = useState<ActiveNavSection>('patients');
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(null);
  const [pendingVisitAppointmentId, setPendingVisitAppointmentId] = useState<number | null>(null);
  const [ocrPresetPatient, setOcrPresetPatient] = useState<PatientPreset | null>(null);
  const [mapaPresetPatient, setMapaPresetPatient] = useState<PatientPreset | null>(null);
  const [consentPresetPatient, setConsentPresetPatient] = useState<PatientPreset | null>(null);
  const [billingPresetPatient, setBillingPresetPatient] = useState<PatientPreset | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => loadCachedSettings());
  const [publicBranding, setPublicBranding] = useState<PublicBranding | null>(null);
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [brandingVersion, setBrandingVersion] = useState(0);
  const [appliedStartPageForUserId, setAppliedStartPageForUserId] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    'appearance' | 'clinic' | 'backups' | 'security' | 'system'
  >('appearance');
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [screenLocked, setScreenLocked] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [sidebarBadges, setSidebarBadges] = useState<SidebarBadges>({
    agendaTodayPending: 0,
    inventoryAlertCount: 0,
    inventoryAlertCritical: false,
    updateAvailable: false,
  });

  useEffect(() => {
    applyUiSettings(settings);
  }, [settings]);

  // Preload public branding & API base URL so LoginPage & Splash reflect custom logo, accent & bg
  const refreshPublicBranding = useCallback(async () => {
    try {
      const [base, branding] = await Promise.all([
        apiClient.resolveAssetUrl(''),
        apiClient.getPublicBranding(),
      ]);
      setApiBaseUrl(base);
      setPublicBranding(branding);
      setSettings((prev) => ({
        ...prev,
        theme: branding.theme,
        accent_color: branding.accent_color,
        accent_custom_hex: branding.accent_custom_hex,
        border_style: branding.border_style,
        reduced_motion: branding.reduced_motion,
        login_bg_mode: branding.login_bg_mode,
        has_custom_logo: branding.has_custom_logo,
        has_login_bg: branding.has_login_bg,
      }));
    } catch {
      // ignore offline preload failure
    }
  }, []);

  useEffect(() => {
    void refreshPublicBranding();
  }, [refreshPublicBranding]);

  // Global 401 session-expired listener: cleanly return to Login instead of leaving broken screens
  useEffect(() => {
    function handleSessionExpired() {
      clearAllPendingFinanceOps();
      setUser(null);
      setScreenLocked(false);
      setQuickSearchOpen(false);
      setSettingsOpen(false);
      setSelectedPatientId(null);
      setAppliedStartPageForUserId(null);
      toast.warning('Tu sesión expiró. Inicia sesión de nuevo.');
    }
    window.addEventListener('podologia:session-expired', handleSessionExpired);
    return () => window.removeEventListener('podologia:session-expired', handleSessionExpired);
  }, []);

  // Global Ctrl+K (Quick-Jump Search) & Ctrl+L (1-Click Screen Lock) shortcuts
  useEffect(() => {
    if (!user) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setQuickSearchOpen(false);
        setScreenLocked(true);
        return;
      }
      if (!screenLocked && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, screenLocked]);

  // Automatic idle screen lock (configurable in Settings; 0 = disabled)
  useEffect(() => {
    const idleMinutes = settings.idle_lock_minutes ?? 15;
    if (!user || screenLocked || idleMinutes <= 0) return;

    const timeoutMs = idleMinutes * 60 * 1000;
    let timerId = window.setTimeout(() => {
      setQuickSearchOpen(false);
      setScreenLocked(true);
    }, timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        setQuickSearchOpen(false);
        setScreenLocked(true);
      }, timeoutMs);
    };

    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }

    return () => {
      window.clearTimeout(timerId);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
    };
  }, [user, screenLocked, settings.idle_lock_minutes]);

  const refreshSidebarBadges = useCallback(async () => {
    if (!user) return;
    try {
      const today = todayIsoDate();
      const [apptRes, invRes] = await Promise.all([
        apiClient.listAppointments({ date: today }).catch(() => null),
        apiClient.listInventory().catch(() => null),
      ]);

      setSidebarBadges((prev) => ({
        ...prev,
        agendaTodayPending: apptRes ? apptRes.summary.programada : prev.agendaTodayPending,
        inventoryAlertCount: invRes
          ? invRes.summary.low_stock + invRes.summary.expiring_soon + invRes.summary.expired
          : prev.inventoryAlertCount,
        inventoryAlertCritical: invRes
          ? invRes.summary.out_of_stock > 0 || invRes.summary.expired > 0
          : prev.inventoryAlertCritical,
      }));
    } catch {
      // keep previous counts quietly
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    void refreshSidebarBadges();
    const interval = window.setInterval(() => {
      void refreshSidebarBadges();
    }, 60000);
    return () => window.clearInterval(interval);
  }, [user, activeNav, dataVersion, refreshSidebarBadges]);

  useEffect(() => {
    if (!user) return;
    let active = true;
    apiClient
      .getSettings()
      .then((res) => {
        if (active) {
          setSettings(res.settings);
          if (appliedStartPageForUserId !== user.id) {
            const preferred = res.settings.default_start_page || 'patients';
            setActiveNav(preferred);
            setAppliedStartPageForUserId(user.id);
          }
        }
      })
      .catch(() => {
        // Keep current cached settings if fetch fails
      });
    return () => {
      active = false;
    };
  }, [user, appliedStartPageForUserId]);

  useEffect(() => {
    const t = window.setTimeout(() => setSplashMinDone(true), 420);
    return () => window.clearTimeout(t);
  }, []);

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
    clearAllPendingFinanceOps();
    await apiClient.logout();
    setSelectedPatientId(null);
    setPendingVisitAppointmentId(null);
    setOcrPresetPatient(null);
    setMapaPresetPatient(null);
    setConsentPresetPatient(null);
    setBillingPresetPatient(null);
    setQuickSearchOpen(false);
    setScreenLocked(false);
    setAppliedStartPageForUserId(null);
    setActiveNav('patients');
    setUser(null);
    void refreshPublicBranding();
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

  const hasCustomLogo = settings.has_custom_logo ?? publicBranding?.has_custom_logo ?? false;
  const logoSrc = hasCustomLogo
    ? `${apiBaseUrl}/api/settings/branding/logo?v=${brandingVersion}`
    : './assets/logo.png';
  const hasLoginBg = settings.has_login_bg ?? publicBranding?.has_login_bg ?? false;
  const loginBgSrc = hasLoginBg
    ? `${apiBaseUrl}/api/settings/branding/login-bg?v=${brandingVersion}`
    : null;
  const userAvatarSrc =
    user && user.has_avatar
      ? `${apiBaseUrl}/api/auth/users/${user.id}/avatar?v=${brandingVersion}`
      : null;

  if (checkingSession || !splashMinDone) {
    return (
      <>
        <TitleBar />
        <div className="app-splash relative flex min-h-screen flex-col items-center justify-center overflow-hidden p-6 text-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute h-80 w-80 rounded-full bg-emerald-300/25 blur-3xl"
          />
          <div className="relative z-10 flex flex-col items-center">
            <img
              src={logoSrc}
              alt="Cuidando Tus Pies"
              className="keep-circle h-24 w-24 rounded-full bg-white object-cover shadow-xl ring-4 ring-emerald-200/80"
            />
            <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-slate-900">
              Cuidando Tus Pies
            </h1>
            <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-emerald-700">
              Podología Clínica Integral
            </p>
            <div className="mt-6 h-1.5 w-44 overflow-hidden rounded-full bg-emerald-100">
              <div className="splash-bar-animate h-full w-1/3 rounded-full bg-emerald-600" />
            </div>
            <p className="mt-2.5 text-xs font-medium text-slate-500">
              Preparando expedientes locales...
            </p>
          </div>
        </div>
      </>
    );
  }

  if (!user) {
    return (
      <>
        <TitleBar />
        <LoginPage
          onLoginSuccess={(loggedInUser) => setUser(loggedInUser)}
          branding={publicBranding}
          logoSrc={logoSrc}
          loginBgSrc={loginBgSrc}
          apiBaseUrl={apiBaseUrl}
          brandingVersion={brandingVersion}
        />
        <ToastViewport />
      </>
    );
  }

  return (
    <>
      <TitleBar />
      <Layout
        user={user}
        activeNav={activeNav}
        onSelectNav={handleSelectNav}
        onOpenSettings={(tab) => {
          setSettingsInitialTab(tab ?? 'appearance');
          setSettingsOpen(true);
        }}
        onOpenQuickSearch={() => setQuickSearchOpen(true)}
        onLockScreen={() => {
          setQuickSearchOpen(false);
          setScreenLocked(true);
        }}
        onLogout={() => void handleLogout()}
        badges={sidebarBadges}
        customFooter={settings.custom_footer}
        logoSrc={logoSrc}
        userAvatarSrc={userAvatarSrc}
      >
        <div
          key={`${activeNav}-${selectedPatientId ?? 'root'}-${dataVersion}`}
          className="animate-page-enter"
        >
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
              currentUserName={user.nombre_completo}
              onOpenPatient={handleOpenPatient}
              onNavigate={handleSelectNav}
            />
          )}
        </div>
      </Layout>

      <QuickSearchModal
        open={quickSearchOpen}
        isAdmin={user.role === 'podologa'}
        onClose={() => setQuickSearchOpen(false)}
        onOpenPatient={handleOpenPatient}
        onSelectNav={handleSelectNav}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        user={user}
        settings={settings}
        logoSrc={logoSrc}
        apiBaseUrl={apiBaseUrl}
        brandingVersion={brandingVersion}
        onBrandingChanged={() => {
          setBrandingVersion((v) => v + 1);
          void refreshPublicBranding();
          apiClient
            .getCurrentUser()
            .then((fresh) => setUser(fresh))
            .catch(() => undefined);
        }}
        onClose={() => {
          setSettingsOpen(false);
          // Refresh user metadata (e.g., clears default-password warning once changed)
          apiClient
            .getCurrentUser()
            .then((fresh) => setUser(fresh))
            .catch(() => undefined);
        }}
        onSettingsUpdated={(next) => setSettings(next)}
        onUpdateStatusChange={(hasUpdate) =>
          setSidebarBadges((prev) => ({ ...prev, updateAvailable: hasUpdate }))
        }
        onDataRestored={() => {
          setSelectedPatientId(null);
          setDataVersion((v) => v + 1);
          setBrandingVersion((v) => v + 1);
          void refreshPublicBranding();
        }}
      />

      {screenLocked && (
        <ScreenLockOverlay
          user={user}
          logoSrc={logoSrc}
          userAvatarSrc={userAvatarSrc}
          loginBgMode={settings.login_bg_mode ?? 'gradient'}
          loginBgSrc={loginBgSrc}
          onUnlock={() => setScreenLocked(false)}
          onLogout={() => void handleLogout()}
        />
      )}

      <ToastViewport />
    </>
  );
}

export default App;
