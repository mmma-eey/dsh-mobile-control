import { el, markdownView } from './markdown.js';
import { reasoningPreview } from './chat-model.js';

const toolStates = {
  pending: '已请求', preparing: '准备中', running: '处理中', done: '完成',
  error: '失败', interrupted: '已中止', unreported: '结果未记录',
};

const outcomes = {
  aborted: '已停止当前生成',
  'max-tokens': '本轮已达到输出长度上限',
  error: '本轮发生错误',
  blocked: '本轮已阻止',
  interrupted: '本轮已中断',
};

export const outcomeText = outcome => outcomes[outcome] ?? 'DSH 提前结束了本轮';

function dot() {
  const node = el('span', 'dsh-dot');
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function heading() {
  const node = el('summary', 'dsh-row head');
  const lead = el('span', 'lead dsh-chevron');
  lead.setAttribute('aria-hidden', 'true');
  const title = el('span', 'title');
  const summary = el('span', 'summary');
  node.append(lead, title, summary);
  return { node, title, summary };
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function duration(row) {
  const ms = row.endedAt - row.startedAt;
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return '< 1 秒';
  if (ms < 60_000) return (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) + ' 秒';
  return Math.floor(ms / 60_000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒';
}

function makeTool() {
  const node = el('div', 'dsh-row dsh-tool-row');
  const mark = dot();
  const name = el('span', 'dsh-tool-name');
  const status = el('span', 'dsh-tool-status');
  node.append(mark, name, status);
  return { node, update(row) {
    const elapsed = duration(row);
    mark.dataset.state = row.status === 'running' || row.status === 'preparing' ? 'running' : row.status;
    node.toggleAttribute('data-error', row.status === 'error');
    setText(name, row.name || '工具');
    setText(status, toolStates[row.status] + (elapsed ? ' · ' + elapsed : ''));
  } };
}

function makeReasoning() {
  const node = el('details', 'dsh-reasoning');
  const head = heading();
  const body = el('div', 'dsh-md is-compact think-body');
  const render = markdownView(body);
  let latest;
  node.append(head.node, body);
  function refresh() {
    node.toggleAttribute('data-expanded', node.open);
    if (node.open && latest) render(latest.text, latest.streaming);
  }
  node.addEventListener('toggle', refresh);
  return { node, update(row) {
    latest = row;
    const preview = reasoningPreview(row.text, row.streaming);
    setText(head.title, row.failed ? '未完成的回复' : row.streaming ? '正在思考' : '思考过程');
    setText(head.summary, preview);
    head.summary.toggleAttribute('data-streaming', row.streaming && Boolean(preview));
    refresh();
  } };
}

function makeResponse() {
  const node = el('article', 'dsh-md dsh-response');
  const render = markdownView(node);
  const marker = el('span', 'dsh-response-cursor');
  marker.setAttribute('aria-hidden', 'true');
  node.append(marker);
  return { node, update(row) {
    render(row.text, row.streaming);
    marker.hidden = !row.streaming;
  } };
}

function makeGroup() {
  const node = el('details', 'dsh-group');
  const head = heading();
  const members = el('div', 'members');
  const view = reconciler(members);
  let manuallyToggled = false;
  let previousRunning;
  head.node.addEventListener('click', () => { manuallyToggled = true; });
  node.append(head.node, members);
  return { node, update(row) {
    const followEnd = members.scrollHeight - members.scrollTop - members.clientHeight < 32;
    if (!manuallyToggled && previousRunning !== row.running) node.open = row.running;
    previousRunning = row.running;
    node.toggleAttribute('data-running', row.running);
    setText(head.title, row.title);
    setText(head.summary, row.summary);
    head.title.classList.toggle('dsh-shimmer', row.running);
    view(row.members);
    if (node.open && followEnd) members.scrollTop = members.scrollHeight;
  } };
}

function makeView(kind) {
  switch (kind) {
    case 'tool': return makeTool();
    case 'reasoning': return makeReasoning();
    case 'response': return makeResponse();
    case 'group': return makeGroup();
    case 'user': {
      const node = el('article', 'dsh-bubble');
      node.setAttribute('aria-label', '用户消息');
      return { node, update: row => setText(node, row.text) };
    }
    case 'notice': {
      const node = el('p', 'dsh-turn-note');
      return { node, update: row => setText(node, outcomeText(row.outcome)) };
    }
  }
}

export function reconciler(container) {
  const views = new Map();
  return rows => {
    let position = container.firstChild;
    const wanted = new Set();
    for (const row of rows) {
      let view = views.get(row.key);
      if (view && view.kind !== row.kind) {
        if (position === view.node) position = position.nextSibling;
        view.node.remove();
        view = undefined;
      }
      if (!view) {
        view = { ...makeView(row.kind), kind: row.kind };
        view.node.dataset.transcriptKey = row.key;
        views.set(row.key, view);
      }
      wanted.add(row.key);
      view.update(row);
      if (view.node !== position) container.insertBefore(view.node, position);
      position = view.node.nextSibling;
    }
    for (const [key, view] of views) {
      if (!wanted.has(key)) {
        view.node.remove();
        views.delete(key);
      }
    }
  };
}

