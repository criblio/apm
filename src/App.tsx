// Must stay the first import: sets the dataset default before any module
// that builds KQL at import time is evaluated (see datasetDefault.ts).
import { DEFAULT_DATASET } from './datasetDefault';
import { scope } from './api/applicationScope';
import { BrowserRouter, Routes, Route, Navigate, useHref, useNavigate } from 'react-router-dom';
import { RouterProvider as AriaRouterProvider } from '@capra/core';
import type { ReactNode } from 'react';
import AppShell from './components/AppShell';
import { DatasetProvider } from '@criblio/app-utils/dataset-provider';
import { loadDatasetAndApplySettings } from './api/appSettings';
import OverviewPage from './routes/OverviewPage';
import SearchPage from './routes/SearchPage';
import TraceView from './routes/TraceView';
import ComparePage from './routes/ComparePage';
import SystemArchPage from './routes/SystemArchPage';
import ServiceDetailPage from './routes/ServiceDetailPage';
import LogsPage from './routes/LogsPage';
import MetricsPage from './routes/MetricsPage';
import InvestigatePage from './routes/InvestigatePage';
import SettingsPage from './routes/SettingsPage';
import SetupPage from './routes/SetupPage';
import ServicesListPage from './routes/ServicesListPage';
import AlertsPage from './routes/AlertsPage';
import IncidentPage from './routes/IncidentPage';
import ErrorsPage from './routes/ErrorsPage';
import NotFoundPage from './routes/NotFoundPage';
import { APPLICATION_PATH, APPLICATIONS_PATH, CONFIGURATION_PATH, SETUP_PATH } from './routes/paths';
import ApplicationsPage from './routes/ApplicationsPage';
import ResilienceBoundary from './components/ResilienceBoundary';

function contained(name: string, page: ReactNode): ReactNode {
  return <ResilienceBoundary title={`${name} is temporarily unavailable`}>{page}</ResilienceBoundary>;
}

/**
 * Bridges React Router's navigate/useHref into the Capra (react-aria-
 * components) router context so Capra primitives with `href` props —
 * VerticalNavigation.Item, Link, ButtonLink, etc. — do client-side
 * navigation through React Router instead of full-page transitions.
 * Must live INSIDE BrowserRouter so useNavigate is callable.
 */
function CapraRouterBridge({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <AriaRouterProvider navigate={navigate} useHref={useHref}>
      {children}
    </AriaRouterProvider>
  );
}

/**
 * `otel` is already in the dataset store from `./datasetDefault` (module
 * scope); `defaultDataset` is the framework's own render-time guard for the
 * same thing and never overwrites it. On mount the provider makes one read of
 * `settings/app` through `loadDatasetAndApplySettings`, which applies the
 * saved flags (stream filter, cadence, low-volume and metrics)
 * and returns the dataset for the provider to set. A failed
 * read keeps the defaults and is recorded for `useDatasetLoadError()`.
 */
export default function App() {
  return (
    <DatasetProvider defaultDataset={DEFAULT_DATASET} loadDataset={loadDatasetAndApplySettings}>
      <BrowserRouter basename={(window.CRIBL_BASE_PATH ?? '/').replace(/\/$/, '') + scope.path || '/'}>
        <CapraRouterBridge>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={contained('Overview', <OverviewPage />)} />
            <Route path={APPLICATIONS_PATH} element={contained('Applications', <ApplicationsPage />)} />
            <Route path={APPLICATION_PATH} element={contained('Application', <ApplicationsPage />)} />
            <Route path="/services" element={contained('Services', <ServicesListPage />)} />
            <Route path="/map" element={contained('Service Map', <SystemArchPage />)} />
            <Route path="/traces" element={contained('Trace Search', <SearchPage />)} />
            <Route path="/logs" element={contained('Logs', <LogsPage />)} />
            <Route path="/metrics" element={contained('Metrics', <MetricsPage />)} />
            <Route path="/alerts" element={contained('Alerts', <AlertsPage />)} />
            <Route path="/incident/:incidentId" element={contained('Incident', <IncidentPage />)} />
            <Route path="/errors" element={contained('Errors', <ErrorsPage />)} />
            <Route path="/investigate/:sessionId?" element={contained('Investigator', <InvestigatePage />)} />
            <Route path={CONFIGURATION_PATH} element={contained('Configuration', <SettingsPage />)} />
            <Route path={SETUP_PATH} element={contained('Guided setup', <SetupPage />)} />
            <Route path="/trace/:traceId" element={contained('Trace', <TraceView />)} />
            <Route path="/compare" element={contained('Trace Compare', <ComparePage />)} />
            <Route path="/compare/:idA/:idB" element={contained('Trace Compare', <ComparePage />)} />
            <Route path="/service/:serviceName" element={contained('Service Detail', <ServiceDetailPage />)} />
            {/* Backwards compat redirects */}
            <Route path="/search" element={<Navigate to="/traces" replace />} />
            <Route path="/signals/traces" element={<Navigate to="/traces" replace />} />
            <Route path="/signals/logs" element={<Navigate to="/logs" replace />} />
            <Route path="/signals/metrics" element={<Navigate to="/metrics" replace />} />
            <Route path="/architecture" element={<Navigate to="/map" replace />} />
            <Route path="/services/architecture" element={<Navigate to="/map" replace />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
        </CapraRouterBridge>
      </BrowserRouter>
    </DatasetProvider>
  );
}
