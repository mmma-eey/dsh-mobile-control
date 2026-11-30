export function applyStreamDelta(parts, delta) {
  if (!delta) return;
  const { index, kind } = delta;
  if (kind === 'block') {
    parts.set(index, { ...delta.part, complete: true });
    return;
  }
  const previous = parts.get(index);
  if (kind === 'tool') {
    parts.set(index, { index, kind, callId: delta.callId || previous?.callId, name: delta.name || previous?.name });
  } else {
    parts.set(index, { index, kind, text: (previous?.kind === kind ? previous.text : '') + delta.text });
  }
}

export function activeAttempt(value) {
  if (!value) return null;
  const parts = new Map((value.parts ?? []).map(part => [part.index, part]));
  return { id: value.id, turn: value.turn, step: value.step, startedAfterSeq: value.startedAfterSeq, parts, streaming: true };
}

export function settlesAttempt(item, attempt) {
  return Boolean(attempt && (item.role === 'assistant' || item.kind === 'attempt')
    && item.turn === attempt.turn && item.step === attempt.step && item.seq > attempt.startedAfterSeq);
}

export function visibleRecords(items) {
  const records = [];
  for (const item of [...items.values()].sort((a, b) => a.seq - b.seq)) {
    if (item.replace) {
      const [start, end] = item.replace;
      for (let index = records.length - 1; index >= 0; index--) {
        const record = records[index];
        const canReplace = record.role || record.status === 'done' || record.status === 'error';
        if (canReplace && record.seq >= start && record.seq <= end) records.splice(index, 1);
      }
    }
    records.push(item);
  }
  return records;
}

const activities = [
  [/^(?:read|read_file|read_image)$/u, '读取文件'],
  [/^(?:grep|glob|rg|file_search|search_files)$/u, '搜索文件'],
  [/^(?:write|edit|apply_patch|replace|write_file)$/u, '修改文件'],
  [/^(?:bash|pwsh|exec_command|run_code|write_stdin|terminal_)/u, '执行命令'],
  [/^web_(?:search|fetch)/u, '访问网页'],
  [/^subagent/u, '调用子代理'],
  [/^(?:todo_write|create_goal|update_goal|get_goal)$/u, '更新计划'],
];

function category(name) {
  return activities.find(([pattern]) => pattern.test(name))?.[1] ?? '调用工具';
}

