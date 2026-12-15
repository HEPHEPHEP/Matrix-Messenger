import { describe, expect, it } from 'vitest';
import { needsFormattedBody, renderMarkdown, renderPlain, stripMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('maskiert HTML im Text', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)> & "zitat"');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;zitat&quot;');
  });

  it('formatiert fett, kursiv, unterstrichen und Code', () => {
    const html = renderMarkdown('**fett**, *kursiv*, ~~unter~~ und `a < b`');
    expect(html).toBe('<strong>fett</strong>, <em>kursiv</em>, <u>unter</u> und <code>a &lt; b</code>');
  });

  it('formatiert nichts innerhalb von Code', () => {
    expect(renderMarkdown('`**nicht fett**`')).toBe('<code>**nicht fett**</code>');
    expect(renderMarkdown('```\n<b>*x*</b>\n```')).toBe('<pre><code>&lt;b&gt;*x*&lt;/b&gt;</code></pre>');
  });

  it('erzeugt Links nur für http(s) und mailto', () => {
    expect(renderMarkdown('siehe https://example.org/a?b=1.')).toBe(
      'siehe <a href="https://example.org/a?b=1">https://example.org/a?b=1</a>.',
    );
    expect(renderMarkdown('[Doku](https://example.org)')).toBe('<a href="https://example.org">Doku</a>');
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('<a');
  });

  it('maskiert Anführungszeichen in Link-Adressen', () => {
    const html = renderMarkdown('[x](https://example.org/"onmouseover="alert(1))');
    expect(html).not.toMatch(/href="[^"]*"onmouseover/);
  });

  it('erkennt Zitate, Listen und Zeilenumbrüche', () => {
    expect(renderMarkdown('> Zitat')).toBe('<blockquote>Zitat</blockquote>');
    expect(renderMarkdown('- eins\n- zwei')).toBe('<ul><li>eins</li><li>zwei</li></ul>');
    expect(renderMarkdown('3. drei\n4. vier')).toBe('<ol start="3"><li>drei</li><li>vier</li></ol>');
    expect(renderMarkdown('a\nb')).toBe('a<br>b');
  });

  it('lässt Unterstriche in Wörtern stehen', () => {
    expect(renderMarkdown('datei_name_neu.txt')).toBe('datei_name_neu.txt');
  });
});

describe('Hilfsfunktionen', () => {
  it('needsFormattedBody nur bei Formatierung', () => {
    expect(needsFormattedBody('Hallo zusammen')).toBe(false);
    expect(needsFormattedBody('Hallo **zusammen**')).toBe(true);
  });

  it('renderPlain maskiert und verlinkt, formatiert aber nicht', () => {
    expect(renderPlain('**a** <b>\nhttps://x.de')).toBe('**a** &lt;b&gt;<br><a href="https://x.de">https://x.de</a>');
  });

  it('stripMarkdown für Vorschauen', () => {
    expect(stripMarkdown('**Wichtig:** bitte `npm ci`\n> und [hier](https://x.de) lesen')).toBe(
      'Wichtig: bitte npm ci und hier lesen',
    );
  });
});
