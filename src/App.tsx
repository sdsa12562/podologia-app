import { useEffect, useState } from 'react';
import { apiClient, getStoredToken } from './api/client';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { PatientDetailPage } from './pages/PatientDetailPage';
import { PatientsPage } from './pages/PatientsPage';
import type { User } from './types';

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [selectedPatientId, setSelectedPatientId] = useState<number | null>(null);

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
    setUser(null);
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
      activeNav="patients"
      onSelectPatients={() => setSelectedPatientId(null)}
      onLogout={() => void handleLogout()}
    >
      {selectedPatientId !== null ? (
        <PatientDetailPage
          patientId={selectedPatientId}
          currentUser={user}
          onBack={() => setSelectedPatientId(null)}
          onDeleted={() => setSelectedPatientId(null)}
        />
      ) : (
        <PatientsPage onOpenPatient={(id) => setSelectedPatientId(id)} />
      )}
    </Layout>
  );
}

export default App;
