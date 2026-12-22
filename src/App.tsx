import { useEffect, useState } from 'react';
import { apiClient, getStoredToken } from './api/client';
import { Layout, type ActiveNavSection } from './components/Layout';
import { AgendaPage } from './pages/AgendaPage';
import { BillingPage } from './pages/BillingPage';
import { InventoryPage } from './pages/InventoryPage';
import { LoginPage } from './pages/LoginPage';
import { OcrScannerPage } from './pages/OcrScannerPage';
import { PatientDetailPage } from './pages/PatientDetailPage';
import { PatientsPage } from './pages/PatientsPage';
import type { User } from './types';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [activeNav, setActiveNav] = useState<ActiveNavSection>('patients');
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(null);
  const [pendingVisitAppointmentId, setPendingVisitAppointmentId] = useState<number | null>(null);
  const [ocrPresetPatient, setOcrPresetPatient] = useState<{
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  } | null>(null);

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
    setActiveNav('patients');
    setUser(null);
  }

  function handleSelectNav(nav: ActiveNavSection) {
    setActiveNav(nav);
    setSelectedPatientId(null);
    setPendingVisitAppointmentId(null);
    if (nav !== 'ocr') {
      setOcrPresetPatient(null);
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

  function handleScanForPatient(patient: {
    id: number;
    apellidos: string;
    nombres: string;
    telefono?: string | null;
  }) {
    setOcrPresetPatient(patient);
    setSelectedPatientId(null);
    setActiveNav('ocr');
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
    <Layout
      user={user}
      activeNav={activeNav}
      onSelectNav={handleSelectNav}
      onLogout={() => void handleLogout()}
    >
      {activeNav === 'agenda' ? (
        <AgendaPage
          currentUser={user}
          onOpenPatient={handleOpenPatient}
          onStartVisitForAppointment={handleStartVisitForAppointment}
        />
      ) : activeNav === 'inventory' ? (
        <InventoryPage currentUser={user} />
      ) : activeNav === 'billing' ? (
        <BillingPage currentUser={user} onOpenPatient={handleOpenPatient} />
      ) : activeNav === 'ocr' ? (
        <OcrScannerPage
          currentUser={user}
          presetPatient={ocrPresetPatient}
          onClearPresetPatient={() => setOcrPresetPatient(null)}
          onOpenPatient={handleOpenPatient}
        />
      ) : selectedPatientId !== null ? (
        <PatientDetailPage
          patientId={selectedPatientId}
          currentUser={user}
          initialAppointmentId={pendingVisitAppointmentId}
          onConsumedInitialAppointment={() => setPendingVisitAppointmentId(null)}
          onScanDocument={handleScanForPatient}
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
        <PatientsPage onOpenPatient={handleOpenPatient} />
      )}
    </Layout>
  );
}

export default App;
