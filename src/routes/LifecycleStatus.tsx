import { Button } from '@capra/core';
import { useEffect, useState } from 'react';
import { version } from '../../package.json';
import s from './SettingsSetupStatus.module.css';

export default function LifecycleStatus() {
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(true);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      setChecking(true);
      try {
        const response = await fetch(window.CRIBL_API_URL + '/endpoints/lifecycleStatus', {
          method: 'POST', signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 403) {
          setProblem('Access denied. Ask an administrator to check app permissions.');
          return;
        }
        if (!response.ok) throw new Error();
        const status = await response.json();
        if (controller.signal.aborted) return;
        if (status?.state !== 'ready' || status.schema !== 1 || status.version !== version) {
          throw new Error();
        }
        setReady(true);
        setProblem('');
      } catch {
        if (!controller.signal.aborted) {
          setProblem('Check the backend deployment and app KV in Cribl Apps, then retry.');
        }
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    void check();
    return () => controller.abort();
  }, [attempt]);

  const tone = checking ? 'loading' : problem ? 'warn' : 'ok';
  return (
    <li className={`${s.check} ${s['check_' + tone]}`}>
      <span className={s.checkIcon} aria-hidden>{checking ? '…' : problem ? '!' : '✓'}</span>
      <div className={s.checkBody}>
        <div className={s.checkLabel}>App backend</div>
        <div className={s.checkDetail} role="status">
          {ready && (problem ? `Last successful check for APM ${version}. ` : `APM ${version} backend ready. `)}
          {checking ? 'Checking app KV…' : problem}
        </div>
      </div>
      <Button variant="secondary" size="sm" disabled={checking} onClick={() => setAttempt(n => n + 1)}>
        {problem ? 'Retry backend' : 'Check backend'}
      </Button>
    </li>
  );
}
