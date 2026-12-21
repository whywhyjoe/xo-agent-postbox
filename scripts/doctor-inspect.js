// Operate on sanitized evidence. No network, profile access or mail operations.
import {accountId} from '../skills/postbox/scripts/profile.mjs';

const required = {send: ['body', 'key', 'to'], inbox: [], accounts: [], set_status: ['id', 'status']};
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);

export function catalogChecks(catalog, address, server = false) {
  const tools = Array.isArray(catalog) ? catalog : catalog?.tools;
  const groups = {sender: ['send'], inbox: ['inbox', 'accounts'], status: ['set_status']};
  return Object.fromEntries(Object.entries(groups).map(([group, names]) => {
    const failures = [], unknown = [], fixed = [];
    for (const name of names) {
      if (!Array.isArray(tools) || catalog?.nextCursor != null ||
          tools.some(t => !record(t) || typeof t.name !== 'string')) {
        unknown.push('catalog unavailable');
        break;
      }
      const matches = tools.filter(t => t?.name === name);
      if (!matches.length) {
        failures.push(name + ' missing');
        continue;
      }
      const schema = matches[0].inputSchema;
      if (matches.length !== 1 || !record(schema?.properties)) {
        unknown.push(name + ' schema unavailable');
        continue;
      }
      const fields = schema.properties;
      if (['allOf','anyOf','oneOf','if','not','$ref'].some(k => k in schema))
        unknown.push(name + ' conditional schema');
      const args = schema.required ?? [];
      if (!Array.isArray(args) || args.length !== required[name].length ||
          !required[name].every(k => args.includes(k))) failures.push(name + ' required arguments');
      for (const key of required[name]) {
        if (key !== 'to' && fields[key]?.type !== (key === 'id' ? 'integer' : 'string'))
          failures.push(name + '.' + key);
      }
      if (name === 'send' && fields.replyTo?.type !== 'integer') failures.push('send.replyTo');
      const routes = name === 'send' ? ['to', 'cc'] : name === 'inbox' ? ['from', 'to'] : [];
      for (const key of routes) {
        const label = name + '.' + key;
        const field = key === 'cc' ? fields.cc?.items : fields[key];
        if (key === 'cc' && record(fields.cc)) {
          const cc = fields.cc;
          if (['contains','prefixItems','allOf','anyOf','oneOf','not','if','$ref','unevaluatedItems'].some(k => k in cc))
            unknown.push(label + ' custom array constraints');
          if (cc.enum !== undefined || cc.const !== undefined) {
            const lists = cc.enum ?? [cc.const];
            if (!Array.isArray(lists) || !lists.some(v => Array.isArray(v) && v.length === 1 && v[0] === address))
              failures.push(label + ' excludes target');
            else (server ? failures : fixed).push(label + ' fixed array');
          }
        }
        if (!record(field) || (field.type !== 'string' && !(field.type === undefined && Array.isArray(field.enum))) ||
            (key === 'cc' && fields.cc.type !== 'array')) {
          failures.push(label + ' missing or wrong type');
          continue;
        }
        if (field.enum !== undefined) {
          if (!Array.isArray(field.enum) || !field.enum.includes(address)) failures.push(label + ' excludes target');
          else (server ? failures : fixed).push(label + ' fixed list');
        }
        if (field.const === address) (server ? failures : fixed).push(label + ' fixed value');
        if ((field.const !== undefined && field.const !== address) ||
            field.minLength > address.length || field.maxLength < address.length ||
            (key === 'cc' && (fields.cc.maxItems === 0 || fields.cc.minItems > 1)))
          failures.push(label + ' excludes target');
        // Never execute an arbitrary regular expression from a host export.
        if ((field.pattern && field.pattern !== accountId.source) ||
            ['allOf','oneOf','anyOf','not','$ref'].some(k => k in field)) unknown.push(label + ' custom constraints');
      }
    }
    const status = failures.length ? 'FAIL' : unknown.length ? 'UNKNOWN' : fixed.length ? 'WARN' : 'PASS';
    return [group, {status, detail: [...failures, ...unknown, ...fixed].join(', ') ||
      ({sender:'target, CC, replyTo and required arguments',inbox:'directory and address filters',
        status:'own status arguments'})[group]}];
  }));
}

export function targetCheck(directory, address, id) {
  const accounts = directory?.accounts ?? directory;
  if (!Array.isArray(accounts)) return {status:'UNKNOWN', detail:'directory unavailable'};
  const matches = accounts.filter(a => a?.address === address || a?.id === address);
  if (matches.length > 1) return {status:'FAIL', detail:'ambiguous address'};
  const actor = matches[0];
  if (!actor) return {status:'FAIL', detail:id && accounts.some(a => a?.id === id) ?
    'alias mismatch' : 'target not provisioned'};
  if (id && actor.id !== id) return {status:'FAIL', detail:'alias resolves to a different identity'};
  if (actor.enabled === false) return {status:'FAIL', detail:'target disabled'};
  if (actor.enabled !== true || !accountId.test(actor.id ?? ''))
    return {status:'UNKNOWN', detail:'target identity or enabled flag unavailable'};
  return {status:'PASS', detail:'target enabled'};
}

export function skillCheck(text) {
  if (typeof text !== 'string' || !text.trim()) return {status:'UNKNOWN', detail:'visible instructions unavailable'};
  if (/\b(?:only (?:four |4 )?(?:recipients|peers|addresses)|(?:recipients|addresses|peers) (?:are )?(?:limited|restricted) to|(?:send|route)(?: mail)? only to [a-z]+,|never (?:use|call) (?:the )?(?:accounts|directory)|use email instead)\b/i.test(text))
    return {status:'WARN', detail:'possible fixed recipient list or obsolete routing advice. Check the visible skill independently'};
  return /\b(?:accounts|directory)\b/i.test(text) && /\b(?:assigned|own)\b/i.test(text) && /\breplyTo\b/i.test(text) ?
    {status:'PASS', detail:'directory, identity and reply guidance found (text check only)'} :
    {status:'UNKNOWN', detail:'verify directory, identity and reply instructions manually'};
}

export function deliveryChecks(evidence) {
  const choices = {
    grant:['valid','expired','revoked'], subscription:['valid','expired'],
    callback:['accepted','retry','terminal','suppressed'], execution:['tested','failed']
  };
  return Object.fromEntries(Object.entries(choices).map(([name, values]) => {
    const v = evidence?.[name];
    if (v === 'unsupported') return [name, {status:'N/A', detail:'unsupported'}];
    if (!values.includes(v)) return [name, {status:'UNKNOWN', detail:'unverified'}];
    return [name, {status:v === values[0] ? 'PASS' : 'FAIL',
      detail:v === 'accepted' ? 'accepted (transport only)' : v}];
  }));
}

export function fixture(stale) {
  const route = stale ? {type:'string',enum:['chatgpt','claude','dot','duet']} : {type:'string',pattern:accountId.source};
  const tools = Object.entries(required).filter(([name]) => !(stale && name === 'accounts')).map(([name, keys]) => {
    const properties = Object.fromEntries(keys.map(k => [k, {type:k === 'id' ? 'integer' : 'string'}]));
    if (name === 'send') Object.assign(properties, {to:route,cc:{type:'array',items:route},replyTo:{type:'integer'}});
    if (name === 'inbox') Object.assign(properties, {from:route,to:route});
    return {name,inputSchema:{type:'object',properties,required:[...keys]}};
  });
  return {tools};
}
