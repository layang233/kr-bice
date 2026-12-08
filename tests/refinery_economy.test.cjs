const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const base = process.argv[2] || path.resolve(__dirname, '..');
function locate(file) {
  for (const folder of ['', 'common/scripted_effects', 'common/on_actions', 'events']) {
    const candidate = path.join(base, folder, file);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw Error('Missing file: ' + file);
}
const resourceFile = locate('_resources_scripted_effects.txt');
const text = fs.readFileSync(resourceFile, 'utf8');
// Parse the generated Clausewitz effect, then execute its arithmetic/conditions.
// This checks the actual script rather than a second priority implementation.
function parse(text) {
  const tokens = text.replace(/"(?:\\.|[^"\\])*"|#[^\n]*/g, s => s[0] === '#' ? '' : '"string"')
    .match(/>=|<=|!=|[{}=<>]|[^\s{}=<>]+/g) || [];
  let pos = 0;
  function block(nested) {
    const entries = [];
    while (pos < tokens.length && tokens[pos] !== '}') {
      const key = tokens[pos++];
      if (!['=', '>', '<', '>=', '<=', '!='].includes(tokens[pos])) {
        entries.push({key, op: null, value: null});
        continue;
      }
      const op = tokens[pos++];
      assert.ok(['=', '>', '<', '>=', '<=', '!='].includes(op), 'Invalid operator after ' + key);
      const value = tokens[pos++] === '{' ? block(true) : tokens[pos-1];
      entries.push({key, op, value});
    }
    if (nested) assert.equal(tokens[pos++], '}', 'Unclosed block');
    return entries;
  }
  const result = block(false);
  assert.equal(pos, tokens.length, 'Unexpected closing brace');
  return result;
}
const effects = parse(text);
const helper = effects.find(e => e.key === 'ki_distribute_energy_by_priority').value;
function run(entries, vars) {
  const read = value => {
    if (Number.isFinite(Number(value))) return Number(value);
    const [rawKey, fallback] = value.split('?');
    const key = rawKey.replace('@var:resource', '@' + vars.resource);
    if (Object.hasOwn(vars,key)) return vars[key];
    if (fallback !== undefined) return Number(fallback);
    throw Error('Undefined variable: ' + key);
  };
  for (const e of entries) {
    const first = Array.isArray(e.value) ? e.value[0] : null;
    const keyOf = key => key.replace('@var:resource', '@' + vars.resource);
    if (e.key === 'if') {
      const limits = e.value.find(x => x.key === 'limit').value;
      if (limits.every(l => {
        assert.equal(l.key, 'check_variable');
        const c = l.value[0], a = read(c.key), b = read(c.value);
        return c.op === '=' ? a === b : c.op === '>' ? a > b : assert.fail(c.op);
      })) run(e.value.filter(x => x.key !== 'limit'), vars);
    } else if (e.key === 'clear_variable') vars[keyOf(e.value)] = 0;
    else if (e.key === 'add_to_variable') vars[keyOf(first.key)] = read(first.key) + read(first.value);
    else if (e.key === 'set_temp_variable' || e.key === 'set_variable') vars[keyOf(first.key)] = read(first.value);
    else if (e.key === 'add_to_temp_variable') vars[first.key] = read(first.key) + read(first.value);
    else if (e.key === 'subtract_from_temp_variable') vars[first.key] = read(first.key) - read(first.value);
    else if (e.key === 'divide_temp_variable') {
      assert.notEqual(read(first.value), 0, 'Division by zero');
      vars[first.key] = read(first.key) / read(first.value);
    } else if ((e.key === 'clamp_temp_variable' || e.key === 'clamp_variable')) {
      const args = Object.fromEntries(e.value.map(v => [v.key, v.value]));
      vars[keyOf(args.var)] = Math.min(args.max === undefined ? Infinity : read(args.max), Math.max(args.min === undefined ? -Infinity : read(args.min), read(args.var)));
    } else assert.fail('Unsupported effect: ' + e.key);
  }
}
const categories = ['civilian', 'military', 'naval', 'conversion'];
function allocate(costs, priorities, supply) {
  const vars = { energy_available: supply };
  categories.forEach((c, i) => {
    vars['energy_cost@energy_' + c] = costs[i];
    vars['energy_' + c] = priorities[i];
  });
  run(helper, vars);
  return categories.map(c => vars['lack_of_energy@energy_' + c]);
}
const near = (a, b) => assert.ok(Math.abs(a-b) < 1e-8, `${a} != ${b}`);
assert.deepEqual(allocate([50, 30, 10, 10], [2,2,2,3], 10), [-1,-1,-1,0]);
allocate([50,30,10,10], [2,2,2,2], 50).forEach(x => near(x, -0.5));
assert.deepEqual(allocate([0,0,0,10], [3,3,3,1], 10), [0,0,0,0]);
assert.deepEqual(allocate([50,30,10,10], [3,2,1,3], 0), [-1,-1,-1,-1]);
assert.deepEqual(allocate([50,30,10,10], [3,2,1,3], 100), [0,0,0,0]);
let seed = 123456;
function random(n) { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return seed % n; }
for (let i=0;i<1000;i++) {
  const costs = categories.map(() => random(101));
  const priorities = categories.map(() => random(3)+1);
  const supply = random(450);
  const penalties = allocate(costs, priorities, supply);
  const more = allocate(costs, priorities, supply+1);
  near(costs.reduce((a,c,j) => a+c*(1+penalties[j]), 0), Math.min(supply, costs.reduce((a,b)=>a+b,0)));
  penalties.forEach((p,j) => {
    assert.ok(p >= -1 && p <= 0);
    assert.ok(more[j] + 1e-8 >= p, 'More supply must not worsen a shortage');
    categories.forEach((_,k) => {
      if (!costs[j] || !costs[k]) return;
      if (priorities[j] === priorities[k]) near(p,penalties[k]);
      if (priorities[j] > priorities[k] && p < -1e-8) near(penalties[k],-1);
    });
  });
}
for (const file of ['zz_ki_refinery_economy.txt','zz_ki_bice_resource_init.txt','zz_ki_bice_ai_weekly.txt','zz_ki_refinery_events.txt']) parse(fs.readFileSync(locate(file),'utf8'));
const seen = new Set();
for (const e of effects) {
  if (e.key.startsWith('@')) continue;
  assert.ok(!seen.has(e.key), 'Duplicate effect: ' + e.key);
  seen.add(e.key);
}
for (const k of ['steel','aluminium','fuel','rubber']) {
  const recipe = text.slice(text.indexOf(`set_${k}_recipe = {`));
  assert.ok(recipe.indexOf(`clear_temp_array = conversion_@${k}`) < recipe.indexOf('add_to_temp_array'));
}
console.log('PASS: changed scripts parse, resource effects are unique, recipes reset safely.');
console.log('PASS: actual priority script passed 5 boundary scenarios and 1000 conservation/fairness/priority cases.');

