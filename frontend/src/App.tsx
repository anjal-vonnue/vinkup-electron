import { lazy, Suspense } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Routes, Route } from 'react-router';
import { PublicOnlyRoute } from './routes/PublicOnlyRoute';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { AuthProvider } from './context/AuthProvider';
import { ActivityProvider } from './context/ActivityProvider';
import { WorkspaceSessionProvider } from './context/WorkspaceSessionContext';
import { WorkspaceAwareHome } from './routes/WorkspaceAwareHome';
import { queryClient } from './lib/queryClient';
// import FullscreenGate from './components/FullscreenGate';
import LoginPage from './pages/LoginPage/LoginPage';
import ProfilePage from './pages/ProfilePage';
import DashboardPage from './pages/DashboardPage';
import DayOverviewPage from './pages/DayOverviewPage';
import TaskPageSkeleton from './components/TaskPageSkeleton';
import NotFoundPage from './pages/NotFoundPage';
import TypingTestPage from './pages/TypingTestPage/TypingTestPage';
import JournalPage from './pages/JournalPage';
import ResourcesPage from './pages/ResourcesPage/ResourcesPage';
import LeaveRequestsPage from './pages/LeaveRequestsPage';
import HelpPage from './pages/HelpPage';
import ReferencePage from './pages/ReferencePage';
import { useParams } from 'react-router';
import { RoleRoute } from './routes/RoleRoute';
import { CheckpointAttemptGate } from './routes/CheckpointAttemptGate';
import LoaderOverlay from './components/Common/LoadingState';
import CertificatePage from './pages/CertificatePage';
import CertificateVerificationPage from './pages/CertificateVerificationPage/CertificateVerificationPage';
import AppExitDialog from './components/AppExitDialog/AppExitDialog';

const TaskPage = lazy(() => import('./pages/TaskPage'));
const AdminTraineesPage = lazy(() => import('./pages/AdminTraineesPage'));
const AdminTraineePage = lazy(() => import('./pages/AdminTraineePage'));
const StaffLeaveRequestsPage = lazy(() => import('./pages/StaffLeaveRequestsPage'));
const ManagerPage = lazy(() => import('./pages/ManagerPage'));
const ManagerCheckpointsPage = lazy(() => import('./pages/ManagerCheckpointsPage'));
const ManagerCheckpointResultsPage = lazy(
  () => import('./pages/ManagerCheckpointsPage/ManagerCheckpointResultsPage')
);
const CheckpointsPage = lazy(() => import('./pages/CheckpointsPage'));
const CheckpointDetailPage = lazy(() => import('./pages/CheckpointsPage/CheckpointDetailPage'));
const CheckpointAttemptPage = lazy(() => import('./pages/CheckpointsPage/CheckpointAttemptPage'));
const CheckpointSummaryPage = lazy(() => import('./pages/CheckpointsPage/CheckpointSummaryPage'));
const ReactQueryDevtools = import.meta.env.DEV
  ? lazy(() =>
      import('@tanstack/react-query-devtools').then((module) => ({
        default: module.ReactQueryDevtools,
      }))
    )
  : null;

function ReferenceRoute() {
  const { dayId } = useParams();

  if (!dayId) {
    return null;
  }

  return <ReferencePage dayId={dayId} />;
}
export default function App() {
  console.log(import.meta.env.PORT);
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {/* <FullscreenGate> */}
        <ActivityProvider>
          <WorkspaceSessionProvider>
            <Routes>
              <Route element={<ProtectedRoute />}>
                <Route element={<RoleRoute role="trainee" />}>
                  <Route element={<CheckpointAttemptGate />}>
                    <Route path="/profile" element={<ProfilePage />} />
                    <Route path="/help" element={<HelpPage />}></Route>
                    <Route
                      path="/"
                      element={
                        <WorkspaceAwareHome>
                          <DashboardPage />
                        </WorkspaceAwareHome>
                      }
                    />
                    <Route path="/typing-test" element={<TypingTestPage />} />
                    <Route path="/journal" element={<JournalPage />} />
                    <Route path="/resources" element={<ResourcesPage />} />
                    <Route path="/leave-requests" element={<LeaveRequestsPage />} />
                    <Route path="/certificates/:courseId" element={<CertificatePage />} />
                    <Route
                      path="/checkpoints"
                      element={
                        <Suspense fallback={<LoaderOverlay fullPage />}>
                          <CheckpointsPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/checkpoints/attempts/:attemptId"
                      element={
                        <Suspense fallback={<LoaderOverlay fullPage />}>
                          <CheckpointAttemptPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/checkpoints/attempts/:attemptId/summary"
                      element={
                        <Suspense fallback={<LoaderOverlay fullPage />}>
                          <CheckpointSummaryPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/checkpoints/:checkpointId"
                      element={
                        <Suspense fallback={<LoaderOverlay fullPage />}>
                          <CheckpointDetailPage />
                        </Suspense>
                      }
                    />
                    <Route
                      path="/tasks/:taskId"
                      element={
                        <Suspense fallback={<TaskPageSkeleton />}>
                          <TaskPage />
                        </Suspense>
                      }
                    />
                    <Route path="/days/:dayId" element={<DayOverviewPage />} />
                    <Route path="/days/:dayId/references" element={<ReferenceRoute />} />
                  </Route>
                </Route>

                <Route element={<RoleRoute role="mentor" />}>
                  <Route
                    path="/admin"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <AdminTraineesPage />
                      </Suspense>
                    }
                  ></Route>

                  <Route
                    path="/admin/trainees/:traineeId"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <AdminTraineePage />
                      </Suspense>
                    }
                  ></Route>

                  <Route
                    path="/admin/leave-requests"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <StaffLeaveRequestsPage area="admin" />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/admin/verify-certificate"
                    element={<CertificateVerificationPage />}
                  />
                </Route>

                <Route element={<RoleRoute role="manager" />}>
                  <Route
                    path="/manager"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <ManagerPage />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/manager/checkpoints"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <ManagerCheckpointsPage />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/manager/checkpoints/:checkpointId/results"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <ManagerCheckpointResultsPage />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/manager/leave-requests"
                    element={
                      <Suspense fallback={<LoaderOverlay fullPage />}>
                        <StaffLeaveRequestsPage area="manager" />
                      </Suspense>
                    }
                  />
                  <Route
                    path="/manager/verify-certificate"
                    element={<CertificateVerificationPage />}
                  />
                </Route>
              </Route>
              <Route element={<PublicOnlyRoute />}>
                <Route path="/login" element={<LoginPage />} />
              </Route>
              <Route path="/verify-certificate" element={<CertificateVerificationPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
            <AppExitDialog />
            {ReactQueryDevtools && (
              <Suspense fallback={null}>
                <ReactQueryDevtools initialIsOpen={false} buttonPosition="bottom-left" />
              </Suspense>
            )}
          </WorkspaceSessionProvider>
        </ActivityProvider>
        {/* </FullscreenGate> */}
      </AuthProvider>
    </QueryClientProvider>
  );
}
