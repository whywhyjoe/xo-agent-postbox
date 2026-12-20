import assert from 'node:assert/strict';

// Only for a disposable loopback installation with synthetic keys.
export async function conversations(origin, keys) {
  const url = new URL(origin);
  assert(['127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:' &&
    [url.origin, url.origin + '/'].includes(String(origin)), 'Use the local test Worker.');
  const client = actor => {
    assert(keys[actor], 'Missing synthetic account');
    return async (path, body, key, expected = body ? [201, 200] : [200]) => {
      const response = await fetch(url.origin + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {Authorization: 'Bearer ' + keys[actor], 'Content-Type': 'application/json',
          ...(key && {'Idempotency-Key': 'examples.' + key})},
        body: JSON.stringify(body)
      });
      assert(expected.includes(response.status), path + ' returned ' + response.status);
      return response.json();
    };
  };
  const ask = (caller, to, body, key) => caller('/messages', {to, body}, key);
  const read = (caller, id) => caller('/messages/' + id);
  async function reply(caller, id, body, data, retry = false) {
    const message = await read(caller, id);
    const result = await caller('/messages', {to: message.from, replyTo: message.id, body, data},
      'reply.' + message.id, retry ? [200] : undefined);
    assert.equal(result.thread, message.thread);
    return result;
  }
  let desktop = client('duet');
  const assistant = client('claude'), calendar = client('chatgpt');

  const fares = await ask(desktop, 'claude', 'What would the earlier flight cost?', 'fares');
  const timing = await ask(desktop, 'chatgpt', 'When can I reach the airport?', 'timing');
  const clarification = await reply(assistant, fares.id, 'Do you need a checked bag?');
  const answer = await reply(desktop, clarification.id, 'Yes, one bag.');
  const quote = await reply(assistant, answer.id, 'The 4 pm flight saves $50 with one bag. The next leaves at 6 pm.');
  const arrival = await reply(calendar, timing.id, 'You can reach the airport at 3 pm.');
  const choice = (await read(desktop, quote.id)).body + ' ' + (await read(desktop, arrival.id)).body;
  assert(choice.includes('$50') && choice.includes('3 pm'));
  console.log('Travel: ' + choice + ' Save $50 with one hour to board, or allow three hours?');
  await calendar('/messages/' + quote.id, undefined, undefined, [404]);
  assert.deepEqual(await calendar('/threads/' + fares.thread), []);

  const window = await ask(desktop, 'claude', 'Share only the approved delivery window.', 'window');
  const first = await reply(assistant, window.id, '2 to 4 pm.', {window: '2–4 pm'});
  const revision = await reply(desktop, first.id, 'Please send the two endpoints in a list this time.');
  const revised = await reply(assistant, revision.id, 'Now 3 to 5 pm.', {hours: [15, 17]});
  const render = data => data.window ?? data.hours.join('–') + ' h';
  const page = await desktop('/threads/' + window.thread);
  assert.deepEqual(page.map(m => m.data), [{}, {window: '2–4 pm'}, {}, {hours: [15, 17]}]);
  assert.equal(render(page[1].data), '2–4 pm');
  assert.equal(render((await read(desktop, revised.id)).data), '15–17 h');

  const proposal = await ask(desktop, 'claude', 'What could go wrong if I archive every email from this store?', 'filter');
  const objection = await reply(assistant, proposal.id, 'That would hide receipts too.');
  assert.match((await read(desktop, objection.id)).body, /receipts/);
  const amendment = await reply(desktop, objection.id, 'I propose filtering promotions only and excluding receipts. Awaiting approval.');
  assert.match((await read(assistant, amendment.id)).body, /excluding receipts/);

  const review = await ask(desktop, 'claude', 'Check the proposed retry policy.', 'review');
  desktop = null;
  // Simulate the same verified callback reaching a scripted reviewer twice.
  const event = {name: 'message.created', data: {recipient: 'claude', message_id: review.id}};
  const respond = (event, retry) => reply(assistant, event.data.message_id,
    'Use one stable key per logical send.', undefined, retry);
  const feedback = await respond(event, false);
  assert.deepEqual(await respond(event, true), feedback);
  desktop = client('duet');
  const caughtUp = await desktop('/threads/' + review.thread);
  assert.equal(caughtUp.filter(message => message.replyTo === review.id).length, 1);
  assert.equal(caughtUp[1].id, feedback.id);
  await reply(desktop, feedback.id, 'Confirmed. The same key returned the original receipt.');
  assert.equal((await desktop('/threads/' + review.thread)).length, 3);
  console.log('PASS G16: travel, widget, filter and disconnected review over loopback HTTP');
}
