import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Menu, VerticalNavigation } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import { APPLICATIONS_PATH, applicationPath, installationLink } from '../routes/paths';
import { activeId, monitoringPath } from '../api/applicationScope';
import { applicationList } from '../api/applications';
import { hasSavedSource } from '../api/appSettings';
import { eventDatasetStore } from '../api/eventDataset';
import { useApplicationRegistry } from '../hooks/useApplicationRegistry';

export default function ApplicationSwitcher({ selected }: { selected?: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const dataset = useDataset();
  const eventDataset = useStore(eventDatasetStore);
  const saved = useStore(hasSavedSource);
  const loadError = useDatasetLoadError();
  const [open, setOpen] = useState(false);
  const { registry, refresh, failed } = useApplicationRegistry(open && !loadError);
  const apps = registry ? activeId ? registry.applications.filter(app => app.id.startsWith('app-'))
    : applicationList(registry, { dataset, eventDataset }) : [];
  const active = activeId ?? selected ?? (pathname === APPLICATIONS_PATH ? undefined : apps[0]?.id);
  const openPath = (path: string, monitored = false) => {
    if (activeId || monitored) window.open(installationLink(path), '_top');
    else navigate(path);
  };
  return <Menu open={open} onOpenChange={value => {
    if (value) refresh();
    setOpen(value);
  }} trigger={<VerticalNavigation.Item
    label="Applications"
    icon={<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none" aria-hidden>
      <path d="m4 8 8-4 8 4-8 4zM4 12l8 4 8-4M4 16l8 4 8-4" />
    </svg>}
    rightElement={<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" /></svg>}
    isActive={pathname === APPLICATIONS_PATH || (!!selected && !pathname.includes('/signals/'))}
  />}>
    <Menu.Item label="Manage applications" onClick={() => openPath(APPLICATIONS_PATH)} />
    {activeId && <Menu.Item label="Installed application" onClick={() => openPath('/')} />}
    {loadError || failed ? <Menu.Item disabled label="Application list unavailable" />
      : !registry ? <Menu.Item disabled label="Loading applications…" />
      : (saved || apps.length > 1) && apps.map((app, index) =>
        <Menu.Item key={app.id} label={app.name} description={(app.monitoring ? 'Monitoring' : activeId || index ? 'Preview' : 'Installed') + ' · ' + app.dataset}
          active={active === app.id} onClick={() => app.monitoring ? openPath(monitoringPath(app.id) + '/', true)
            : openPath(applicationPath(app.id))} />)}
  </Menu>;
}
