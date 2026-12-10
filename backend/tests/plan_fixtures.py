"""Synthetic PlanResponse-like dicts for tests and for the briefing mocks (only the fields the briefing reads)."""
def P(bess=0.0, ev=0.0, cold=False, pump=1.0, homes=0.0, school=0.0, reroute=False):
    return dict(bess_kw=bess, ev_throttle_pct=ev, cold_storage_curtailed=cold, pump_pct=pump, homes_curtail_pct=homes,
                school_curtail_pct=school, reroute_to_line_c=reroute)
def R(hot, b, c, tank, ens, v=1.0):
    return dict(peak_hotspot_c=hot, max_line_b_pu=b, max_line_c_pu=c, min_voltage_pu=v, min_tank_m=tank, energy_not_served_kwh=ens)
def tile(aid, label, params, worst, verdict="approved", veto=None):
    return dict(action_id=aid, label=label, parameters=params, nominal_result=worst, worst_case_result=worst,
                verdict=verdict, veto_reason=veto, score=0.0)
def heatwave_plan():
    t = [tile("plan_A", "Do nothing", P(), R(108.9, .99, .90, 6.9, 0.0), "vetoed", "VETO_HOTSPOT: hotspot 108.9 > 105"),
         tile("plan_B", "Small battery + light EV trim", P(80, .10), R(106.8, 1.02, .93, 6.9, 11.5), "vetoed", "VETO_HOTSPOT: hotspot 106.8 > 105"),
         tile("plan_C", "Battery 150 kW + EV 35%", P(150, .35), R(103.1, .95, .85, 6.9, 40.3)),
         tile("plan_D", "Battery 240 kW + EV 35%", P(240, .35), R(102.0, .92, .83, 6.9, 40.3)),
         tile("plan_E", "Battery 240 kW + EV 20%", P(240, .20), R(104.2, .96, .86, 6.9, 23.0)),
         tile("plan_F", "EV 60% only", P(0, .60), R(104.9, .98, .88, 6.9, 69.0)),
         tile("plan_G", "Battery 240 kW + EV 10%", P(240, .10), R(105.3, 1.0, .89, 6.9, 11.5), "vetoed", "VETO_HOTSPOT: hotspot 105.3 > 105"),
         tile("LIVE", "Selected plan applied", P(240, .20), R(104.2, .96, .86, 6.9, 23.0))]
    return {"replay_id": "rep_8f92a1", "selected_action_id": "plan_E", "tiles": t}
def blackout_plan():
    full = dict(clinic=80, homes=300, school=60, pump=35, ev=460, cold=120)
    def isl(params):                                   # islanded supply model: solar 110 + battery
        served = full["clinic"] + full["homes"] * (1 - params["homes_curtail_pct"]) + full["school"] * (1 - params["school_curtail_pct"]) \
                 + full["pump"] * params["pump_pct"] + full["ev"] * (1 - params["ev_throttle_pct"]) + full["cold"] * (0.5 if params["cold_storage_curtailed"] else 1)
        supply = 110 + params["bess_kw"]; short = max(0.0, served - supply)
        ens = (sum(full.values()) - served + short) * 0.25
        return served, supply, short, round(ens, 1)
    specs = [("plan_A", "Do nothing", P()), ("plan_B", "Battery 400 kW, no shedding", P(400)),
             ("plan_C", "Battery 394 kW + shed Tier 3 + Tier 2 50%", P(394, .6, True, 0.0, .5, .5)),
             ("plan_D", "Battery 394 kW + shed Tier 3 only", P(394, .6, True, 0.0)),
             ("plan_E", "Battery 394 kW + homes 25%", P(394, .6, True, 0.0, .25, .5)),
             ("plan_F", "Battery 300 kW + full shed, pump on", P(300, .6, True, 1.0, .5, .5)),
             ("plan_G", "Battery 394 kW + pump 50%", P(394, .6, True, .5, .5, .5))]
    tiles = []
    for aid, label, p in specs:
        served, supply, short, ens = isl(p)
        ok = short <= 0.5
        tiles.append(tile(aid, label, p, R(76.0, .52, .56, 2.76 if p["pump_pct"] == 0 else 4.2, ens),
                          "approved" if ok else "vetoed", None if ok else f"VETO_SUPPLY_SHORTFALL: islanded supply {supply:.0f} kW < demand {served:.0f} kW"))
    sel = next(t for t in tiles if t["action_id"] == "plan_C")
    tiles.append(dict(sel, action_id="LIVE", label="Selected plan applied"))
    return {"replay_id": "rep_b1a2c3", "selected_action_id": "plan_C", "tiles": tiles}