function summarize(group) {
  const counts = new Map();
  for (const row of group.members) {
    if (row.kind === 'tool') {
      const label = category(row.name ?? '');
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  const labels = [...counts].sort(([, a], [, b]) => b - a);
  const runningTool = group.members.findLast(row => row.status === 'running' || row.status === 'preparing');
  const thinking = group.members.findLast(row => row.streaming && row.kind === 'reasoning');
  group.running = Boolean(runningTool || thinking);
  if (runningTool) {
    group.title = runningTool.status === 'preparing' ? '正在准备调用工具' : '等待工具结果';
    group.summary = runningTool.name ?? '';
  } else if (thinking) {
    group.title = '正在思考';
    group.summary = reasoningPreview(thinking.text, true);
  } else {
    const names = labels.slice(0, 3).map(([label, count]) => label + (count > 1 ? ' ' + count + ' 次' : ''));
    group.title = names.length ? names.join('、') + (labels.length > 3 ? '等' : '') : '思考过程';
    group.summary = group.members.some(row => row.status === 'error') ? '含失败的工具调用' : '';
  }
}

export function reasoningPreview(text, streaming) {
  const source = text.trimStart();
  const newline = source.indexOf('\n');
  if (newline < 0 && streaming) return '';
  return (newline < 0 ? source : source.slice(0, newline)).trim().slice(0, 140);
}

export function projectTranscript(records, attempt, running) {
  const rows = [];
  const tools = new Map();
  const pendingByTurn = new Map();
  let group;
  let turn;
  let response;

  function processRow(row) {
    response = undefined;
    if (!group) {
      group = { kind: 'group', key: 'group:' + row.key, members: [] };
      rows.push(group);
    }
    group.members.push(row);
  }

  function toolRow(part, owner, status, time) {
    const key = part.callId ? 'tool:' + (turn ?? 'older') + ':' + part.callId : owner + ':' + part.index;
    let row = tools.get(key);
    if (!row) {
      row = { key, kind: 'tool', name: '', status: 'pending' };
      tools.set(key, row);
      processRow(row);
    }
    if (part.name) row.name = part.name;
    if (status) row.status = status;
    if (status === 'running') row.startedAt = time;
    if (status === 'done' || status === 'error') row.endedAt = time;
    if (row.status === 'pending' || row.status === 'preparing' || row.status === 'running') {
      if (!pendingByTurn.has(turn)) pendingByTurn.set(turn, new Set());
      pendingByTurn.get(turn).add(row);
    }
  }

  function renderParts(parts, key, { streaming = false, failed = false, interrupted = false } = {}) {
    for (const part of parts) {
      const id = key + ':' + part.index;
      const active = streaming && !part.complete;
      if (part.kind === 'tool') {
        toolRow(part, key, failed || interrupted ? 'interrupted' : streaming ? 'preparing' : undefined);
      } else if (part.kind === 'reasoning' || (part.kind === 'text' && failed)) {
        if (part.text.trim()) processRow({ kind: 'reasoning', key: id, text: part.text, streaming: active, failed: failed && part.kind === 'text' });
      } else if (part.kind === 'text' || part.kind === 'attachment') {
        const text = part.kind === 'text' ? part.text : (part.type === 'image' ? '[图片]' : '[文件]');
        if (!text.trim()) continue;
        group = undefined;
        if (response?.owner === key) {
          response.text += text;
          response.streaming ||= active;
        }
        else {
          response = { key: id, owner: key, kind: 'response', text, streaming: active };
          rows.push(response);
        }
      }
    }
  }

  for (const record of records) {
    if (record.running === true || (record.turn !== undefined && record.turn !== turn)) {
      group = undefined;
      response = undefined;
      turn = record.turn;
    }
    const key = record.streamKey ?? 'record:' + record.seq;
    if (record.role === 'user') {
      group = undefined;
      response = undefined;
      rows.push({ kind: 'user', key, text: record.text });
    } else if (record.role === 'assistant' || record.kind === 'attempt') {
      const parts = record.parts ?? (record.text ? [{ index: 0, kind: 'text', text: record.text }] : []);
      renderParts(parts, key, { failed: record.kind === 'attempt', interrupted: record.interrupted });
    } else if (record.kind === 'tool') {
      toolRow(record, key, record.status, record.time);
    }
    if (record.running === false) {
      group = undefined;
      response = undefined;
      if (record.outcome !== 'completed') rows.push({ kind: 'notice', key, outcome: record.outcome });
      for (const row of pendingByTurn.get(turn) ?? []) {
        if (row.status === 'pending' || row.status === 'preparing' || row.status === 'running') {
          row.status = record.outcome === 'completed' ? 'unreported' : 'interrupted';
        }
      }
      pendingByTurn.delete(turn);
    }
  }

  if (attempt && !records.some(record => settlesAttempt(record, attempt))) {
    if (attempt.turn !== undefined && attempt.turn !== turn) {
      turn = attempt.turn;
      group = undefined;
      response = undefined;
    }
    renderParts([...attempt.parts.values()].sort((a, b) => a.index - b.index), 'live:' + attempt.id, {
      streaming: attempt.streaming,
    });
  }
  // A truncated or imported history window may contain only one half of a tool record.
  if (!running && !attempt) {
    for (const row of tools.values()) {
      if (row.status === 'pending' || row.status === 'running') row.status = 'unreported';
    }
  }
  for (const row of rows) if (row.kind === 'group') summarize(row);
  return rows;
}

