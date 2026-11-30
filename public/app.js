import { activeAttempt, applyStreamDelta, projectTranscript, settlesAttempt, visibleRecords } from './chat-model.js';
import { outcomeText, reconciler } from './chat-view.js';
import { prepareMarkdown } from './markdown.js';

const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
  'pairing', 'pair-form', 'key', 'pair-error', 'workspace', 'create', 'search', 'refresh',
  'list-message', 'sessions', 'connection', 'logout', 'back', 'title', 'cwd', 'run-state',
  'timeline', 'load-older', 'messages', 'empty', 'activity', 'jump', 'composer-area', 'theme', 'connection-dot',
  'chat-message', 'composer', 'prompt', 'stop', 'send',
  'workspace-picker', 'workspace-form', 'workspace-options', 'workspace-cancel', 'workspace-confirm',
  'workspace-picker-message', 'workspace-retry',
].map(id => [id, byId(id)]));
const renderRows = reconciler(ui.messages);
const recheckMessage = document.createElement('button');
recheckMessage.type = 'button';
recheckMessage.className = 'chat-message';
recheckMessage.textContent = '用原 ID 重查';
recheckMessage.hidden = true;
ui['chat-message'].after(recheckMessage);

const state = {
  signedIn: false, authVersion: 0, items: [], chat: null, drafts: new Map(), pending: new Map(),
  workspaces: [], archived: new Set(), collapsed: new Set(['unassigned', 'archived']),
  searchToggles: new Set(), workspaceStatus: 'loading', refreshVersion: 0, creating: false,
  workspaceChoice: undefined, lastWorkspace: undefined, creationIds: new Map(),
};
const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

