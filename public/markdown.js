let parser;
let vendorLoading;
let plainTextFallback = false;
const allowed = new Set([
  'a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'li', 'ol', 'p', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
]);

function loadVendor(path, available) {
  if (available()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = path;
    script.onload = () => {
      if (available()) resolve();
      else {
        script.remove();
        reject();
      }
    };
    script.onerror = () => {
      script.remove();
      reject();
    };
    document.head.append(script);
  });
}

export function prepareMarkdown() {
  if (parser && globalThis.hljs) return Promise.resolve();
  vendorLoading ??= Promise.allSettled([
    loadVendor('/vendor/markdown-it.min.js', () => typeof globalThis.markdownit === 'function'),
    loadVendor('/vendor/highlight.min.js', () => Boolean(globalThis.hljs)),
  ]).then(() => {
    plainTextFallback = typeof globalThis.markdownit !== 'function';
    if (plainTextFallback) return;
    const next = globalThis.markdownit({ html: false, linkify: true, breaks: false });
    next.renderer.rules.image = (tokens, index) => next.utils.escapeHtml(
      '[图片] ' + (tokens[index].content || tokens[index].attrGet('alt') || ''),
    );
    parser = next;
  }).finally(() => { vendorLoading = undefined; });
  return vendorLoading;
}

export function el(tag, classes, text) {
  const node = document.createElement(tag);
  if (classes) node.className = classes;
  if (text !== undefined) node.textContent = text;
  return node;
}

