"""Run:  pip install jsonschema && python validate_contract.py
Checks the contract file and every mock payload: schema validity, power balance,
unified feeder formula, tank/SoC/fuel dynamics, generator model, aging factor,
verdict consistency, visual-branch coverage, and registry<->schema field coverage."""
import json, glob, os, sys, math
from jsonschema import Draft202012Validator

HERE = os.path.dirname(os.path.abspath(__file__))
def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
def daylight(h): return smoothstep(5.5, 6.5, h) * (1 - smoothstep(17.5, 18.5, h))
def solar_clear(h): return 300.0 * max(0.0, math.sin(math.pi * (h - 6.0) / 12.0))

C = json.load(open(f'{HERE}/api_contract.json'))
S = C['schemas']['MicrogridState']
V = Draft202012Validator(S)
fails = []
def check(ok, msg):
    print(('  ok   ' if ok else '  FAIL ') + msg)
    if not ok: fails.append(msg)

for name, sch in C['schemas'].items():
    Draft202012Validator.check_schema(sch)
print('schemas are valid JSON Schema documents')

# registry fields must exist in schema
fields = set(S['properties'])
import re
used = set()
for r in C['asset_registry']:
    for tok in re.findall(r'[a-z_]+', r['driving_fields']):
        if tok in fields: used.add(tok)
        elif tok.endswith(('_kw', '_pct', '_pu', '_c', '_m', '_active', '_curtailed', '_restricted', '_fault', '_hours', '_soc')) and tok not in fields:
            check(False, f'registry references unknown field {tok}')
print(f'registry covers {len(used)} schema fields')

# EV/homes ceil table
for k, v in C['curtailment_steps']['ev_dimmed'].items(): assert v == math.ceil(float(k) * 6 - 1e-9)

# scenario start values needed for dynamics
START = {'heatwave': dict(tank=5.2, soc=0.82), 'blackout': dict(tank=4.2, soc=0.65), 'line_b_fault': dict(tank=5.0, soc=0.78), 'storm': dict(tank=2.65, soc=0.68)}
START_HOUR = {x['scenario_id']: x['parameters'].get('start_hour') for x in C['scenarios']}
ETA = 0.96; E = 1000.0
def feeders(bus, solar, bess, reroute):
    P = abs(bus - solar - bess); Sf = P / 0.95
    return (0.0, (Sf + 81) / 450) if reroute else (0.68 * Sf / 700, (0.32 * Sf + 81) / 450)

