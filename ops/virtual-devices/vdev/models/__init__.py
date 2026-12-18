from .comms import SipGateway, TetraBaseStation
from .dc_ups import DcUps
from .power_chain import AcUps, AmfGenset, LtPanelMeter

BEHAVIOURS = {
    'dc_ups': DcUps,
    'amf_genset': AmfGenset,
    'lt_panel_meter': LtPanelMeter,
    'ac_ups': AcUps,
    'sip_gateway': SipGateway,
    'tetra_base_station': TetraBaseStation,
}


def behaviour_for(manifest, seed, now):
    name = manifest['model']['behaviour']
    if name not in BEHAVIOURS:
        raise SystemExit(f'No behaviour called {name!r} (known: {", ".join(BEHAVIOURS)})')
    return BEHAVIOURS[name](manifest, seed, now)
