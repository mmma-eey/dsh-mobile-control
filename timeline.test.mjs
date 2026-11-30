import assert from 'node:assert/strict';
import test from 'node:test';
import { historyEvent, streamDelta, streamParts } from './timeline-events.mjs';
import { activeAttempt, applyStreamDelta, projectTranscript, visibleRecords } from './public/chat-model.js';

const event = (type, seq, data, time = seq * 1000) => ({ type, seq, time, data });
const durable = (...events) => events.map(historyEvent).filter(Boolean);

test('compacted snapshots and live deltas assemble the same ordered blocks', () => {
  const end = { type:'block-end', index:0, block:{ type:'reasoning', text:'推理\n已结束' } };
  const records = [
    { type:'reasoning-chunks', index:0, texts:['推理\n', '已结束'] },
    { type:'chunk', chunk:end },
    { type:'tool-call-chunks', index:1, name:'read', id:'call', args:['private'] },
    { type:'text-chunks', index:2, texts:['逐','字'] },
  ];
  const live = activeAttempt({ id:'a', turn:1, step:1, startedAfterSeq:0 });
  for (const chunk of [
    { type:'reasoning-delta', index:0, text:'推理\n' }, { type:'reasoning-delta', index:0, text:'已结束' }, end,
    { type:'tool-call-delta', index:1, name:'read', id:'call', argumentsDelta:'private' },
    { type:'tool-call-delta', index:1, id:'call', argumentsDelta:'private' },
    { type:'text-delta', index:2, text:'逐' }, { type:'text-delta', index:2, text:'字' },
  ]) applyStreamDelta(live.parts, streamDelta(chunk));
  assert.deepEqual(streamParts(records), [...live.parts.values()]);
  assert.doesNotMatch(JSON.stringify(streamParts(records)), /private/u);
  assert.equal(projectTranscript([], live, true)[0].members[0].streaming, false);
});

test('history combines tool request and result without forwarding raw tool payloads', () => {
  const records = durable(
    event('turn/start', 1, { turn:1 }),
    event('assistant/message', 2, { turn:1, step:1, message:{ content:[
      {type:'reasoning',text:'查找'}, {type:'tool-call',id:'call',name:'read',arguments:'secret'},
    ]}}),
    event('tool/call', 3, { turn:1,step:1,callId:'call',name:'read',arguments:'secret' }),
    event('tool/result', 4, { turn:1,step:1,message:{toolCallId:'call',isError:true,content:[{type:'text',text:'secret'}]},error:{reason:'secret'} }),
    event('assistant/message', 5, {turn:1,step:2,message:{content:[{type:'text',text:'完成。'}]}}),
    event('turn/end', 6, {turn:1,reason:{kind:'completed'}}),
  );
  assert.doesNotMatch(JSON.stringify(records), /secret/u);
  const [group, reply] = projectTranscript(records, null, false);
  assert.deepEqual(group.members.map(row=>row.kind), ['reasoning','tool']);
  assert.equal(group.members[1].status, 'error');
  assert.equal(group.members[1].endedAt-group.members[1].startedAt, 1000);
  assert.equal(reply.text,'完成。');
});

test('matching durable settlement does not duplicate the in-flight response', () => {
  const attempt = activeAttempt({id:'a',turn:2,step:1,startedAfterSeq:6,parts:[{index:0,kind:'text',text:'准备'}]});
  const records = durable(event('assistant/message',7,{turn:2,step:1,message:{content:[{type:'text',text:'就绪'}]}}));
  records[0].streamKey = 'live:a';
  const rows = projectTranscript(records,attempt,true);
  assert.equal(rows.length,1);
  assert.equal(rows[0].text,'就绪');
  assert.equal(rows[0].key,'live:a:0');
});

test('surface replacements remove outdated reply, and stopped tools do not look complete', () => {
  const records = durable(
    event('turn/start',1,{turn:1}),
    event('assistant/message',2,{turn:1,step:1,message:{content:[{type:'text',text:'过期'}]}}),
    {...event('assistant/message',3,{turn:1,step:1,message:{content:[{type:'text',text:'替换'}]}}),surfaceOp:{op:'replace',startSeq:2,endSeq:2}},
    event('tool/call',4,{turn:1,step:1,callId:'x',name:'read'}),
    event('turn/end',5,{turn:1,reason:{kind:'aborted'}}),
  );
  const rows=projectTranscript(visibleRecords(new Map(records.map(record=>[record.seq,record]))),null,false);
  assert.equal(rows[0].text,'替换');
  assert.equal(rows[1].members[0].status,'interrupted');
  assert.equal(rows[2].outcome,'aborted');
});

