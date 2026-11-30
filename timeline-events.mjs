import { applyStreamDelta } from './public/chat-model.js';

function textOf(value) {
  return typeof value === 'string' ? value : '';
}

function toolFields(id, name) {
  return {
    callId: textOf(id),
    name: textOf(name).replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 96),
  };
}

function contentPart(block, index) {
  switch (block?.type) {
    case 'text':
    case 'reasoning':
      return { index, kind: block.type, text: textOf(block.text) };
    case 'tool-call':
      return { index, kind: 'tool', ...toolFields(block.id, block.name) };
    case 'image':
    case 'file':
      return { index, kind: 'attachment', type: block.type };
  }
}

function partsOf(data) {
  const content = data?.message?.content ?? data?.content;
  if (Array.isArray(content)) return content.map(contentPart).filter(Boolean);
  return typeof content === 'string' ? [{ index: 0, kind: 'text', text: content }] : [];
}

export function visibleText(parts) {
  return parts.map(part => {
    if (part.kind === 'text') return part.text;
    if (part.kind === 'attachment') return part.type === 'image' ? '[图片]' : '[文件]';
    return '';
  }).join('');
}

export function streamDelta(chunk) {
  if (!Number.isSafeInteger(chunk?.index) || chunk.index < 0) return;
  const { index } = chunk;
  switch (chunk.type) {
    case 'text-delta':
      return { kind: 'text', index, text: textOf(chunk.text) };
    case 'reasoning-delta':
      return { kind: 'reasoning', index, text: textOf(chunk.text) };
    case 'tool-call-delta':
      return { kind: 'tool', index, ...toolFields(chunk.id, chunk.name) };
    case 'block-end': {
      const part = contentPart(chunk.block, index);
      if (part) return { kind: 'block', index, part };
      break;
    }
  }
}

export function streamParts(records) {
  const parts = new Map();
  for (const record of records ?? []) {
    const { index } = record;
    switch (record.type) {
      case 'chunk':
        applyStreamDelta(parts, streamDelta(record.chunk));
        break;
      case 'text-chunks':
      case 'reasoning-chunks':
        applyStreamDelta(parts, {
          index, kind: record.type === 'text-chunks' ? 'text' : 'reasoning', text: record.texts.join(''),
        });
        break;
      case 'tool-call-chunks':
        applyStreamDelta(parts, { index, kind: 'tool', ...toolFields(record.id, record.name) });
        break;
    }
  }
  return [...parts.values()].sort((a, b) => a.index - b.index);
}

export function historyEvent(event) {
  const { seq, surfaceOp, type, data, time } = event;
  const item = { seq, time };
  if (surfaceOp?.op === 'replace') item.replace = [surfaceOp.startSeq, surfaceOp.endSeq];
  const position = { ...item, turn: data?.turn, step: data?.step };
  switch (type) {
    case 'turn/start':
      return { ...position, running: true };
    case 'turn/end':
      return { ...position, running: false, outcome: data?.reason?.kind };
    case 'user/message': {
      if (data?.source?.kind !== 'user') break;
      const parts = partsOf(data);
      const text = visibleText(parts);
      if (!text) break;
      return { ...position, role: 'user', text, parts, requestId: data.source.rpcId };
    }
    case 'assistant/message': {
      const parts = partsOf(data);
      if (!parts.length) break;
      return { ...position, role: 'assistant', text: visibleText(parts), parts, interrupted: data.interrupted === true };
    }
    case 'assistant/attempt': {
      const parts = streamParts(data.stream);
      if (!parts.length) break;
      return { ...position, kind: 'attempt', parts, interrupted: true };
    }
    case 'tool/call':
      return { ...position, kind: 'tool', ...toolFields(data.callId, data.name), status: 'running' };
    case 'tool/result': {
      if (!data.message?.toolCallId) break;
      return { ...position, kind: 'tool', ...toolFields(data.message.toolCallId, ''), status: data.message.isError ? 'error' : 'done' };
    }
  }
  return item.replace ? item : undefined;
}

