import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';
import LoginPage from './components/LoginPage';
import RegisterPage from './components/RegisterPage';
import ForgotPasswordPage from './components/ForgotPasswordPage';
import ResetPasswordPage from './components/ResetPasswordPage';
import AppShell from './components/layout/AppShell';
import Dashboard from './components/Dashboard';
import ChatAssistant from './components/ChatAssistant';
import RagWorkspace from './components/rag/RagWorkspace';
import AnalyticsPage from './pages/AnalyticsPage';
import StudentsPage from './pages/StudentsPage';
import StudentProfilePage from './pages/StudentProfilePage';
import DepartmentsPage from './pages/DepartmentsPage';
import AttendancePage from './pages/AttendancePage';
import MarksPage from './pages/MarksPage';
import AssignmentsPage from './pages/AssignmentsPage';
import TimetablePage from './pages/TimetablePage';
import CalendarPage from './pages/CalendarPage';
import AnnouncementsPage from './pages/AnnouncementsPage';
import FeesPage from './pages/FeesPage';
import DocumentsPage from './pages/DocumentsPage';
import ReportsPage from './pages/ReportsPage';
import AuditLogsPage from './pages/AuditLogsPage';
import ProfileSettingsPage from './pages/ProfileSettingsPage';

function PublicOnlyRoute({ children }) {
  const { isAuthenticated, isInitializing } = useAuth();

  if (isInitializing) {
    return (
      <div className="smd-auth-loading" role="status" aria-live="polite">
        <span className="smd-spinner" aria-hidden="true" />
        <p className="smd-auth-loading__text">Checking session…</p>
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}

function ProtectedPage({ children, showFloatingAssistant = false }) {
  return (
    <ProtectedRoute>
      <AppShell>
        {children}
        {showFloatingAssistant ? <ChatAssistant /> : null}
      </AppShell>
    </ProtectedRoute>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route
            path="/login"
            element={
              <PublicOnlyRoute>
                <LoginPage />
              </PublicOnlyRoute>
            }
          />
          <Route
            path="/register"
            element={
              <PublicOnlyRoute>
                <RegisterPage />
              </PublicOnlyRoute>
            }
          />
          <Route
            path="/forgot-password"
            element={
              <PublicOnlyRoute>
                <ForgotPasswordPage />
              </PublicOnlyRoute>
            }
          />
          <Route path="/reset-password" element={<ResetPasswordPage />} />

          {/* Overview */}
          <Route path="/dashboard" element={<ProtectedPage showFloatingAssistant><Dashboard /></ProtectedPage>} />
          <Route path="/analytics" element={<ProtectedPage><AnalyticsPage /></ProtectedPage>} />

          {/* Academic Management */}
          <Route path="/students" element={<ProtectedPage><StudentsPage /></ProtectedPage>} />
          <Route path="/students/:id" element={<ProtectedPage><StudentProfilePage /></ProtectedPage>} />
          <Route path="/departments" element={<ProtectedPage><DepartmentsPage defaultTab="departments" /></ProtectedPage>} />
          <Route path="/courses" element={<ProtectedPage><DepartmentsPage defaultTab="courses" /></ProtectedPage>} />
          <Route path="/subjects" element={<ProtectedPage><DepartmentsPage defaultTab="subjects" /></ProtectedPage>} />
          <Route path="/faculty" element={<ProtectedPage><DepartmentsPage defaultTab="faculty" /></ProtectedPage>} />
          <Route path="/attendance" element={<ProtectedPage><AttendancePage /></ProtectedPage>} />
          <Route path="/marks" element={<ProtectedPage><MarksPage /></ProtectedPage>} />
          <Route path="/assignments" element={<ProtectedPage><AssignmentsPage /></ProtectedPage>} />
          <Route path="/timetable" element={<ProtectedPage><TimetablePage /></ProtectedPage>} />
          <Route path="/calendar" element={<ProtectedPage><CalendarPage /></ProtectedPage>} />

          {/* Administration */}
          <Route path="/announcements" element={<ProtectedPage><AnnouncementsPage /></ProtectedPage>} />
          <Route path="/fees" element={<ProtectedPage><FeesPage /></ProtectedPage>} />
          <Route path="/documents" element={<ProtectedPage><DocumentsPage /></ProtectedPage>} />
          <Route path="/reports" element={<ProtectedPage><ReportsPage /></ProtectedPage>} />
          <Route path="/audit" element={<ProtectedPage><AuditLogsPage /></ProtectedPage>} />

          {/* AI Workspace */}
          <Route path="/chatbot" element={<ProtectedPage><ChatAssistant mode="page" /></ProtectedPage>} />
          <Route path="/rag" element={<ProtectedPage><RagWorkspace /></ProtectedPage>} />

          {/* Account */}
          <Route path="/profile" element={<ProtectedPage><ProfileSettingsPage defaultTab="profile" /></ProtectedPage>} />
          <Route path="/settings" element={<ProtectedPage><ProfileSettingsPage defaultTab="settings" /></ProtectedPage>} />

          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