// Undefined zero-capacity variables must be legal in all four UI clamps.
for (const kind of ['steel','aluminium','fuel','rubber']) {
  const effect = effects.find(e => e.key === 'ui_' + kind + '_refinery_adjust_click');
  const clamps = effect.value.filter(e => e.key === 'clamp_variable');
  assert.equal(clamps.length,1);
  for (const capacity of [undefined,0,5]) {
    for (const assigned of [-1,0,1,10]) {
      const vars = { ['ROOT.num_refinery_assigned@'+kind]: assigned };
      if (capacity !== undefined) vars['ROOT.num_refinery@'+kind] = capacity;
      run(clamps,vars);
      assert.equal(vars['ROOT.num_refinery_assigned@'+kind],Math.min(capacity || 0,Math.max(0,assigned)));
    }
  }
}
const energy = effects.find(e => e.key === 'update_energy_daily').value;
const capIndex = energy.findIndex(e => e.key === 'clamp_temp_variable' && e.value.some(v => v.key === 'var' && v.value === 'max_input'));
assert.ok(capIndex >= 0);
const inputCap = energy.find(e => e.key === 'clamp_variable' && e.value.some(v => v.key === 'var' && v.value === 'energy_input@coal'));
assert.ok(energy.indexOf(inputCap) > capIndex);
for (const available of [-5,0,3,20]) {
  const vars = {max_input:available,'energy_input@coal':10};
  run([energy[capIndex],inputCap],vars);
  assert.equal(vars.max_input,Math.max(0,available));
  assert.equal(vars['energy_input@coal'],Math.min(10,Math.max(0,available)));
}
const traits = parse(fs.readFileSync(path.join(base,'common/country_leader/zz_ki_refinery_traits.txt'),'utf8'));
const refinery = traits.find(e => e.key === 'leader_traits').value.find(e => e.key === 'refinery_concern');
for (const key of ['production_speed_synthetic_refinery_factor','production_speed_synthetic_rubber_refinery_factor']) {
  assert.equal(refinery.value.find(e => e.key === key).value,'0.05');
}
console.log('PASS: missing/zero refinery caps, negative coal availability and refinery trait regressions.');

for (const kind of ['steel','aluminium','fuel','rubber']) {
  const ui = effects.find(e => e.key === 'ui_assign_'+kind+'_refinery');
  const clamps = ui.value.filter(e => e.key === 'clamp_variable');
  for (const capacity of [undefined,0,5]) {
    const vars = { ['ROOT.num_refinery_assigned@'+kind]:10 };
    if (capacity !== undefined) vars['ROOT.num_refinery@'+kind]=capacity;
    run(clamps,vars);
    assert.equal(vars['ROOT.num_refinery_assigned@'+kind],capacity || 0);
  }
  const conversion=effects.find(e => e.key === 'update_'+kind+'_conversion');
  const loop=conversion.value.find(e => e.key === 'for_each_loop').value;
  const apply=loop.find(e => e.key === 'if');
  const clamp=loop.find(e => e.key === 'clamp_variable');
  assert.ok(loop.indexOf(clamp)<loop.findIndex(e => e.key === 'set_temp_variable'),'Assignment must precede capacity calculation');
  const clear=loop.find(e => e.key === 'clear_variable' && e.value === 'energy_cost_@var:resource');
  assert.ok(clear,'Zero-capacity path must clear old demand');
  for (const [capacity,assigned,target,want] of [[10,0,10000,10],[4,9,0,4],[0,5,0,0]]) {
    const vars={resource:kind,['num_refinery@'+kind]:capacity,['num_refinery_assigned@'+kind]:assigned,['num_refinery_target@'+kind]:target,['energy_cost_@'+kind]:50};
    run([apply,clamp,clear],vars);
    assert.equal(vars['num_refinery_assigned@'+kind],want);
    assert.equal(vars['energy_cost_@'+kind],0);
  }
}
const total=effects.find(e => e.key === 'ki_update_refinery_energy_total').value;
for(const demand of [{}, {steel:10}, {steel:10,aluminium:20,fuel:30,rubber:40}]) {
 const vars={'energy_cost@energy_conversion':999};
 for(const [kind,cost] of Object.entries(demand))vars['energy_cost_@'+kind]=cost;
 run(total,vars);
 assert.equal(vars['energy_cost@energy_conversion'],Object.values(demand).reduce((a,b)=>a+b,0));
}
console.log('PASS: direct UI assignment, immediate auto assignment, capacity loss and stale energy totals.');
