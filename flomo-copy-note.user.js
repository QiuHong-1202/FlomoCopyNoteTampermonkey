// ==UserScript==
// @name         flomo 笔记复制按钮
// @namespace    https://v.flomoapp.com/
// @version      0.3.0
// @description  在 flomo 笔记列表中为每条笔记添加 Markdown 复制按钮
// @match        https://v.flomoapp.com/*
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const MEMO_SELECTOR = '.memos-list > .memo[data-slug]';
  const BUTTON_CLASS = 'flomo-copy-note-button';
  const STYLE_ID = 'flomo-copy-note-style';

  const COPY_ICON = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2"></rect>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
    </svg>`;

  const CHECK_ICON = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12 4 4L19 6"></path>
    </svg>`;

  function addStyles() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${BUTTON_CLASS} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        padding: 4px;
        box-sizing: border-box;
        border: 0;
        border-radius: var(--corner-radius-medium, 6px);
        color: var(--text-subtle, #949494);
        background: transparent;
        cursor: pointer;
        margin: 0 -4px 0 0;
        transition:
          background-color var(--motion-normal, 160ms) var(--ease-standard, ease),
          color var(--motion-normal, 160ms) var(--ease-standard, ease);
      }

      .${BUTTON_CLASS}:hover {
        color: var(--text-regular, #5f5f5f);
        background: var(--hover-bg, rgba(0, 0, 0, 0.06));
      }

      .${BUTTON_CLASS}:focus-visible {
        outline: 2px solid currentColor;
        outline-offset: 2px;
      }

      .${BUTTON_CLASS}[data-state="success"] {
        color: #35a66f;
      }

      .${BUTTON_CLASS}[data-state="error"] {
        color: #d94f4f;
      }

      .${BUTTON_CLASS} svg {
        width: 16px;
        height: 16px;
        fill: none;
        stroke: currentColor;
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
    `;
    document.head.appendChild(style);
  }

  function renderChildren(node, options = {}) {
    return Array.from(node.childNodes, (child) => nodeToMarkdown(child, options)).join('');
  }

  function wrapCode(text, minimumFenceLength = 1) {
    const longestRun = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(minimumFenceLength, longestRun + 1));
    const padding = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${padding}${text}${padding}${fence}`;
  }

  function renderList(list, depth = 0, options = {}) {
    const ordered = list.tagName === 'OL';
    const start = Number.parseInt(list.getAttribute('start') || '1', 10);
    const items = Array.from(list.children).filter((child) => child.tagName === 'LI');
    const indent = '  '.repeat(depth);

    return items.map((item, index) => {
      const nestedLists = [];
      const content = Array.from(item.childNodes).map((child) => {
        if (child.nodeType === Node.ELEMENT_NODE && ['UL', 'OL'].includes(child.tagName)) {
          nestedLists.push(child);
          return '';
        }
        return nodeToMarkdown(child, options);
      }).join('').trim();

      const marker = ordered ? `${start + index}. ` : '- ';
      const lines = (content || '').split('\n');
      let markdown = `${indent}${marker}${lines.shift() || ''}\n`;
      markdown += lines.map((line) => `${indent}  ${line}\n`).join('');
      markdown += nestedLists.map((nested) => renderList(nested, depth + 1, options)).join('');
      return markdown;
    }).join('');
  }

  function nodeToMarkdown(node, options = {}) {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    if (!options.includeTags && node.classList?.contains('tag')) return '';

    const tag = node.tagName;
    const content = () => renderChildren(node, options);

    if (/^H[1-6]$/.test(tag)) {
      return `${'#'.repeat(Number(tag[1]))} ${content().trim()}\n\n`;
    }

    switch (tag) {
      case 'P':
        return `${content().trim()}\n\n`;
      case 'BR':
        return '  \n';
      case 'STRONG':
      case 'B':
        return `**${content().trim()}**`;
      case 'EM':
      case 'I':
        return `*${content().trim()}*`;
      case 'DEL':
      case 'S':
      case 'STRIKE':
        return `~~${content().trim()}~~`;
      case 'CODE':
        return node.parentElement?.tagName === 'PRE' ? node.textContent || '' : wrapCode(node.textContent || '');
      case 'PRE': {
        const code = node.textContent?.replace(/\n$/, '') || '';
        const language = node.querySelector('code')?.className.match(/language-([\w-]+)/)?.[1] || '';
        const fence = '`'.repeat(Math.max(3, Math.max(0, ...(code.match(/`+/g) || []).map((run) => run.length)) + 1));
        return `${fence}${language}\n${code}\n${fence}\n\n`;
      }
      case 'BLOCKQUOTE':
        return `${content().trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
      case 'UL':
      case 'OL':
        return `${renderList(node, 0, options)}\n`;
      case 'A': {
        const label = content().trim();
        const href = node.getAttribute('href');
        if (!href || href === label) return label || href || '';
        return `[${label || href}](${href.replace(/([()])/g, '\\$1')})`;
      }
      case 'IMG': {
        const src = node.getAttribute('src') || '';
        const alt = node.getAttribute('alt') || '';
        return src ? `![${alt}](${src.replace(/([()])/g, '\\$1')})` : '';
      }
      case 'INPUT':
        return node.getAttribute('type') === 'checkbox' ? `[${node.checked ? 'x' : ' '}] ` : '';
      case 'HR':
        return '---\n\n';
      default:
        return content();
    }
  }

  function extractMemoText(memo, includeTags = false) {
    const richText = memo.querySelector('.mainContent .content .richText');
    if (!richText) return '';

    return renderChildren(richText, { includeTags })
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function copyText(text) {
    if (typeof GM_setClipboard === 'function') {
      GM_setClipboard(text, 'text');
      return;
    }

    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();

    if (!copied) throw new Error('Clipboard copy failed');
  }

  function setButtonState(button, state) {
    button.dataset.state = state;

    if (state === 'success') {
      button.innerHTML = CHECK_ICON;
      button.title = '已复制';
      button.setAttribute('aria-label', '已复制');
      return;
    }

    if (state === 'error') {
      button.innerHTML = COPY_ICON;
      button.title = '复制失败';
      button.setAttribute('aria-label', '复制失败');
      return;
    }

    button.innerHTML = COPY_ICON;
    button.title = '左键复制正文，右键复制含标签内容';
    button.setAttribute('aria-label', '复制 Markdown');
  }

  function enhanceMemo(memo) {
    if (memo.querySelector(`.${BUTTON_CLASS}`)) return;

    const tools = memo.querySelector('.header .tools');
    if (!tools) return;

    const menu = tools.querySelector(':scope > .base-menu-wrapper');
    if (!menu) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    setButtonState(button, 'idle');

    let resetTimer;
    const handleCopy = async (event, includeTags) => {
      event.preventDefault();
      event.stopPropagation();

      const text = extractMemoText(memo, includeTags);
      if (!text) {
        setButtonState(button, 'error');
      } else {
        try {
          await copyText(text);
          setButtonState(button, 'success');
        } catch (error) {
          console.error('[flomo copy note]', error);
          setButtonState(button, 'error');
        }
      }

      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => setButtonState(button, 'idle'), 1500);
    };

    button.addEventListener('click', (event) => handleCopy(event, false));
    button.addEventListener('contextmenu', (event) => handleCopy(event, true));

    tools.insertBefore(button, menu);
  }

  function collectMemos(root, memos) {
    if (!(root instanceof Element)) return;

    const ownerMemo = root.closest(MEMO_SELECTOR);
    if (ownerMemo) memos.add(ownerMemo);

    root.querySelectorAll(MEMO_SELECTOR).forEach((memo) => memos.add(memo));
  }

  function enhanceWithin(root) {
    const memos = new Set();
    collectMemos(root, memos);
    memos.forEach(enhanceMemo);
  }

  function start() {
    addStyles();
    enhanceWithin(document.documentElement);

    const observer = new MutationObserver((mutations) => {
      const affectedMemos = new Set();

      for (const mutation of mutations) {
        if (mutation.target instanceof Element) {
          const targetMemo = mutation.target.closest(MEMO_SELECTOR);
          if (targetMemo) affectedMemos.add(targetMemo);
        }

        mutation.addedNodes.forEach((node) => collectMemos(node, affectedMemos));
      }

      affectedMemos.forEach(enhanceMemo);
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  start();
})();