async function api(path, body, onUnauthorized = true) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 25_000);
  const init = { signal: controller.signal };
  if (body !== undefined) Object.assign(init, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const response = await fetch(path, init);
    const data = await response.json();
    if (response.ok) return data;
    if (response.status === 401 && onUnauthorized) showPairing();
    const error = new Error(data.message || '连接失败。');
    error.status = response.status;
    error.code = data.code;
    throw error;
  } catch (error) {
    if (controller.signal.aborted) throw new Error('电脑响应超时。');
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

function clearStream(chat) {
  clearTimeout(chat.watchdog);
  chat.stream?.close();
  chat.stream = null;
}

function closeChat() {
  if (state.chat) {
    clearStream(state.chat);
    clearTimeout(state.chat.renderTimer);
    state.chat = null;
  }
  ui.workspace.classList.remove('chat-open');
  ui.title.textContent = '选择会话';
  ui.cwd.textContent = '';
  ui['run-state'].textContent = '';
  ui['chat-message'].textContent = '';
  recheckMessage.hidden = true;
  renderRows([]);
  ui.activity.hidden = true;
  ui.jump.hidden = true;
  ui['load-older'].hidden = true;
  ui['composer-area'].hidden = true;
  ui.empty.textContent = '选择一个会话，或新建会话。';
  ui.empty.hidden = false;
}

function showPairing() {
  state.authVersion++;
  state.signedIn = false;
  closeChat();
  state.items = [];
  state.workspaces = [];
  state.archived.clear();
  state.collapsed = new Set(['unassigned', 'archived']);
  state.searchToggles.clear();
  state.workspaceStatus = 'loading';
  state.workspaceChoice = undefined;
  state.lastWorkspace = undefined;
  state.creationIds.clear();
  state.creating = false;
  ui.refresh.disabled = false;
  ui.create.disabled = false;
  ui['workspace-cancel'].disabled = false;
  ui['workspace-picker'].close();
  state.drafts.clear();
  for (const id of state.pending.keys()) clearPending(id);
  ui.prompt.value = '';
  ui.sessions.replaceChildren();
  ui.search.value = '';
  ui.key.value = '';
  ui['pair-error'].textContent = '';
  ui.workspace.hidden = true;
  ui.pairing.hidden = false;
}

async function showWorkspace() {
  state.authVersion++;
  state.signedIn = true;
  ui.pairing.hidden = true;
  ui.workspace.hidden = false;
  await refresh();
}

async function refresh(quiet = false, force = false) {
  if (!state.signedIn || (ui.refresh.disabled && !force)) return;
  const authVersion = state.authVersion;
  const version = ++state.refreshVersion;
  const current = () => authVersion === state.authVersion && version === state.refreshVersion;
  ui.refresh.disabled = true;
  if (!quiet) ui['list-message'].textContent = '正在读取会话…';
  try {
    const { items, workspaces, workspaceStatus, archivedSessionIds } = await api('/api/sessions', undefined, false);
    if (!current()) return;
    state.items = items;
    state.workspaceStatus = workspaceStatus === 'ready' ? 'ready' : 'unavailable';
    if (state.workspaceStatus === 'ready') {
      state.workspaces = workspaces;
      state.archived = new Set(archivedSessionIds);
    }
    const selected = items.find(item => item.id === state.chat?.id);
    if (selected?.title) ui.title.textContent = selected.title;
    ui.connection.textContent = '电脑已连接';
    ui['connection-dot'].dataset.state = 'done';
    renderSessions();
  } catch (error) {
    if (!current()) return;
    if (error.status === 401) {
      showPairing();
      return;
    }
    state.workspaceStatus = 'unavailable';
    ui.connection.textContent = '电脑未连接';
    ui['connection-dot'].dataset.state = 'error';
    renderSessions();
    if (!quiet || state.items.length === 0) ui['list-message'].textContent = error.message;
  } finally {
    if (current()) {
      ui.refresh.disabled = false;
      if (ui['workspace-picker'].open) renderWorkspacePicker();
    }
  }
}

function sessionName(item) {
  return item.title || (item.blank ? '新会话' : '未命名会话');
}

function renderSessions() {
  const query = ui.search.value.trim().toLowerCase();
  const matches = (...values) => values.some(value => value?.toLowerCase().includes(query));
  const bySessionId = new Map(state.items.map(item => [item.id, item]));
  const assigned = new Set();
  const groups = state.workspaces.map(workspace => {
    const items = [];
    for (const id of workspace.sessionIds) {
      if (!assigned.has(id) && !state.archived.has(id) && bySessionId.has(id)) items.push(bySessionId.get(id));
      assigned.add(id);
    }
    return { key: 'native-' + workspace.id, title: workspace.title, path: workspace.path, workspace, items };
  });
  const unassigned = state.items.filter(item => !assigned.has(item.id) && !state.archived.has(item.id));
  const archived = state.items.filter(item => state.archived.has(item.id));
  if (unassigned.length) groups.push({ key: 'unassigned', title: '未归入工作区', items: unassigned });
  if (archived.length) groups.push({ key: 'archived', title: '已归档', items: archived });

  const fragment = document.createDocumentFragment();
  for (const group of groups) {
    const groupMatches = !query || matches(group.title, group.path);
    const items = groupMatches ? group.items : group.items.filter(item => matches(sessionName(item), item.cwd));
    if (groupMatches || items.length) fragment.append(renderSessionGroup(group, items, Boolean(query)));
  }
  ui['list-message'].textContent = fragment.childElementCount ? ''
    : (query ? '没有匹配的工作区或会话。' : '还没有会话。');
  ui.sessions.replaceChildren(fragment);
}

function icon(className) {
  const element = document.createElement('span');
  element.className = className;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function renderSessionGroup({ key, title, path, workspace }, items, searching) {
  const section = document.createElement('section');
  section.className = 'session-group';
  const header = document.createElement('div');
  header.className = 'session-group-header';
  const heading = document.createElement('h2');
  const toggle = document.createElement('button');
  toggle.className = 'workspace-toggle';
  toggle.type = 'button';
  if (path) toggle.title = path;
  const label = document.createElement('span');
  label.className = 'workspace-label';
  label.textContent = title;
  toggle.append(icon(workspace ? 'workspace-folder' : 'workspace-collection'), label, icon('dsh-chevron'));
  heading.append(toggle);
  header.append(heading);
  if (workspace) {
    const create = document.createElement('button');
    create.className = 'workspace-quick-create';
    create.type = 'button';
    create.title = '在' + title + '中新建会话';
    create.setAttribute('aria-label', create.title);
    create.append(icon('workspace-plus'));
    create.disabled = state.creating || state.workspaceStatus !== 'ready';
    create.addEventListener('click', () => void createSession(workspace));
    header.append(create);
  }
  const list = document.createElement('div');
  list.className = 'session-group-children';
  list.id = 'group-' + key;
  toggle.setAttribute('aria-controls', list.id);
  const collapsed = searching ? state.searchToggles : state.collapsed;
  const syncExpansion = () => {
    list.hidden = collapsed.has(key);
    toggle.setAttribute('aria-expanded', String(!list.hidden));
  };
  toggle.addEventListener('click', () => {
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    syncExpansion();
  });
  syncExpansion();
  for (const item of items) list.append(renderSession(item, !workspace));
  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'workspace-empty';
    empty.textContent = '暂无会话';
    list.append(empty);
  }
  section.append(header, list);
  return section;
}

function renderSession(item, showDirectory) {
  const button = document.createElement('button');
  button.className = 'session dsh-sidebar-item';
  button.type = 'button';
  button.setAttribute('aria-current', String(item.id === state.chat?.id));
  const name = document.createElement('span');
  name.className = 'session-name name';
  name.textContent = sessionName(item);
  const meta = document.createElement('span');
  meta.className = 'session-meta meta';
  const labels = [];
  if (showDirectory && item.cwd) labels.push(item.cwd.split(/[\\/]/u).filter(Boolean).at(-1));
  if (item.running) labels.push('运行中');
  if (item.updatedAt) labels.push(timeFormat.format(new Date(item.updatedAt)));
  meta.textContent = labels.join(' · ');
  button.append(name, meta);
  button.addEventListener('click', () => openChat(item));
  return button;
}

function renderWorkspacePicker() {
  const options = ui['workspace-options'];
  const ready = state.workspaceStatus === 'ready';
  const choices = ready ? (state.workspaces.length ? state.workspaces : [{ id: '', title: '默认目录' }]) : [];
  if (!choices.some(choice => choice.id === state.workspaceChoice)) {
    state.workspaceChoice = choices.find(choice => choice.id === state.lastWorkspace)?.id
      ?? (choices.length === 1 ? choices[0].id : undefined);
  }
  const focusedChoice = options.contains(document.activeElement) ? document.activeElement.value : undefined;
  const rows = choices.map(choice => {
    const row = document.createElement('label');
    row.className = 'workspace-option';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'workspace-id';
    radio.value = choice.id;
    radio.checked = choice.id === state.workspaceChoice;
    radio.disabled = state.creating;
    const text = document.createElement('span');
    text.className = 'workspace-option-text';
    const title = document.createElement('span');
    title.className = 'workspace-label';
    title.textContent = choice.title;
    text.append(title);
    if (choice.path) {
      const path = document.createElement('span');
      path.className = 'workspace-option-path';
      path.textContent = choice.path;
      path.title = choice.path;
      text.append(path);
    }
    const folder = icon('workspace-folder option-folder');
    const check = icon('workspace-check');
    row.append(radio, folder, text, check);
    return row;
  });
  options.replaceChildren(...rows);
  if (focusedChoice !== undefined) {
    rows.find(row => row.firstElementChild.value === focusedChoice)?.firstElementChild.focus({ preventScroll: true });
  }
  ui['workspace-confirm'].disabled = state.creating || state.workspaceChoice === undefined;
  ui['workspace-retry'].hidden = state.workspaceStatus !== 'unavailable';
  ui['workspace-retry'].disabled = ui.refresh.disabled;
  ui['workspace-picker-message'].textContent = state.creating ? '正在新建会话…'
    : state.workspaceStatus === 'loading' ? '正在读取电脑端工作区…'
    : !ready ? '暂时无法读取电脑端工作区。'
    : !state.workspaces.length ? '电脑端尚无工作区，可以在默认目录新建会话。' : '';
}

async function createSession(workspace) {
  if (!state.signedIn || state.creating || state.workspaceStatus !== 'ready') return;
  const picker = ui['workspace-picker'];
  const fromPicker = picker.open;
  const authVersion = state.authVersion;
  const workspaceId = workspace?.id ?? '';
  const requestId = state.creationIds.get(workspaceId) ?? crypto.randomUUID();
  state.creationIds.set(workspaceId, requestId);
  state.creating = true;
  ui.create.disabled = true;
  ui['workspace-cancel'].disabled = true;
  for (const button of ui.sessions.querySelectorAll('.workspace-quick-create')) button.disabled = true;
  if (fromPicker) renderWorkspacePicker();
  else ui['list-message'].textContent = '正在新建会话…';
  let failure;
  try {
    const { id } = await api('/api/sessions', { id: requestId, ...(workspaceId ? { workspaceId } : {}) }, false);
    if (state.authVersion !== authVersion) return;
    state.creationIds.delete(workspaceId);
    state.lastWorkspace = workspaceId;
    const item = { id, title: '', cwd: workspace?.path, blank: true, updatedAt: Date.now(), running: false };
    state.items = [item, ...state.items.filter(other => other.id !== id)];
    const currentWorkspace = state.workspaces.find(choice => choice.id === workspaceId);
    if (currentWorkspace) {
      currentWorkspace.sessionIds = [id, ...currentWorkspace.sessionIds.filter(other => other !== id)];
      state.collapsed.delete('native-' + workspaceId);
    } else {
      state.collapsed.delete('unassigned');
    }
    ui.search.value = '';
    state.searchToggles.clear();
    picker.close();
    openChat(item);
    if (fromPicker) ui.prompt.focus({ preventScroll: true });
    void refresh(true, true);
  } catch (error) {
    if (state.authVersion !== authVersion) return;
    if (error.status === 401) {
      showPairing();
      return;
    }
    if (error.status >= 400 && error.status < 500) state.creationIds.delete(workspaceId);
    if (error.code === 'workspace/not-found') await refresh(true, true);
    failure = error.status ? error.message : '新建会话未确认，可在同一工作区重试。';
  } finally {
    if (state.authVersion === authVersion) {
      state.creating = false;
      ui.create.disabled = false;
      ui['workspace-cancel'].disabled = false;
      for (const button of ui.sessions.querySelectorAll('.workspace-quick-create')) {
        button.disabled = state.workspaceStatus !== 'ready';
      }
      if (picker.open) renderWorkspacePicker();
      if (failure) ui[fromPicker ? 'workspace-picker-message' : 'list-message'].textContent = failure;
    }
  }
}

function pathFor(chat, action) {
  return '/api/sessions/' + encodeURIComponent(chat.id) + '/' + action;
}

function openChat(item) {
  closeChat();
  const chat = {
    id: item.id, running: item.running, items: new Map(), records: null, attempt: null, connected: false, latestSeq: -1,
  };
  state.chat = chat;
  ui.workspace.classList.add('chat-open');
  ui.title.textContent = sessionName(item);
  ui.cwd.textContent = item.cwd || '';
  ui.prompt.value = state.drafts.get(chat.id) ?? '';
  ui['composer-area'].hidden = false;
  ui.empty.textContent = '正在加载会话…';
  renderSessions();
  renderStatus(chat);
  loadChatMarkdown(chat);
  connect(chat);
}

function loadChatMarkdown(chat) {
  void prepareMarkdown().then(() => {
    if (state.chat === chat) redraw(chat);
  });
}

function nearEnd() {
  const node = ui.timeline;
  return node.scrollHeight - node.scrollTop - node.clientHeight < 90;
}

function updateJump() {
  ui.jump.hidden = !state.chat || nearEnd();
}

function scrollEnd() {
  ui.timeline.scrollTop = ui.timeline.scrollHeight;
  updateJump();
}

function captureAnchor() {
  const top = ui.timeline.getBoundingClientRect().top;
  for (const element of ui.messages.children) {
    const box = element.getBoundingClientRect();
    if (box.bottom > top) return { key: element.dataset.transcriptKey, offset: box.top - top };
  }
}

function restoreAnchor(anchor) {
  if (!anchor) return;
  const element = [...ui.messages.children].find(child => child.dataset.transcriptKey === anchor.key);
  if (element) ui.timeline.scrollTop += element.getBoundingClientRect().top - ui.timeline.getBoundingClientRect().top - anchor.offset;
}

function redraw(chat, { follow = nearEnd(), anchor = follow ? undefined : captureAnchor() } = {}) {
  if (state.chat !== chat) return;
  clearTimeout(chat.renderTimer);
  chat.renderTimer = undefined;
  chat.records ??= visibleRecords(chat.items);
  const rows = projectTranscript(chat.records, chat.attempt, chat.running);
  renderRows(rows);
  const tail = rows.at(-1);
  const showActivity = chat.connected && chat.running && !(tail?.running || tail?.streaming);
  ui.activity.textContent = showActivity ? '正在等待 DSH…' : '';
  ui.activity.hidden = !showActivity;
  ui.empty.hidden = rows.length > 0 || chat.running || Boolean(chat.attempt);
  if (chat.connected) ui.empty.textContent = '发一条消息，开始这个会话。';
  chat.stage = tail?.running ? tail.title : tail?.streaming ? '正在回复' : '';
  renderStatus(chat);
  if (follow) scrollEnd();
  else restoreAnchor(anchor);
  updateJump();
}

function queueRedraw(chat) {
  if (chat.renderTimer !== undefined) return;
  chat.renderTimer = setTimeout(() => redraw(chat), 80);
}

function clearPending(id) {
  clearTimeout(state.pending.get(id)?.confirmTimer);
  state.pending.delete(id);
}

function showPendingStatus(id, message) {
  const visible = state.chat;
  if (visible?.id !== id) return;
  ui['chat-message'].textContent = message;
  renderStatus(visible);
}

function awaitConfirmation(id, pending) {
  pending.phase = 'accepted';
  pending.confirmTimer = setTimeout(() => {
    if (state.pending.get(id) !== pending) return;
    pending.confirmTimer = undefined;
    pending.phase = 'uncertain';
    showPendingStatus(id, '发送结果待确认。可重查或用原消息重试。');
  }, 12_000);
  showPendingStatus(id, '正在等待消息确认…');
}

function renderStatus(chat) {
  const pending = state.pending.get(chat.id);
  const running = chat.running || Boolean(chat.attempt) || pending?.phase === 'accepted';
  const label = !chat.connected ? '正在连接…' : running ? (chat.stage || '运行中') : '已连接';
  if (ui['run-state'].textContent !== label) ui['run-state'].textContent = label;
  ui['run-state'].toggleAttribute('data-running', Boolean(running && chat.connected));
  ui.stop.hidden = !running;
  ui.stop.disabled = !chat.connected || chat.stopping;
  ui.send.disabled = !chat.connected || !ui.prompt.value.trim()
    || pending?.phase === 'sending' || pending?.phase === 'accepted';
  recheckMessage.hidden = !chat.connected || pending?.phase !== 'uncertain';
  const action = pending?.phase === 'uncertain' ? '重试' : '发送';
  ui.send.setAttribute('aria-label', action);
  ui.send.title = action;
  ui.send.firstElementChild.textContent = action === '重试' ? '↻' : '↑';
}

function observe(chat, item, opening = false) {
  if (settlesAttempt(item, chat.attempt)) {
    item.streamKey = 'live:' + chat.attempt.id;
    chat.attempt = null;
  }
  chat.items.set(item.seq, item);
  chat.latestSeq = Math.max(chat.latestSeq, item.seq);
  chat.records = null;
  if (item.running !== undefined) chat.running = item.running;
  if (item.running === false) chat.attempt = null;
  const pending = state.pending.get(chat.id);
  if (pending && pending.requestId === item.requestId) {
    clearPending(chat.id);
    if (ui.prompt.value === pending.text) {
      ui.prompt.value = '';
      state.drafts.delete(chat.id);
    }
    ui['chat-message'].textContent = '';
  }
  if (!opening && item.outcome) {
    if (item.outcome === 'completed') ui['chat-message'].textContent = '';
    else ui['chat-message'].textContent = outcomeText(item.outcome) + '。';
    void refresh(true);
  }
}

function connect(chat) {
  clearStream(chat);
  chat.connected = false;
  renderStatus(chat);
  const stream = new EventSource(pathFor(chat, 'events'));
  chat.stream = stream;
  const current = () => state.chat === chat && chat.stream === stream;
  function watchdog() {
    clearTimeout(chat.watchdog);
    chat.watchdog = setTimeout(() => {
      if (current() && !document.hidden) connect(chat);
    }, 27_000);
  }
  function listen(name, action) {
    stream.addEventListener(name, event => {
      if (!current()) return;
      watchdog();
      action(JSON.parse(event.data));
    });
  }
  stream.onopen = watchdog;
  listen('snapshot', data => {
    const follow = chat.cursor === undefined || nearEnd();
    const anchor = follow ? undefined : captureAnchor();
    const previous = chat.items;
    const keepEarlier = chat.cursor !== undefined && data.cursor >= chat.cursor
      && data.beforeSeq !== undefined && chat.beforeSeq < data.beforeSeq && data.beforeSeq <= chat.latestSeq + 1;
    chat.connected = true;
    chat.rejected = false;
    chat.cursor = data.cursor;
    chat.latestSeq = data.cursor;
    chat.items = keepEarlier ? new Map([...previous].filter(([seq]) => seq < data.beforeSeq)) : new Map();
    if (!keepEarlier) {
      chat.beforeSeq = data.beforeSeq;
      chat.hasMore = data.hasMore;
    }
    const listed = state.items.find(item => item.id === chat.id);
    chat.running = Boolean(listed?.running);
    const priorAttempt = chat.attempt;
    chat.attempt = null;
    for (const item of data.items) {
      const streamKey = previous.get(item.seq)?.streamKey ?? (settlesAttempt(item, priorAttempt) ? 'live:' + priorAttempt.id : undefined);
      if (streamKey) item.streamKey = streamKey;
      observe(chat, item, true);
    }
    chat.attempt = activeAttempt(data.attempt);
    if (data.title) ui.title.textContent = data.title;
    ui.cwd.textContent = data.cwd || '';
    const pending = state.pending.get(chat.id);
    if (!pending) ui['chat-message'].textContent = '';
    else if (pending.phase === 'uncertain') {
      ui['chat-message'].textContent = chat.recheckId === pending.requestId
        ? '最近记录中仍待确认。可用原消息重试。'
        : '发送结果待确认。可重查或用原消息重试。';
    } else {
      ui['chat-message'].textContent = pending.phase === 'accepted' ? '正在等待消息确认…' : '正在发送…';
    }
    chat.recheckId = undefined;
    ui['load-older'].hidden = !chat.hasMore;
    chat.records = null;
    redraw(chat, { follow, anchor });
  });
  listen('history', item => {
    observe(chat, item);
    redraw(chat);
  });
  function assistant(value) {
    if (value.kind === 'start') chat.attempt = activeAttempt(value);
    else if (chat.attempt?.id !== value.id) return;
    else if (value.kind === 'end') {
      if (value.outcome?.kind === 'committed' && !chat.items.has(value.outcome.seq)) chat.attempt.streaming = false;
      else chat.attempt = null;
    } else applyStreamDelta(chat.attempt.parts, value);
    queueRedraw(chat);
  }
  listen('live', assistant);
  listen('activity', assistant);

  listen('ping', () => {});
  listen('unavailable', data => { ui['chat-message'].textContent = data.message; });
  listen('rejected', data => {
    chat.rejected = true;
    clearStream(chat);
    chat.connected = false;
    ui['chat-message'].textContent = 'DSH 无法打开此会话' + (data.code ? '（' + data.code + '）' : '') + '。';
    renderStatus(chat);
  });
  stream.onerror = async () => {
    if (!current()) return;
    chat.connected = false;
    renderStatus(chat);
    if (stream.readyState === EventSource.CLOSED) {
      try {
        const { authenticated } = await api('/api/auth');
        if (!current()) return;
        if (!authenticated) showPairing();
        else watchdog();
      } catch {
        if (current()) watchdog();
      }
    }
  };
  watchdog();
}

ui['pair-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  ui['pair-error'].textContent = '';
  try {
    await api('/api/login', { key: ui.key.value }, false);
    ui.key.value = '';
    await showWorkspace();
  } catch (error) {
    ui['pair-error'].textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
ui.create.addEventListener('click', () => {
  state.workspaceChoice = state.lastWorkspace;
  renderWorkspacePicker();
  ui['workspace-picker'].showModal();
});
ui['workspace-options'].addEventListener('change', event => {
  state.workspaceChoice = event.target.value;
  ui['workspace-confirm'].disabled = false;
  ui['workspace-picker-message'].textContent = '';
});
ui['workspace-cancel'].addEventListener('click', () => ui['workspace-picker'].close());
ui['workspace-picker'].addEventListener('cancel', event => {
  if (state.creating) event.preventDefault();
});
ui['workspace-retry'].addEventListener('click', () => {
  if (ui.refresh.disabled) return;
  state.workspaceStatus = 'loading';
  renderWorkspacePicker();
  void refresh(true);
});
ui['workspace-form'].addEventListener('submit', event => {
  event.preventDefault();
  if (ui['workspace-confirm'].disabled) return;
  const choice = state.workspaces.find(workspace => workspace.id === state.workspaceChoice);
  if (choice || (state.workspaceChoice === '' && state.workspaces.length === 0)) void createSession(choice);
});
ui.search.addEventListener('input', () => {
  state.searchToggles.clear();
  renderSessions();
});
ui.refresh.addEventListener('click', () => refresh());
ui.back.addEventListener('click', () => {
  closeChat();
  renderSessions();
  void refresh(true);
});
ui.logout.addEventListener('click', async () => {
  try {
    await api('/api/logout', {});
    showPairing();
  } catch (error) {
    if (state.signedIn) ui['list-message'].textContent = error.message;
  }
});
ui.prompt.addEventListener('input', () => {
  const chat = state.chat;
  if (!chat) return;
  state.drafts.set(chat.id, ui.prompt.value);
  renderStatus(chat);
});
recheckMessage.addEventListener('click', () => {
  const chat = state.chat;
  const pending = chat && state.pending.get(chat.id);
  if (!chat?.connected || pending?.phase !== 'uncertain') return;
  chat.recheckId = pending.requestId;
  ui['chat-message'].textContent = '正在重查最近记录…';
  connect(chat);
});
ui.composer.addEventListener('submit', async event => {
  event.preventDefault();
  const chat = state.chat;
  if (!chat?.connected || ui.send.disabled) return;
  const previous = state.pending.get(chat.id);
  if (previous?.phase === 'uncertain' && previous.text !== ui.prompt.value) {
    ui['chat-message'].textContent = '请恢复原消息后重试，或切回会话查看发送结果。';
    return;
  }
  const pending = previous ?? { requestId: crypto.randomUUID(), text: ui.prompt.value };
  pending.phase = 'sending';
  state.pending.set(chat.id, pending);
  ui['chat-message'].textContent = '正在发送…';
  renderStatus(chat);
  scrollEnd();
  try {
    const result = await api(pathFor(chat, 'messages'), {
      text: pending.text, requestId: pending.requestId, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    if (state.pending.get(chat.id) !== pending) return;
    if (result?.accepted !== true) {
      clearPending(chat.id);
      showPendingStatus(chat.id, 'DSH 未接收这条消息，草稿已保留。');
      return;
    }
    awaitConfirmation(chat.id, pending);
  } catch (error) {
    if (state.pending.get(chat.id) !== pending) return;
    if (!error.status || error.status >= 500) {
      pending.phase = 'uncertain';
      showPendingStatus(chat.id, '发送结果待确认。可重查或用原消息重试。');
    } else {
      clearPending(chat.id);
      showPendingStatus(chat.id, error.message);
    }
  } finally {
    if (state.chat?.id === chat.id) renderStatus(state.chat);
  }
});
ui.stop.addEventListener('click', async () => {
  const chat = state.chat;
  if (!chat?.connected || chat.stopping) return;
  chat.stopping = true;
  renderStatus(chat);
  try {
    const result = await api(pathFor(chat, 'stop'), {});
    if (state.chat === chat) {
      if (result?.accepted !== true) ui['chat-message'].textContent = 'DSH 未接受停止请求。';
      else if (chat.running) ui['chat-message'].textContent = '已请求停止当前生成。';
    }
  } catch (error) {
    if (state.chat === chat) ui['chat-message'].textContent = error.message;
  } finally {
    chat.stopping = false;
    if (state.chat === chat) renderStatus(chat);
  }
});
ui['load-older'].addEventListener('click', async () => {
  const chat = state.chat;
  if (!chat || !chat.hasMore || chat.beforeSeq === undefined) return;
  const cursor = chat.cursor;
  const button = ui['load-older'];
  button.disabled = true;
  try {
    const page = await api(pathFor(chat, 'history') + '?before=' + chat.beforeSeq + '&through=' + cursor);
    if (state.chat !== chat || chat.cursor !== cursor) return;
    const anchor = captureAnchor();
    for (const item of page.items) chat.items.set(item.seq, item);
    chat.hasMore = page.hasMore;
    chat.beforeSeq = page.beforeSeq;
    button.hidden = !chat.hasMore;
    chat.records = null;
    redraw(chat, { follow: false, anchor });
  } catch (error) {
    if (state.chat === chat) ui['chat-message'].textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
ui.timeline.addEventListener('scroll', updateJump, { passive: true });
ui.jump.addEventListener('click', scrollEnd);
window.visualViewport?.addEventListener('resize', () => {
  if (state.chat && (ui.jump.hidden || document.activeElement === ui.prompt)) scrollEnd();
});

const themes = ['系统', '浅色', '深色'];
let themeIndex = 0;
try { themeIndex = Number(localStorage.getItem('dsh-mobile-theme')) || 0; } catch {}
if (!themes[themeIndex]) themeIndex = 0;
function applyTheme() {
  const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = themeIndex === 2 || (themeIndex === 0 && systemDark);
  document.documentElement.dataset.dsTheme = dark ? 'dark' : 'light';
  document.body.toggleAttribute('data-ds-dark-theme', dark);
  document.querySelectorAll('meta[name=theme-color]').forEach(meta => { meta.content = dark ? '#151517' : '#ffffff'; });
  ui.theme.textContent = themeIndex === 0 ? '跟随系统' : themes[themeIndex];
  ui.theme.setAttribute('aria-label', '外观，' + themes[themeIndex] + '，点击切换');
}
ui.theme.addEventListener('click', () => {
  themeIndex = (themeIndex + 1) % themes.length;
  try { localStorage.setItem('dsh-mobile-theme', String(themeIndex)); } catch {}
  applyTheme();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
applyTheme();

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.signedIn) return;
  if (state.chat && !state.chat.rejected) connect(state.chat);
  void refresh(true);
});
window.addEventListener('online', () => {
  if (state.chat) loadChatMarkdown(state.chat);
  if (state.chat && !state.chat.rejected) connect(state.chat);
  void refresh(true);
});

api('/api/auth').then(({ authenticated }) => {
  if (authenticated && !state.signedIn) return showWorkspace();
}).catch(() => { ui['pair-error'].textContent = '无法连接手机控制服务。'; });
