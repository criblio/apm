import { useState } from 'react';
import { Button, TextArea } from '@capra/core';
import { apiUrl } from '../api/cribl';
import { investigationLink } from '../routes/paths';
import s from './ServerInvestigator.module.css';

export default function InvestigationActions({ sessionId, diagnostics, onNew }: {
  sessionId: string;
  diagnostics: string;
  onNew: () => void;
}) {
  const [notice, setNotice] = useState('');
  const [fallback, setFallback] = useState('');
  async function copy(kind: 'link' | 'diagnostics') {
    const value = kind === 'link'
      ? investigationLink(sessionId, window.CRIBL_BASE_PATH ?? '/', new URL(apiUrl(), location.origin).origin)
      : diagnostics;
    try {
      await navigator.clipboard.writeText(value);
      setFallback('');
      setNotice(kind === 'link' ? 'Link copied. Cribl still checks access.'
        : 'Diagnostics copied. Only turn order and status are included.');
    } catch {
      setNotice('Clipboard unavailable. Select the text below and copy it manually.');
      setFallback(value);
    }
  }
  return <>
    <div className={s.row}>
      <h2>Server investigation</h2>
      <div className={s.actions}>
        <Button size="sm" variant="tertiary" disabled={!diagnostics} onClick={() => copy('diagnostics')}>Copy diagnostics</Button>
        <Button size="sm" disabled={!diagnostics} onClick={() => copy('link')}>Copy link</Button>
        <div className={s.startNew}><Button size="sm" onClick={onNew}>New investigation</Button></div>
      </div>
    </div>
    {notice && <div className={s.row}>
      <span role="status" className={s.muted}>{notice}</span>
      <Button variant="tertiary" size="sm" onClick={() => { setFallback(''); setNotice(''); }}>Dismiss</Button>
    </div>}
    {fallback && <TextArea readOnly label="Text to copy" value={fallback} rows={2} />}
  </>;
}