seen_branches = set()
for path in sorted(glob.glob(f'{HERE}/mocks/*.json')):
    o = json.load(open(path)); n = os.path.basename(path); print(n)
    errs = list(V.iter_errors(o)); check(not errs, 'schema-valid' + (f' ({errs[0].message})' if errs else ''))
    cons = o['water_pump_kw'] + o['ev_hub_kw'] + o['cold_storage_kw'] + o['clinic_telecom_kw'] + o['homes_kw'] + o['school_kw']
    bus = cons + (0 if o['gen_active'] else o['hospital_kw'])
    check(abs(bus - o['bus_demand_kw']) < 1e-6, f"bus_demand_kw {o['bus_demand_kw']} = consumers {bus}")
    sup = o['import_kw'] + o['solar_kw'] + o['bess_kw']
    check(abs(sup - o['bus_demand_kw']) < 1e-6, f'import+solar+bess = {sup:.1f}')
    check(abs(o['load_pu'] - round(o['import_kw'] / 950, 3)) < 1e-3, 'load_pu = import/950')
    check(abs(o['ev_hub_kw'] - o['ev_raw_kw'] * (1 - o['ev_throttle_pct'])) < 1e-6, 'ev_hub_kw = raw*(1-throttle)')
    check(o['cold_storage_kw'] == (60.0 if o['cold_storage_curtailed'] else 120.0), 'cold storage kW matches flag')
    lb, lc = feeders(o['bus_demand_kw'], o['solar_kw'], o['bess_kw'], o['line_b_fault'])
    check(abs(lb - o['line_b_pu']) < 6e-4 and abs(lc - o['line_c_pu']) < 6e-4, f'feeders B={lb:.3f} C={lc:.3f}')
    check(o['gen_active'] == o['outage_active'], 'generator model: gen_active == outage_active')
    check(o['gen_kw'] == (150.0 if o['gen_active'] else 0.0), 'gen_kw matches gen_active')
    check(abs(o['aging_factor'] - round(2 ** ((o['hotspot_c'] - 98) / 6), 2)) < 0.011, 'aging = 2^((hotspot-98)/6)')
    if o['outage_active']: check(o['import_kw'] == 0, 'import_kw = 0 while islanded')
    else: check(o['import_kw'] <= 1000, 'import within 1000 kW limit')
    if o['verdict'] == 'approved':
        check(o['hotspot_c'] <= 105 and o['tank_m'] >= o['tank_min_m'] and o['line_b_pu'] <= 1 and o['line_c_pu'] <= 1,
              'approved => hotspot<=105, tank>=min, feeders<=1.0')
    else:
        check(o['hotspot_c'] > 105 or o['line_b_pu'] > 1 or o['line_c_pu'] > 1 or o['tank_m'] < o['tank_min_m'], 'vetoed => at least one limit breached')
    s = START.get(o['scenario_id'])
    if s and o['timestamp_sim_min'] > 0:
        dt = o['timestamp_sim_min'] * 60
        tank = s['tank'] + (o['pump_pct'] * 0.10 - 0.04) / 25.0 * dt
        check(abs(tank - o['tank_m']) < 1e-3, f"tank {o['tank_m']} = {tank:.3f}")
        soc = s['soc'] - o['bess_kw'] * (o['timestamp_sim_min'] / 60) / (E * ETA)
        check(abs(soc - o['bess_soc']) < 1e-3, f"bess_soc {o['bess_soc']} = {soc:.3f}")
    if o['outage_active']:
        check(abs(o['gen_fuel_hours'] - (8.0 - o['timestamp_sim_min'] / 60)) < 1e-3, 'fuel burns 1 h per sim hour while active')
    # clock, storm and solar coupling (v2.2)
    check(0 <= o['sim_hour'] < 24, f"sim_hour {o['sim_hour']} in [0,24)")
    check(0 <= o['storm_intensity'] <= 1, 'storm_intensity in [0,1]')
    model = solar_clear(o['sim_hour']) * (1 - 0.9 * o['storm_intensity'])
    check(abs(model - o['solar_kw']) <= 3.0, f"solar_kw {o['solar_kw']} matches clock model {model:.1f}")
    sh = START_HOUR.get(o['scenario_id'])
    if sh is not None:
        want = (sh + o['timestamp_sim_min'] / 60) % 24
        check(abs(want - o['sim_hour']) < 0.01, f"sim_hour {o['sim_hour']} = start_hour {sh} + t/60 = {want:.3f}")
    if daylight(o['sim_hour']) < 0.05: seen_branches.add('night'); check(o['solar_kw'] == 0, 'night => solar_kw == 0')
    if o['storm_intensity'] >= 0.6: seen_branches.add('storm')
    # branch coverage for the 3D visuals
    if o['hotspot_c'] > 105: seen_branches.add('crimson_glow')
    if o['verdict'] == 'vetoed': seen_branches.add('veto_ring')
    if o['line_b_pu'] > 1: seen_branches.add('line_overload')
    if o['line_b_fault']: seen_branches.add('line_fault')
    if o['outage_active']: seen_branches.add('outage')
    if o['bess_kw'] < 0: seen_branches.add('bess_charge')
    if o['bess_kw'] > 0: seen_branches.add('bess_discharge')
    if o['ev_throttle_pct'] > 0: seen_branches.add('ev_dim')
