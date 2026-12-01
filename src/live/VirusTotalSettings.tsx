import React, { useEffect, useState } from 'react';
import './VirusTotalSettings.css';

type Status = { configured: boolean; running: boolean; can_save: boolean; save_method?: 'dpapi' | 'private_file' | 'external_only'; problem?: string | null };

export default function VirusTotalSettings({ targetCount, compact = false }: { targetCount?: number | null; compact?: boolean }) {
  const [status, setStatus] = useState<Status>();
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch('/api/v1/virustotal/status', { cache: 'no-store' });
        if (!response.ok) throw new Error('VirusTotal 상태를 읽을 수 없습니다.');
        const result = await response.json() as Status;
        if (active) setStatus(result);
      } catch {
        if (active) setError('VirusTotal 상태를 읽을 수 없습니다.');
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/v1/virustotal/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('키를 저장하거나 Worker를 시작하지 못했습니다.');
      setStatus(await response.json() as Status);
      setKey('');
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'VirusTotal 설정에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const showForm = status?.can_save && (editing || !status.configured);
  const dotTone = !status ? 'gray' : status.running ? 'success' : status.configured ? 'blue' : 'amber';
  const statusText = !status
    ? '확인 중'
    : status.running
      ? targetCount === 0 ? '연결됨 · 대상 없음' : 'Worker 실행 중'
      : status.configured ? '키 등록됨 · 대기' : 'API 키 등록 필요';

  return (
    <section className={'panel vt-settings' + (compact && status?.configured && !editing ? ' vt-settings-compact' : '')} aria-label="VirusTotal 설정">
      <div className="vt-settings-heading">
        <div className="vt-settings-status">
          <i className={`dot ${dotTone}`} aria-hidden="true" />
          <strong>VirusTotal</strong>
          <span className="vt-status-chip">{statusText}</span>
        </div>
        {status?.configured && (
          <button className="btn" type="button" onClick={() => { setEditing(value => !value); setError(''); }}>
            {editing ? '닫기' : '키 변경'}
          </button>
        )}
      </div>
      {status?.problem && <p className="vt-settings-problem" role="status">{status.problem}</p>}
      {showForm && (
        <form onSubmit={save}>
          <div className="vt-settings-input">
            <input
              id="virustotal-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="VirusTotal API 키"
              value={key}
              maxLength={256}
              required
              onChange={event => setKey(event.target.value)}
              placeholder="VirusTotal API 키 입력"
            />
            <button className="btn primary" type="submit" disabled={busy || !key.trim()}>
              {busy ? '저장 중' : '저장 및 시작'}
            </button>
          </div>
          <small>
            {status?.save_method === 'private_file'
              ? '로컬 전용 파일(0600) 저장 · 브라우저/Git 미저장'
              : 'Windows DPAPI 암호화 저장 · 브라우저/Git 미저장'}
          </small>
        </form>
      )}
      {status && !status.can_save && <small>VIRUSTOTAL_API_KEY_FILE 환경 변수 필요</small>}
      {error && <p className="vt-settings-problem" role="alert">{error}</p>}
    </section>
  );
}
