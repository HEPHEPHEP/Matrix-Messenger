/**
 * Formatierte Nachrichten (formatted_body) sicher darstellen.
 * Erlaubt sind nur die Tags und Attribute aus der Matrix-Spezifikation; Links öffnen in neuem Tab,
 * Erwähnungen (matrix.to) werden zu Hervorhebungen, eigene Emojis (:kürzel:) zu Bildern.
 */
import DOMPurify from 'dompurify';
import type { CustomEmoji } from './types';

const ALLOWED_TAGS = [
  'font', 'del', 's', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'p', 'a', 'ul', 'ol', 'sup', 'sub', 'li',
  'b', 'i', 'u', 'strong', 'em', 'strike', 'code', 'hr', 'br', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'caption', 'pre', 'span', 'details', 'summary', 'img',
];
const ALLOWED_ATTR = ['href', 'data-mx-bg-color', 'data-mx-color', 'color', 'data-mx-spoiler', 'alt', 'title', 'start', 'class'];

let configured = false;

function configure() {
  if (configured) return;
  configured = true;
  DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'class') {
      // Nur Sprachklassen für Codeblöcke
      const keep = data.attrValue.split(/\s+/).filter((c) => /^language-[\w+#-]+$/.test(c) && node.nodeName === 'CODE');
      data.attrValue = keep.join(' ');
      if (!keep.length) data.keepAttr = false;
    }
    if (data.attrName === 'href' && !/^(https?:|mailto:)/i.test(data.attrValue)) data.keepAttr = false;
    if ((data.attrName === 'data-mx-color' || data.attrName === 'data-mx-bg-color' || data.attrName === 'color') &&
      !/^#[0-9a-f]{6}$/i.test(data.attrValue)) data.keepAttr = false;
  });
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element;
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') ?? '';
      const mention = /^https:\/\/matrix\.to\/#\/(@[^/?]+)/.exec(href);
      if (mention) {
        el.setAttribute('data-user-id', decodeURIComponent(mention[1]));
        el.setAttribute('class', 'pill');
        el.removeAttribute('href');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
      } else {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer nofollow');
      }
    }
    const color = el.getAttribute?.('data-mx-color') ?? el.getAttribute?.('color');
    const bg = el.getAttribute?.('data-mx-bg-color');
    if (color || bg) el.setAttribute('style', `${color ? `color:${color};` : ''}${bg ? `background:${bg};` : ''}`);
    if (el.hasAttribute?.('data-mx-spoiler')) el.setAttribute('class', 'spoiler');
  });
}

/** Eigene Emojis in Textknoten durch Bilder ersetzen. */
function replaceEmoji(root: DocumentFragment | Element, emoji: Map<string, CustomEmoji>) {
  if (!emoji.size) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.parentElement?.closest('code, pre')) == null && /:[a-z0-9_+-]{2,32}:/i.test(n.nodeValue ?? '')) nodes.push(n as Text);
  }
  for (const text of nodes) {
    const value = text.nodeValue ?? '';
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of value.matchAll(/:([a-z0-9_+-]{2,32}):/gi)) {
      const e = emoji.get(m[1].toLowerCase());
      if (!e) continue;
      frag.append(value.slice(last, m.index));
      const img = document.createElement('img');
      img.className = 'emoji-custom';
      img.src = e.url;
      img.alt = `:${e.shortcode}:`;
      img.title = `:${e.shortcode}:`;
      img.loading = 'lazy';
      frag.append(img);
      last = (m.index ?? 0) + m[0].length;
    }
    if (last === 0) continue;
    frag.append(value.slice(last));
    text.replaceWith(frag);
  }
}

/** HTML aus fremder Quelle bereinigen (Antwort-Zitate entfernen, Bilder nur als eigene Emojis). */
export function sanitizeHtml(html: string, emoji: Map<string, CustomEmoji>): string {
  configure();
  const frag = DOMPurify.sanitize(html.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, ''), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment;
  // Bilder (mxc:) würden nicht authentifiziert geladen – stattdessen den Alternativtext zeigen
  frag.querySelectorAll('img').forEach((img) => img.replaceWith(img.getAttribute('alt') ?? ''));
  replaceEmoji(frag, emoji);
  const box = document.createElement('div');
  box.append(frag);
  return box.innerHTML;
}

/** Eigener, bereits sicherer HTML-Text (aus dem Markdown-Renderer) – nur Links und Emojis nachbearbeiten. */
export function decorateHtml(html: string, emoji: Map<string, CustomEmoji>): string {
  return sanitizeHtml(html, emoji);
}

/** Ob eine Nachricht nur aus 1–3 Emojis besteht (dann größer darstellen). */
export function isEmojiOnly(body: string, emoji: Map<string, CustomEmoji>): boolean {
  const trimmed = body.trim();
  if (!trimmed || trimmed.length > 40) return false;
  let rest = trimmed.replace(/:([a-z0-9_+-]{2,32}):/gi, (m, code: string) => (emoji.has(code.toLowerCase()) ? '' : m));
  const count = (trimmed.length - rest.length) > 0 ? trimmed.match(/:([a-z0-9_+-]{2,32}):/gi)?.length ?? 0 : 0;
  rest = rest.replace(/\s+/g, '');
  const pictographs = rest.match(/\p{Extended_Pictographic}(‍\p{Extended_Pictographic}|[️\u{1f3fb}-\u{1f3ff}])*|[\u{1f1e6}-\u{1f1ff}]{2}/gu) ?? [];
  const leftover = rest.replace(/\p{Extended_Pictographic}|[‍️⃣\u{1f3fb}-\u{1f3ff}\u{1f1e6}-\u{1f1ff}]/gu, '');
  const total = pictographs.length + count;
  return leftover.length === 0 && total > 0 && total <= 3;
}