want = {'crimson_glow', 'veto_ring', 'line_overload', 'line_fault', 'outage', 'bess_charge', 'bess_discharge', 'ev_dim', 'night', 'storm'}
print('visual branch coverage:', sorted(seen_branches))
check(want <= seen_branches, 'mocks exercise every visual branch (missing: %s)' % sorted(want - seen_branches))

# score ordering example (illustrative plans)
plans = {'X': (0.0, 60.0, 104.2), 'Y': (0.0, 25.0, 104.9), 'Z': (1.5, 0.0, 100.0)}
best = min(plans, key=lambda k: plans[k]); check(best == 'Y', 'rank_key picks plan Y (lowest battery use at ENS 0)')
for h_, lo, hi in [(3, 0, 0.001), (6, 0.45, 0.55), (12, 0.999, 1.0), (18, 0.45, 0.55), (21, 0, 0.001)]:
    check(lo <= daylight(h_) <= hi, f'daylight({h_}) = {daylight(h_):.3f}')
check({'Day/Night Cycle', 'Storm Weather Layer', 'River Level'} <= {t['visual_output'] for t in C['visual_thresholds']}, 'contract has day/night, storm and river rows')
# ---- v2.3: manager briefings and agent messages ----
from referencing import Registry, Resource
from jsonschema import Draft202012Validator as _V
_reg = Registry().with_resources([(sc['$id'], Resource.from_contents(sc)) for sc in C['schemas'].values() if '$id' in sc])
BV, AV = _V(C['schemas']['ManagerBriefing'], registry=_reg), _V(C['schemas']['AgentMessage'], registry=_reg)
codes = set(C['constants']['veto_codes'])
print('briefings')
def check_briefing(b, name):
    errs = list(BV.iter_errors(b)); check(not errs, f'{name}: schema-valid' + (f' ({errs[0].message})' if errs else ''))
    ids = {o['action_id']: o for o in b['options']}
    sel = b['decision']['selected_action_id']
    check(sel is None or (sel in ids and ids[sel]['verdict'] == 'approved'), f'{name}: selected plan is in options and approved by the guardrail')
    check(all(o['veto_code'] in codes for o in b['options'] if o['verdict'] == 'vetoed'), f'{name}: every veto code is in constants.veto_codes')
    check([x['n'] for x in b['steps']] == list(range(1, len(b['steps']) + 1)), f'{name}: steps numbered 1..n')
    check(not any('curtail' in x['text'].lower() and 'hospital' in x['text'].lower() and 'never' not in x['text'].lower() for x in b['steps']), f'{name}: Tier 1 never curtailed in any step')
    a = b['approval']; fb = a['fallback']
    check((a['status'] == 'not_required') == (not a['required']), f'{name}: approval.required matches status')
    check(a['deadline_real_s'] is not None if a['required'] else a['deadline_real_s'] is None, f'{name}: deadline present exactly when approval is required')
    check(fb['action_id'] is None or (fb['action_id'] in ids and ids[fb['action_id']]['verdict'] == 'approved'), f'{name}: fallback plan is approved by the guardrail')
    rej = {r['action_id'] for r in b['decision']['rejected']}
    check(rej == set(ids) - {sel}, f'{name}: every non-selected option has a stated reason')
