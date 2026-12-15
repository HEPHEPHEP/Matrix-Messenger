/**
 * Kleiner, sicherer Markdown-Renderer für Chatnachrichten.
 *
 * Unterstützt: ```Codeblöcke```, `Inline-Code`, ***fett+kursiv***, **fett**, __fett__, *kursiv*, _kursiv_,
 * ~~unterstrichen~~ (wie in früheren Versionen dieses Messengers), > Zitate, Listen (-, *, 1.), [Text](URL)
 * und automatisch erkannte Links. Eingaben werden zuerst maskiert; HTML im Text wird nie übernommen.
 */

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}*_~]/gi;
const MD_LINK_RE = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g;
const SLOT_RE = /\u0000(\d+)\u0000/g;
const BLOCK_SLOT_RE = /\u0001(\d+)\u0001/g;

function formatInline(html: string): string {
  return html
    .replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/(?<!\w)___(?=\S)(.+?)(?<=\S)___(?!\w)/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '<strong>$1</strong>')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '<em>$1</em>')
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g, '<em>$1</em>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<u>$1</u>');
}

/** Eine Zeile (oder Zeilenfolge ohne Blockelemente) mit Inline-Formatierung. */
export function renderInline(text: string, format = true): string {
  const slots: string[] = [];
  const keep = (html: string) => `\u0000${slots.push(html) - 1}\u0000`;
  let t = text;
  if (format) {
    t = t.replace(/`([^`\n]+)`/g, (_, code: string) => keep(`<code>${escapeHtml(code)}</code>`));
    t = t.replace(MD_LINK_RE, (_, label: string, url: string) =>
      keep(`<a href="${escapeHtml(url)}">${formatInline(escapeHtml(label))}</a>`),
    );
  }
  t = t.replace(URL_RE, (url) => keep(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
  let html = escapeHtml(t);
  if (format) html = formatInline(html);
  return html.replace(SLOT_RE, (_, i: string) => slots[Number(i)]);
}

const QUOTE_RE = /^>\s?/;
const UL_RE = /^\s*[-*•]\s+(?=\S)/;
const OL_RE = /^\s*(\d{1,9})[.)]\s+(?=\S)/;

function renderBlocks(text: string, codeBlocks: string[]): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(para.map((l) => renderInline(l)).join('<br>'));
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const onlyCode = /^\s*\u0001(\d+)\u0001\s*$/.exec(line);
    if (onlyCode) {
      flush();
      out.push(codeBlocks[Number(onlyCode[1])]);
      i += 1;
    } else if (QUOTE_RE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) quoted.push(lines[i++].replace(QUOTE_RE, ''));
      out.push(`<blockquote>${renderBlocks(quoted.join('\n'), codeBlocks)}</blockquote>`);
    } else if (UL_RE.test(line)) {
      flush();
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i])) items.push(lines[i++].replace(UL_RE, ''));
      out.push(`<ul>${items.map((t) => `<li>${renderInline(t)}</li>`).join('')}</ul>`);
    } else if (OL_RE.test(line)) {
      flush();
      const start = Number(OL_RE.exec(line)![1]);
      const items: string[] = [];
      while (i < lines.length && OL_RE.test(lines[i])) items.push(lines[i++].replace(OL_RE, ''));
      const attr = start !== 1 ? ` start="${start}"` : '';
      out.push(`<ol${attr}>${items.map((t) => `<li>${renderInline(t)}</li>`).join('')}</ol>`);
    } else {
      para.push(line);
      i += 1;
    }
  }
  flush();
  return out.join('');
}

/** Markdown → HTML (ohne Sanitizer nötig: alles außer den erzeugten Tags ist maskiert). */
export function renderMarkdown(source: string): string {
  const codeBlocks: string[] = [];
  const text = source
    .replace(/[\u0000\u0001]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/```([\w+#-]*)[ \t]*\n?([\s\S]*?)\n?```/g, (_, lang: string, code: string) => {
      const cls = lang ? ` class="language-${escapeHtml(lang.toLowerCase())}"` : '';
      return `\u0001${codeBlocks.push(`<pre><code${cls}>${escapeHtml(code)}</code></pre>`) - 1}\u0001`;
    });
  return renderBlocks(text, codeBlocks).replace(BLOCK_SLOT_RE, (_, i: string) => codeBlocks[Number(i)]);
}

/** Klartext → HTML (nur Maskierung, Links und Zeilenumbrüche). */
export function renderPlain(source: string): string {
  return source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => renderInline(l, false))
    .join('<br>');
}

/** Ob eine Nachricht Formatierung enthält, für die ein formatted_body gesendet werden sollte. */
export function needsFormattedBody(source: string): boolean {
  return renderMarkdown(source) !== renderPlain(source);
}

/** Text für Vorschauen: Markdown-Zeichen grob entfernen. */
export function stripMarkdown(source: string): string {
  return source
    .replace(/```[\w+#-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*\*|___|\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1')
    .replace(/(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}
