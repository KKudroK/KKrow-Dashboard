import type { RecoveredPseudocode } from '../live/contracts';

export type FindingKind = 'credential' | 'endpoint' | 'call';
export type Finding = {
  id: string;
  kind: FindingKind;
  title: string;
  value: string;
  line: number;
  pc?: string;
  note: string;
};

export function extractFindings(source: RecoveredPseudocode): Finding[] {
  if (source.mode === 'machine_listing') return [];
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const pcs = new Map(source.line_map?.map(entry => [entry.line, entry.pcs?.[0]]) ?? []);
  const add = (kind: FindingKind, title: string, value: string, line: number, note: string) => {
    const key = kind + ':' + value;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ id: key, kind, title, value, line, pc: pcs.get(line), note });
  };

  source.code.split(/\r?\n/).forEach((text, index) => {
    const line = index + 1;
    const tokenFile = text.match(/os\.ReadFile\("(\/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/token)"/);
    if (tokenFile) add('credential', '서비스 계정 토큰 파일 읽기', tokenFile[1], line,
      '파일을 읽는 코드가 복원됐습니다. 토큰 내용은 이 행에 없습니다.');

    const tokenLiteral = text.match(/\btoken\s*(?::=|=)\s*"([^"\r\n]{8,256})"/i);
    if (tokenLiteral) add('credential', '토큰 문자열 상수', tokenLiteral[1], line,
      '의사코드에 문자열 값이 직접 복원됐습니다.');

    for (const match of text.matchAll(/"(https?:\/\/[^"\s]+)"/g)) {
      add('endpoint', 'URL 문자열 상수', match[1], line,
        '코드에 저장된 주소입니다. 실제 접근 여부는 별도 관측으로 확인해야 합니다.');
    }
    for (const match of text.matchAll(/"(\/api\/(?:v\d+\/)?[a-zA-Z0-9_/%.-]+)"/g)) {
      add('endpoint', 'API 경로 템플릿', match[1], line,
        '코드가 구성하는 경로입니다. 변수 자리는 원문 그대로 표시합니다.');
    }
    if (/\bDoAPIRequest\s*\(/.test(text)) {
      const method = text.match(/"(GET|POST|PUT|PATCH|DELETE)"/);
      add('call', 'API 요청 함수 호출', method ? 'DoAPIRequest / ' + method[1] : 'DoAPIRequest', line,
        '호출 코드가 복원됐습니다. 개별 HTTP 요청이나 성공 응답의 증거는 아닙니다.');
    }
    if (/\b(?:NewRequest|client\.Do)\s*\(/.test(text)) {
      add('call', 'HTTP 요청 코드', text.trim().slice(0, 150), line,
        '요청을 생성하거나 전송하는 호출 코드입니다. 실행 여부는 별도 근거가 필요합니다.');
    }
    const handler = text.match(/\bHandleFunc\([^\n]*"(\/[^"\s]+)"/);
    if (handler) add('endpoint', 'HTTP 핸들러 등록', handler[1], line,
      '서버 코드에 등록된 경로입니다. 해당 경로로 요청이 들어왔다는 뜻은 아닙니다.');
  });
  return findings.sort((a, b) => a.line - b.line);
}
