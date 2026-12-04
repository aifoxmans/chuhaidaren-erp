import { useMemo } from 'react';

/** Render product HTML in a sandbox, isolated from ERP styles and scripts. */
export function RichDescription({ html, title = '商品描述预览' }: { html: string; title?: string }) {
  const document = useMemo(() => {
    const body = /<\/?[a-z][\s\S]*>/i.test(html) ? html : html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{margin:16px;font:14px/1.7 system-ui,sans-serif;color:#243446;overflow-wrap:anywhere}img,video,table{max-width:100%!important}img{height:auto!important;display:block;margin:12px auto}*{box-sizing:border-box}a{color:#007e78}p{margin:0 0 12px}</style></head><body>${body}</body></html>`;
  }, [html]);
  return html ? <iframe className="rich-description" title={title} sandbox="" referrerPolicy="no-referrer" srcDoc={document} /> : <div className="empty">暂无商品描述</div>;
}
