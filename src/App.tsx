import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { RoleGate } from './components/RoleGate.tsx';
import { LandingPage } from './pages/LandingPage.tsx';
import { AuthPage } from './pages/AuthPage.tsx';
import { CitizenDashboard, type CitizenSection } from './pages/CitizenDashboard.tsx';
import { WorkerDashboard, type WorkerSection } from './pages/WorkerDashboard.tsx';
import { AdminDashboard, type AdminSection } from './pages/AdminDashboard.tsx';

function citizenRoute(section: CitizenSection) {
  return (
    <RoleGate requiredRole="CITIZEN" portalName="Citizen Portal">
      {({ isShellPreview }) => <CitizenDashboard section={section} isShellPreview={isShellPreview} />}
    </RoleGate>
  );
}

function workerRoute(section: WorkerSection) {
  return (
    <RoleGate requiredRole="WORKER" portalName="Worker Portal">
      {({ isShellPreview }) => <WorkerDashboard section={section} isShellPreview={isShellPreview} />}
    </RoleGate>
  );
}

function adminRoute(section: AdminSection) {
  return (
    <RoleGate requiredRole="ADMINISTRATOR" portalName="Administrator Console">
      {({ isShellPreview }) => <AdminDashboard section={section} isShellPreview={isShellPreview} />}
    </RoleGate>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/map" element={<CitizenDashboard section="map" isShellPreview={false} />} />

            {/* Citizen Portal Routes */}
            <Route path="/citizen" element={citizenRoute('overview')} />
            <Route path="/citizen/report" element={citizenRoute('report')} />
            <Route path="/citizen/complaints" element={citizenRoute('complaints')} />
            <Route path="/citizen/road-impact" element={citizenRoute('roadImpact')} />
            <Route path="/citizen/waste" element={citizenRoute('waste')} />
            <Route path="/citizen/karma" element={<Navigate to="/citizen/complaints" replace />} />
            <Route path="/citizen/map" element={citizenRoute('map')} />
            <Route path="/citizen/notifications" element={citizenRoute('notifications')} />
            <Route path="/citizen/profile" element={citizenRoute('profile')} />
            <Route path="/citizen/*" element={<Navigate to="/citizen" replace />} />

            {/* Field Worker Portal Routes */}
            <Route path="/worker" element={workerRoute('overview')} />
            <Route path="/worker/tasks" element={workerRoute('tasks')} />
            <Route path="/worker/waste" element={workerRoute('waste')} />
            <Route path="/worker/performance" element={workerRoute('performance')} />
            <Route path="/worker/civic-trust" element={<Navigate to="/worker/performance" replace />} />
            <Route path="/worker/notifications" element={workerRoute('notifications')} />
            <Route path="/worker/profile" element={workerRoute('profile')} />
            <Route path="/worker/*" element={<Navigate to="/worker" replace />} />

            {/* Administrator Console Routes */}
            <Route path="/admin" element={adminRoute('overview')} />
            <Route path="/admin/complaints" element={adminRoute('complaints')} />
            <Route path="/admin/waste" element={adminRoute('waste')} />
            <Route path="/admin/facilities" element={adminRoute('facilities')} />
            <Route path="/admin/operations" element={adminRoute('workers')} />
            <Route path="/admin/workers" element={adminRoute('workers')} />
            <Route path="/admin/departments" element={adminRoute('departments')} />
            <Route path="/admin/users" element={adminRoute('users')} />
            <Route path="/admin/sla" element={adminRoute('sla')} />
            <Route path="/admin/audit" element={adminRoute('audit')} />
            <Route path="/admin/analytics" element={adminRoute('analytics')} />
            <Route path="/admin/road-impact" element={adminRoute('roadImpact')} />
            <Route path="/admin/civic-trust" element={adminRoute('karma')} />
            <Route path="/admin/karma" element={<Navigate to="/admin/civic-trust" replace />} />
            <Route path="/admin/ai-analysis" element={adminRoute('aiAnalysis')} />
            <Route path="/admin/feedback" element={adminRoute('feedback')} />
            <Route path="/admin/reports" element={adminRoute('reports')} />
            <Route path="/admin/settings" element={adminRoute('settings')} />
            <Route path="/admin/map" element={adminRoute('map')} />
            <Route path="/admin/notifications" element={adminRoute('notifications')} />
            <Route path="/admin/*" element={<Navigate to="/admin" replace />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
