import { useLayoutEffect, useRef } from 'react';
import DOMPurify from 'dompurify';

export function RichTextEditor({
  value,
  onChange,
  id = 'edit-product-description',
  label = '描述',
  disabled = false,
}: {
  value: string;
  onChange: (html: string) => void;
  id?: string;
  label?: string;
  disabled?: boolean;
}) {
  const body = useRef<HTMLDivElement>(null);
  const emitted = useRef<string>();
  useLayoutEffect(() => {
    if (!body.current || emitted.current === value) return;
    body.current.innerHTML = DOMPurify.sanitize(value, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object'],
    });
    emitted.current = value;
  }, [value]);
  function changed() {
    if (body.current) {
      emitted.current = body.current.innerHTML;
      onChange(emitted.current);
    }
  }
  return (
    <div className="rte">
      <div className="rte-bar" role="toolbar" aria-label="描述排版">
        {(
          [
            ['bold', '加粗', 'B'],
            ['italic', '斜体', 'I'],
            ['underline', '下划线', 'U'],
            ['insertUnorderedList', '无序列表', '• 列表'],
            ['insertOrderedList', '有序列表', '1. 列表'],
            ['removeFormat', '清除格式', '清除格式'],
          ] as const
        ).map(([cmd, name, text]) => (
          <button
            key={cmd}
            type="button"
            title={name}
            aria-label={name}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              body.current?.focus();
              document.execCommand(cmd);
              changed();
            }}
          >
            {text}
          </button>
        ))}
      </div>
      <div
        ref={body}
        id={id}
        role="textbox"
        aria-label={label}
        aria-multiline="true"
        aria-disabled={disabled}
        className="rte-body"
        contentEditable={!disabled}
        suppressContentEditableWarning
        onInput={changed}
        onPaste={(e) => {
          e.preventDefault();
          const html = e.clipboardData.getData('text/html');
          if (html) {
            document.execCommand(
              'insertHTML',
              false,
              DOMPurify.sanitize(html, {
                USE_PROFILES: { html: true },
                FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object'],
              }),
            );
          } else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
          changed();
        }}
        onDrop={(e) => e.preventDefault()}
      />
    </div>
  );
}
