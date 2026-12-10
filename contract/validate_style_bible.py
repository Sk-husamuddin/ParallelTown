"""Run:  python validate_style_bible.py   (from the contract/ folder; reads ../assets/style_bible.json)
Checks style_bible.json against api_contract.json."""
import json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
C = json.load(open(f'{HERE}/api_contract.json'))
B = json.load(open(f'{HERE}/../assets/style_bible.json'))
fails = []
def check(ok, msg):
    print(('  ok   ' if ok else '  FAIL ') + msg)
    if not ok: fails.append(msg)
HEX = re.compile(r'^#[0-9A-F]{6}$')
def lin(c): c /= 255; return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
def lum(h): r, g, b = [int(h[i:i + 2], 16) for i in (1, 3, 5)]; return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
def ratio(a, b): x, y = sorted([lum(a), lum(b)], reverse=True); return (x + 0.05) / (y + 0.05)

# 1. names match the frozen registry exactly
reg = {}
for r in C['asset_registry']: reg.setdefault(r['asset_id'], set()).add(r['sub_mesh'].strip())
names_ok = True
for aid, a in B['assets'].items():
    key = aid.split('_', 1)[1]
    if set(a['sub_meshes']) != reg.get(key): names_ok = False; print('   mismatch', aid, set(a['sub_meshes']) ^ reg.get(key, set()))
check(names_ok and len(B['assets']) == 14, 'all 14 assets and every sub-mesh name match the contract registry exactly')
check(all(os.path.basename(a['reference_tile']) == f'{aid}.png' for aid, a in B['assets'].items()), 'reference tile paths follow NN_asset.png')

# 2. state-driven sub-meshes point at real contract rows
rows = {t['visual_output'] for t in C['visual_thresholds']}
bad = []
for aid, a in B['assets'].items():
    for n, sm in a['sub_meshes'].items():
        if sm.get('state_driven'):
            d = sm['driven_by']
            if d != 'asset_registry' and not any(r in d for r in rows): bad.append((n, d))
check(not bad, 'every state_driven sub-mesh references a real contract threshold row or the registry' + (f' {bad}' if bad else ''))

# 3. reserved signal colours never used as decoration
reserved = set(B['state_driven_visuals']['reserved_signal_colours'])
for t in C['visual_thresholds']:
    reserved |= set(re.findall(r'#[0-9A-F]{6}', t['hex_colors'])) - {'#29B6F6', '#1E293B', '#102A43', '#FFF8E1', '#1F8FBF', '#8D6E63', '#9FB3C8', '#5B6B7A', '#E3F2FD', '#1A222C'}
bad = []
def walk(o, path=''):
    if isinstance(o, dict):
        for k, v in o.items():
            if k == 'hex_source': continue
            walk(v, f'{path}/{k}')
    elif isinstance(o, list):
        for i, v in enumerate(o): walk(v, f'{path}[{i}]')
    elif isinstance(o, str) and HEX.match(o) and o in reserved and 'state_driven_visuals' not in path: bad.append((path, o))
walk({k: v for k, v in B.items() if k != 'state_driven_visuals'})
check(not bad, 'no reserved signal colour is used as decoration' + (f' {bad}' if bad else ''))

# 4. all hex valid
allhex = []
def collect(o):
    if isinstance(o, dict): [collect(v) for v in o.values()]
    elif isinstance(o, list): [collect(v) for v in o]
    elif isinstance(o, str) and o.startswith('#') and len(o) == 7: allhex.append(o)
collect(B)
check(all(HEX.match(h) for h in allhex), f'{len(allhex)} hex values are valid uppercase #RRGGBB')

# 5. light budget
for th, d in B['themes'].items():
    rig = d['lighting_rig']
    check(set(rig) == {'directional_key', 'hemisphere_fill'}, f'{th}: exactly 1 directional + 1 hemisphere light')
    check(rig['directional_key']['cast_shadow'] is False, f'{th}: no real-time shadows')

# 6. signal colours readable on both scene backgrounds (WCAG graphics 3:1)
sig = ['#00E5FF', '#FF6200', '#FF1744', '#FFB300', '#FF9100', '#00E676']
for th, d in B['themes'].items():
    worst = min(ratio(c, d['scene_background']) for c in sig)
    check(worst >= 3.0, f"{th}: weakest signal colour contrast on {d['scene_background']} = {worst:.2f}:1 (needs >= 3)")

# 7. camera is true isometric
import math
p = B['camera_and_viewport']['shared_preset']['position']
elev = math.degrees(math.atan2(p[1], math.hypot(p[0], p[2]))); az = math.degrees(math.atan2(p[0], p[2]))
check(abs(elev - 35.264) < 0.05 and abs(az + 45) < 0.05, f'camera elevation {elev:.3f} / azimuth {az:.2f}')

# 8. layout: no footprint overlaps, inside slab, conduits avoid buildings
L = B['spatial_layout']; pl = L['placements']
box = lambda x, z, w, d: (x - w / 2, x + w / 2, z - d / 2, z + d / 2)
ids = [k for k in pl if k != '01_terrain_slab' and 'inside' not in pl[k]]
ov = []
for i in range(len(ids)):
    for j in range(i + 1, len(ids)):
        a = box(pl[ids[i]]['position'][0], pl[ids[i]]['position'][2], *pl[ids[i]]['footprint_xz'])
        b = box(pl[ids[j]]['position'][0], pl[ids[j]]['position'][2], *pl[ids[j]]['footprint_xz'])
        if min(a[1], b[1]) - max(a[0], b[0]) > 0 and min(a[3], b[3]) - max(a[2], b[2]) > 0: ov.append((ids[i], ids[j]))
check(not ov, 'no building footprints overlap' + (f' {ov}' if ov else ''))
bz = L['slab_bounds']['build_zone_x']
out = [k for k in ids if (box(pl[k]['position'][0], pl[k]['position'][2], *pl[k]['footprint_xz'])[0] < bz[0] or box(pl[k]['position'][0], pl[k]['position'][2], *pl[k]['footprint_xz'])[1] > bz[1]) and k not in L['allow_outside_build_zone']]
check(not out, 'all buildings inside the build zone (except the river-side pump house)' + (f' {out}' if out else ''))
hits = []
for name, c in L['conduit_routing'].items():
    if not isinstance(c, dict) or 'waypoints' not in c: continue
    w = c['waypoints']
    for (x1, _, z1), (x2, _, z2) in zip(w, w[1:]):
        for t in [i / 100 for i in range(101)]:
            x, z = x1 + (x2 - x1) * t, z1 + (z2 - z1) * t
            for k in ids:
                bb = box(pl[k]['position'][0], pl[k]['position'][2], *pl[k]['footprint_xz'])
                if bb[0] + 1e-6 < x < bb[1] - 1e-6 and bb[2] + 1e-6 < z < bb[3] - 1e-6 and k not in c['allowed_inside']: hits.append((name, k))
check(not hits, 'conduits only pass through buildings they serve' + (f' {sorted(set(hits))}' if hits else ''))

# 9. night glow only on existing sub-meshes; Tier 1 flagged
tier1 = {'hospital_building', 'helipad_pad', 'clinic_telecom_tower', 'diesel_gen_housing', 'gen_status_beacon'}
flagged = {n for a in B['assets'].values() for n, s in a['sub_meshes'].items() if s.get('tier1')}
check(flagged == tier1, 'Tier 1 sub-meshes flagged (stay lit during outage)')
check(B['storm_weather']['needs_new_assets'] is False, 'storm needs no new assets')
print('\nRESULT:', 'ALL CHECKS PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
