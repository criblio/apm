import { Button } from '@capra/core';
import { useEffect, useState } from 'react';
import { version } from '../../package.json';
import s from './SettingsSetupStatus.module.css';

export default function LifecycleStatus({ refreshKey }: { refreshKey: string }) {
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(true);
  const [ready, setReady] = useState(false);
  const [preview, setPreview] = useState('');
  const [previewProblem, setPreviewProblem] = useState('');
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
          setPreview('');
          setProblem('Access denied. Ask an administrator to check app permissions.');
          return;
        }
        if (!response.ok) throw new Error();
        const status = await response.json();
        if (controller.signal.aborted) return;
        if (status?.state !== 'ready' || status.schema !== 1 || status.version !== version) {
          throw new Error();
        }
        const report = status.preview;
        if (report?.state === 'preview') {
          setPreviewProblem('');
          setPreview(`Saved searches (read-only) · ${report.unchanged} matching, ${report.missing} not visible, ${report.changed} changed, ${report.obsolete} obsolete. ${report.review} need ownership review.`);
        } else if (report?.state === 'denied') {
          setPreview('');
          setPreviewProblem('Backend Search access denied. Ask an administrator to check App Settings → Permissions.');
        } else {
          setPreviewProblem('Saved-search preview unavailable. Use the provisioning panel to review saved searches.');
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
    const timer = setTimeout(() => {
      controller.abort();
      setProblem('Backend check timed out. Retry to check the deployment now.');
      setChecking(false);
    }, 12_000);
    void check().finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [attempt, refreshKey]);

  const tone = checking ? 'loading' : problem || previewProblem ? 'warn' : 'ok';
  return (
    <div className={`${s.check} ${s['check_' + tone]}`}>
      <span className={s.checkIcon} aria-hidden>{checking ? '…' : problem || previewProblem ? '!' : '✓'}</span>
      <div className={s.checkBody}>
        <div className={s.checkLabel}>App backend</div>
        <div className={s.checkDetail} role="status">
          {ready && (problem ? `Last successful check for APM ${version}. ` : `APM ${version} backend ready. `)}
          {checking ? 'Checking app KV and saved searches…' : problem}
        </div>
        {!checking && !problem && previewProblem && <div className={s.checkDetail} role="status">{previewProblem}</div>}
        {preview && <div className={s.checkDetail}>
          {!checking && (problem || previewProblem) && 'Last successful preview (stale). '}{preview}
        </div>}
      </div>
      <Button variant="secondary" size="sm" disabled={checking} onClick={() => setAttempt(n => n + 1)}>
        {problem ? 'Retry backend' : 'Check backend'}
      </Button>
    </div>
  );
}
