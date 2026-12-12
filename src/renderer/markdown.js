/* A small, safe Markdown renderer for assistant replies. The website's AI
   page draws its answers with the same code, so a reply looks the same in the
   sidebar and on the site. It escapes first and only ever emits the tags it
   writes itself, so no page text can become markup. */
const Markdown = (() => {
  const escape = text => String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const fence = /^\s*```\s*([\w-]*)\s*$/;
  const heading = /^\s{0,3}(#{1,6})\s+(.*)$/;
  const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const quote = /^\s{0,3}>\s?(.*)$/;
  const item = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  const tableSep = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;

  function safeUrl(url) {
    const value = String(url || '').trim();
    if (/^(https?:|mailto:)/i.test(value) || value.startsWith('/') || value.startsWith('#')) return value;
    return '';
  }

  function inline(text) {
    let out = escape(text);
    const held = [];
    const hold = html => `\u0000${held.push(html) - 1}\u0000`;

    out = out.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`));
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const href = safeUrl(url);
      return href ? hold(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`) : label;
    });

    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^\w])__([^_\n]+)__(?!\w)/g, '$1<strong>$2</strong>');
    out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    out = out.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');

    return out.replace(/\u0000(\d+)\u0000/g, (_, index) => held[Number(index)] || '');
  }

  function cells(line) {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|')) text = text.slice(0, -1);
    return text.split('|').map(cell => cell.trim());
  }

  function isTable(lines, index) {
    return Boolean(lines[index] && lines[index].includes('|') && lines[index + 1] && tableSep.test(lines[index + 1]));
  }

  function startsBlock(lines, index) {
    const line = lines[index];
    return fence.test(line) || heading.test(line) || rule.test(line)
      || quote.test(line) || item.test(line) || isTable(lines, index);
  }

  function listItem(text) {
    const task = text.match(/^\[([ xX])\]\s+(.*)$/);
    if (!task) return inline(text);
    return `<input type="checkbox" disabled${task[1].toLowerCase() === 'x' ? ' checked' : ''}> ${inline(task[2])}`;
  }

  function parseList(lines, start) {
    const first = lines[start].match(item);
    const base = first[1].length;
    const ordered = /^\d+\./.test(first[2]);
    const entries = [];
    let index = start;

    while (index < lines.length) {
      const match = lines[index].match(item);
      if (!match) break;
      const indent = match[1].length;
      if (indent < base) break;

      if (indent > base) {
        const nested = [];
        while (index < lines.length) {
          const next = lines[index];
          if (!next.trim()) { nested.push(next); index += 1; continue; }
          const nextIndent = (next.match(/^\s*/) || [''])[0].length;
          if (nextIndent <= base) break;
          nested.push(next);
          index += 1;
        }
        if (entries.length) entries[entries.length - 1].nested = parseBlocks(nested).join('');
        continue;
      }

      entries.push({ text: match[3], nested: '' });
      index += 1;
    }

    const tag = ordered ? 'ol' : 'ul';
    return {
      html: `<${tag}>${entries.map(entry => `<li>${listItem(entry.text)}${entry.nested}</li>`).join('')}</${tag}>`,
      next: index,
    };
  }

  function parseTable(lines, start) {
    const head = cells(lines[start]);
    const rows = [];
    let index = start + 2;
    while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
      rows.push(cells(lines[index]));
      index += 1;
    }
    const headHtml = head.map(cell => `<th>${inline(cell)}</th>`).join('');
    const body = rows.map(row => `<tr>${head.map((_, cell) => `<td>${inline(row[cell] || '')}</td>`).join('')}</tr>`).join('');
    return {
      html: `<div class="md-table"><table><thead><tr>${headHtml}</tr></thead><tbody>${body}</tbody></table></div>`,
      next: index,
    };
  }

  function parseBlocks(lines) {
    const out = [];
    let index = 0;

    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index += 1; continue; }

      const opening = line.match(fence);
      if (opening) {
        const language = (opening[1] || '').replace(/[^a-z0-9-]/gi, '');
        const code = [];
        index += 1;
        while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
          code.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        out.push(`<pre><code${language ? ` class="language-${language}"` : ''}>${escape(code.join('\n'))}</code></pre>`);
        continue;
      }

      const headingMatch = line.match(heading);
      if (headingMatch) {
        const level = headingMatch[1].length;
        out.push(`<h${level}>${inline(headingMatch[2])}</h${level}>`);
        index += 1;
        continue;
      }

      if (rule.test(line)) {
        out.push('<hr>');
        index += 1;
        continue;
      }

      if (quote.test(line)) {
        const inner = [];
        while (index < lines.length) {
          const quoted = lines[index].match(quote);
          if (!quoted) break;
          inner.push(quoted[1]);
          index += 1;
        }
        out.push(`<blockquote>${parseBlocks(inner).join('')}</blockquote>`);
        continue;
      }

      if (item.test(line)) {
        const parsed = parseList(lines, index);
        out.push(parsed.html);
        index = parsed.next;
        continue;
      }

      if (isTable(lines, index)) {
        const parsed = parseTable(lines, index);
        out.push(parsed.html);
        index = parsed.next;
        continue;
      }

      const paragraph = [];
      while (index < lines.length && lines[index].trim() && !startsBlock(lines, index)) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      if (paragraph.length) {
        out.push(`<p>${inline(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`);
      } else {
        index += 1;
      }
    }

    return out;
  }

  function render(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    return parseBlocks(lines).join('');
  }

  return { render };
})();

/* The chrome's CSP forbids inline script; this file is loaded with <script src>. */
window.Markdown = Markdown;
