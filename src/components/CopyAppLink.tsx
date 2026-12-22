import { useState } from 'react';
import { Button, TextArea } from '@capra/core';
import { apiUrl } from '../api/cribl';
import { appLink } from '../routes/paths';

export default function CopyAppLink({ path, subject }: { path: string; subject: 'application' | 'trace' }) {
  const [message, setMessage] = useState('');
  async function copy() {
    const url = appLink(path, window.CRIBL_BASE_PATH ?? '/', new URL(apiUrl(), location.origin).origin);
    try {
      await navigator.clipboard.writeText(url);
      setMessage('Copied');
    } catch { setMessage(url); }
  }
  return <>
    <Button size="sm" variant="secondary" onClick={copy}>{'Copy ' + subject + ' link'}</Button>
    {message === 'Copied' ? <span role="status">Copied · Requires access to this app and dataset</span>
      : message && <TextArea label={subject === 'trace' ? 'Trace link to copy' : 'Application link to copy'} readOnly value={message} rows={2} />}
  </>;
}