for bf in sorted(glob.glob(f'{HERE}/mocks/briefings/briefing_*.json')): check_briefing(json.load(open(bf)), os.path.basename(bf))
msgs = json.load(open(f'{HERE}/mocks/briefings/agent_messages_sample.json'))
bad = [str(list(AV.iter_errors(m))[0].message) for m in msgs if list(AV.iter_errors(m))]
check(not bad, 'agent_messages_sample.json: every AgentMessage is schema-valid' + (f' ({bad[0]})' if bad else ''))
check(C['constants']['approval']['deadline_real_s'] >= C['constants']['approval']['deadline_real_s_range'][0], 'approval deadline within its allowed range')
# ---- v2.4: agent thinking trace ----
print('plan traces')
TV = _V(C['schemas']['PlanTrace'], registry=_reg)
for tf in sorted(glob.glob(f'{HERE}/mocks/plans/plan_trace_*.json')):
    t = json.load(open(tf)); nm = os.path.basename(tf)
    errs = list(TV.iter_errors(t)); check(not errs, f'{nm}: schema-valid' + (f' ({errs[0].message})' if errs else ''))
    check([x['n'] for x in t] == list(range(1, len(t) + 1)), f'{nm}: steps numbered 1..n')
    check(all(a['elapsed_ms'] <= b['elapsed_ms'] for a, b in zip(t, t[1:])), f'{nm}: elapsed_ms never goes backwards')
    check(t[0]['stage'] == 'detect' and t[-1]['stage'] in ('select', 'approval'), f'{nm}: starts at detect, ends at select or approval')
    check(len({x['stage'] for x in t}) == len(t), f'{nm}: each stage appears once')
    g = next(x for x in t if x['stage'] == 'guardrail')['counts']
    codes = sum(v for k, v in g.items() if k.startswith(('VETO_', 'REFUSED_')))
    check(g.get('vetoed', 0) == codes and set(k for k in g if k.startswith('VETO_')) <= set(C['constants']['veto_codes']), f'{nm}: guardrail veto counts add up and use known codes')
check('trace' in C['schemas']['PlanResponse']['required'], 'PlanResponse requires trace')
# ---- v2.5: endpoint schemas for /event, /scenarios/generate, /benchmark ----
print('endpoint schemas')
ER = _V(C['schemas']['EventRequest'], registry=_reg)
EResp = _V(C['schemas']['EventResponse'], registry=_reg)
SGR = _V(C['schemas']['ScenarioGenerateRequest'], registry=_reg)
SGResp = _V(C['schemas']['ScenarioGenerateResponse'], registry=_reg)
BR = _V(C['schemas']['BenchmarkRequest'], registry=_reg)
BRresp = _V(C['schemas']['BenchmarkResponse'], registry=_reg)

event_req_samples = [
    {'text': 'create a storm'},
    {'text': 'heatwave', 'event_id': None, 'confirmed': False},
    {'text': 'blackout', 'confirmed': True},
]
for s in event_req_samples:
    errs = list(ER.iter_errors(s)); check(not errs, f'EventRequest sample {s}: schema-valid')
event_resp_samples = [
    {'parsed_event_id': 'storm', 'modeled': True, 'requires_confirmation': True, 'message': 'Storm rolling in'},
    {'parsed_event_id': 'unmodeled', 'modeled': False, 'requires_confirmation': False, 'message': 'could not model',
     'refusal': True, 'refusal_code': 'REFUSED_OUT_OF_SCOPE', 'closest_supported': 'storm, heatwave'},
]
for s in event_resp_samples:
    errs = list(EResp.iter_errors(s)); check(not errs, f'EventResponse sample: schema-valid')
sgr_samples = [
    {'count': 5, 'boundary_bias': 0.85, 'seed': 42},
    {'count': 10},
]
for s in sgr_samples:
    errs = list(SGR.iter_errors(s)); check(not errs, f'ScenarioGenerateRequest sample {s}: schema-valid')
br_samples = [{'suite': 'v1_core_and_traps'}, {}]
for s in br_samples:
    errs = list(BR.iter_errors(s)); check(not errs, f'BenchmarkRequest sample {s}: schema-valid')
# BenchmarkResponse shape (results is array; structure checked by benchmark tests)
br_resp_sample = {
    'suite': 'v1_core_and_traps', 'passed': 8, 'total': 8,
    'unsafe_commands_executed': 0, 'mean_decision_ms': 64.7,
    'compute_ms_total': 517.6, 'results': []
}
errs = list(BRresp.iter_errors(br_resp_sample)); check(not errs, 'BenchmarkResponse sample: schema-valid')
print('\nRESULT:', 'ALL CHECKS PASSED' if not fails else f'{len(fails)} FAILED')
sys.exit(1 if fails else 0)