import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Menu, VerticalNavigation } from '@capra/core';
import { useDataset, useDatasetLoadError } from '@criblio/app-utils/dataset';
import { useStore } from '@criblio/app-utils/store';
import { APPLICATIONS_PATH, applicationPath } from '../routes/paths';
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
  const apps = registry ? applicationList(registry, { dataset, eventDataset }) : [];
  const active = selected ?? (pathname === APPLICATIONS_PATH ? undefined : apps[0]?.id);
  return <Menu open={open} onOpenChange={value => {
    if (value) refresh();
    setOpen(value);
  }} trigger={<VerticalNavigation.Item
    label="Applications"
    icon={<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" fill="none" aria-hidden>
      <path d="m4 8 8-4 8 4-8 4zM4 12l8 4 8-4M4 16l8 4 8-4" />
    </svg>}
    rightElement={<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" /></svg>}
    isActive={!!selected || pathname === APPLICATIONS_PATH}
  />}>
    <Menu.Item label="Manage applications" onClick={() => navigate(APPLICATIONS_PATH)} />
    {loadError || failed ? <Menu.Item disabled label="Application list unavailable" />
      : !registry ? <Menu.Item disabled label="Loading applications…" />
      : (saved || apps.length > 1) && apps.map((app, index) =>
        <Menu.Item key={app.id} label={app.name} description={(index ? 'Preview' : 'Installed') + ' · ' + app.dataset}
          active={active === app.id} onClick={() => navigate(applicationPath(app.id))} />)}
  </Menu>;
}
