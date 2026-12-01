import { useLayoutEffect, useRef, useState } from 'react';

export default function SessionPreview({ text }: { text: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLPreElement>(null);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);

  useLayoutEffect(() => {
    const viewport = frame.current;
    const content = columns.current;
    if (!viewport || !content) return;
    const update = () => {
      if (content.clientWidth === 0 || content.clientHeight === 0) return;
      const count = Math.max(1, Math.ceil((content.scrollWidth - 1) / content.clientWidth));
      setPageCount(count);
      setPage(current => Math.min(current, count - 1));
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [text]);

  return <section className="network-session-preview" aria-label="복원된 버퍼 미리보기">
    <h4>복원된 버퍼 미리보기</h4>
    <div className="network-preview-frame" ref={frame}>
      <pre className="network-preview-measure" aria-hidden="true">{text}</pre>
      <pre className="network-preview-columns" ref={columns} style={{ transform: `translateX(-${page * 100}%)` }}>{text}</pre>
    </div>
    {pageCount > 1 && <nav className="network-preview-pages" aria-label="미리보기 페이지">
      <button type="button" onClick={() => setPage(page - 1)} disabled={page === 0}>이전</button>
      <span aria-live="polite">{page + 1} / {pageCount}</span>
      <button type="button" onClick={() => setPage(page + 1)} disabled={page + 1 === pageCount}>다음</button>
    </nav>}
  </section>;
}
