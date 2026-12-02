import React, { useEffect, useState } from 'react';
import './VirusTotalSettings.css';

type Status = {
  configured: boolean; running: boolean; can_save: boolean; shared?: boolean; starting?: boolean;
  external_key?: boolean; save_method?: 'dpapi' | 'private_file' | 'external_only'; problem?: string | null;
};

function workerLabel(status: Status | undefined, targetCount?: number | null) {
  if (!status) return '상태 확인 중';
  if (status.running) {
    const label = status.shared ? '공용 Worker 연결됨' : 'Worker 실행 중';
    return targetCount === 0 ? label + ', 조회 대상 없음' : label;
  }
  if (status.starting) return 'Worker 시작 중';
  return status.configured ? '키 등록됨, Worker 중지됨' : 'API 키 등록 필요';
}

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
        if (!response.ok) throw new Error('VirusTotal 설정 상태를 읽을 수 없습니다.');
        const result = await response.json() as Status;
        if (active) setStatus(result);
      } catch {
        if (active) setError('VirusTotal 설정 상태를 읽을 수 없습니다.');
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
        cache: 'no-store'
      });
        if (!response.ok) throw new Error('VirusTotal API 키를 저장하지 못했습니다.');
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
  return <section className={'vt-settings' + (compact && status?.configured && !editing ? ' vt-settings-compact' : '')} aria-label="VirusTotal 설정">
    <div className="vt-settings-heading">
      <div>
        <strong>VirusTotal 자동 조회</strong>
        <p>{workerLabel(status, targetCount)}</p>
      </div>
      {status?.configured && status.can_save && <button className="btn" type="button" onClick={() => { setEditing(value => !value); setError(''); }}>
        {editing ? '닫기' : '키 변경'}
      </button>}
    </div>
    {status?.problem && <p className="vt-settings-problem" role="status">{status.problem}</p>}
    {showForm && <form onSubmit={save}>
      <label htmlFor="virustotal-key">VirusTotal API 키</label>
      <div className="vt-settings-input">
        <input id="virustotal-key" type="password" autoComplete="off" spellCheck={false}
          value={key} maxLength={256} required onChange={event => setKey(event.target.value)}
          placeholder="발급받은 API 키 입력"/>
        <button className="btn" type="submit" disabled={busy || !key.trim()}>{busy ? '저장 중' : '저장하고 조회 시작'}</button>
      </div>
      <small>{status?.save_method === 'private_file'
        ? '키는 Linux 사용자 전용 파일에 저장합니다. 파일 권한은 0600으로 제한하며 파일 자체는 암호화되지 않습니다.'
        : '키는 Windows 현재 사용자 영역에 암호화해 저장합니다.'} Git 저장소와 브라우저 저장소에는 저장하지 않습니다.</small>
    </form>}
    {status?.external_key && <small>실행 환경에 설정된 API 키를 사용합니다.</small>}
    {status && !status.can_save && !status.external_key && <small>이 환경에서는 Worker에 VIRUSTOTAL_API_KEY_FILE을 설정하세요.</small>}
    {error && <p className="vt-settings-problem" role="alert">{error}</p>}
  </section>;
}