function safeLink(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function documentFrom(html) {
  return new DOMParser().parseFromString(html, 'text/html').body;
}

function copyLabel(button, text) {
  button.textContent = text;
  clearTimeout(button.resetLabel);
  button.resetLabel = setTimeout(() => { button.textContent = '复制'; }, 1600);
}

async function copyText(button, text) {
  try {
    await navigator.clipboard.writeText(text);
    copyLabel(button, '已复制');
  } catch {
    copyLabel(button, '可长按复制');
  }
}

function codeCard(source, streaming) {
  const raw = source.querySelector('code');
  const match = /\blanguage-([A-Za-z0-9_.+-]{1,35})\b/u.exec(raw?.className ?? '');
  const lang = match?.[1] ?? '';
  const text = raw?.textContent ?? source.textContent;
  const card = el('figure', 'dsh-code');
  const banner = el('div', 'banner');
  const copy = el('button', 'action', '复制');
  copy.type = 'button';
  copy.setAttribute('aria-label', '复制代码');
  copy.addEventListener('click', () => { void copyText(copy, text); });
  banner.append(el('span', 'lang', lang || '代码'), copy);
  const scroller = el('div', 'dsh-code-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('aria-label', '代码内容');
  const pre = el('pre', 'dsh-code-source');
  const code = el('code', '', text);
  if (!streaming && text.length < 32_000 && lang && globalThis.hljs?.getLanguage(lang)) {
    try {
      code.replaceChildren(cleanChildren(documentFrom(globalThis.hljs.highlight(text, { language: lang }).value), false));
    } catch {
      code.textContent = text;
    }
  }
  const lineCount = Math.max(1, text.replace(/\n$/u, '').split('\n').length);
  const lines = el('span', 'dsh-code-gutter', Array.from({ length: lineCount }, (_, index) => index + 1).join('\n'));
  lines.setAttribute('aria-hidden', 'true');
  pre.append(lines, code);
  scroller.append(pre);
  card.append(banner, scroller);
  return card;
}

function taskItem(node) {
  const first = node.firstChild?.nodeName === 'P' ? node.firstChild : node;
  const text = first.firstChild;
  const match = text?.nodeType === Node.TEXT_NODE ? /^\[([ xX])\]\s+/u.exec(text.nodeValue) : null;
  if (!match) return;
  const checkbox = el('input');
  checkbox.type = 'checkbox';
  checkbox.checked = match[1] !== ' ';
  checkbox.disabled = true;
  checkbox.setAttribute('aria-label', checkbox.checked ? '已完成' : '未完成');
  text.nodeValue = text.nodeValue.slice(match[0].length);
  first.prepend(checkbox);
  node.classList.add('dsh-check-item');
}

function cleanNode(source, streaming) {
  if (source.nodeType === Node.TEXT_NODE) return document.createTextNode(source.nodeValue);
  if (source.nodeType !== Node.ELEMENT_NODE) return null;
  const tag = source.localName;
  if (tag === 'pre') return codeCard(source, streaming);
  const children = cleanChildren(source, streaming);
  if (!allowed.has(tag)) return children;
  const node = el(tag);
  if (tag === 'a') {
    const href = safeLink(source.getAttribute('href'));
    if (href) {
      node.href = href;
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
  } else if (tag === 'span') {
    for (const name of source.classList) if (/^hljs-[a-z-]+$/u.test(name)) node.classList.add(name);
  } else if (tag === 'ol' && /^\d+$/u.test(source.getAttribute('start') ?? '')) {
    node.start = Number(source.getAttribute('start'));
  } else if (tag === 'td' || tag === 'th') {
    const align = /^text-align:\s*(left|center|right);?$/u.exec(source.getAttribute('style') ?? '');
    if (align) node.dataset.align = align[1];
  }
  node.append(children);
  if (tag === 'li') taskItem(node);
  if (tag === 'table') {
    const wrap = el('div', 'dsh-table-wrap');
    wrap.tabIndex = 0;
    wrap.setAttribute('aria-label', '表格内容');
    wrap.append(node);
    return wrap;
  }
  return node;
}

function cleanChildren(source, streaming) {
  const result = document.createDocumentFragment();
  for (const child of source.childNodes) {
    const node = cleanNode(child, streaming);
    if (node) result.append(node);
  }
  return result;
}

function renderTokens(tokens, env, streaming) {
  return cleanChildren(documentFrom(parser.renderer.render(tokens, parser.options, env)), streaming);
}

function lineOffset(source, line) {
  let cursor = 0;
  while (line > 0) {
    const next = source.indexOf('\n', cursor);
    if (next === -1) return source.length;
    cursor = next + 1;
    line--;
  }
  return cursor;
}

export function markdownView(root) {
  const fixed = el('div', 'dsh-md-chunk');
  const tail = el('div', 'dsh-md-chunk');
  root.append(fixed, tail);
  let previous = '';
  let wasStreaming = false;
  let offset = 0;
  let previousParser;
  let wasFallback = false;

  function preserveCodeScroll(target, markup) {
    const prior = [...target.querySelectorAll('.dsh-code-scroll')].map(node => node.scrollLeft);
    target.replaceChildren(markup);
    target.querySelectorAll('.dsh-code-scroll').forEach((node, index) => {
      if (prior[index]) node.scrollLeft = prior[index];
    });
  }

  return (source, streaming) => {
    const modeChanged = previousParser !== parser || wasFallback !== plainTextFallback;
    if (!modeChanged && source === previous && streaming === wasStreaming) return;
    if (modeChanged || !streaming || !wasStreaming || !source.startsWith(previous)) {
      fixed.replaceChildren();
      offset = 0;
    }
    previous = source;
    wasStreaming = streaming;
    previousParser = parser;
    wasFallback = plainTextFallback;
    if (!parser) {
      tail.replaceChildren(el('div', 'dsh-md-fallback', source));
      if (plainTextFallback) tail.append(el('p', 'dsh-turn-note', '正文排版未加载，当前显示纯文本。'));
      return;
    }
    const unresolved = source.slice(offset);
    const pending = streaming ? unresolved.replace(/(^|\n)[ \t]{0,3}(?:\x60{1,2}|~{1,2})$/u, '$1') : unresolved;
    const env = {};
    const tokens = parser.parse(pending, env);
    let split = 0;
    if (streaming) {
      for (const [index, token] of tokens.entries()) {
        if (token.level === 0 && token.map && token.map[0] > 0) split = index;
      }
    }
    if (split) {
      fixed.append(renderTokens(tokens.slice(0, split), env, false));
      offset += lineOffset(pending, tokens[split].map[0]);
    }
    preserveCodeScroll(tail, renderTokens(tokens.slice(split), env, streaming));
  };
}

