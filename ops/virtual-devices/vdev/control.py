"""The lab's control plane: not part of the device. It is how the lab cuts the utility supply,
stops a fan or ages a battery: the physical world around the device. Bind it to localhost.

  GET  /health              ok
  GET  /state               registers as exposed, alarms, active faults, recent events
  GET  /manifest            the catalogue entry the device booted from
  GET  /power               what this device delivers downstream (the cable to the next device)
  POST /inject/<fault>      start a fault (list in /state → available_faults)
  POST /clear[/<fault>]     end one fault, or all
"""

import json
import logging
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

log = logging.getLogger('vdev.control')


def serve_control(device, host, port, token):

    class Handler(BaseHTTPRequestHandler):

        def log_message(self, *a):
            pass

        def reply(self, code, body):
            data = json.dumps(body, indent=2, default=str).encode()
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def authorised(self):
            if token and self.headers.get('X-Control-Token') != token:
                self.reply(401, {'error': 'X-Control-Token required'})
                return False
            return True

        def do_GET(self):
            if not self.authorised():
                return
            path = self.path.rstrip('/')
            if path == '/health':
                return self.reply(200, {'ok': True, 'device': device.name})
            if path == '/state':
                s = device.state()
                if device.modbus:
                    m = device.modbus.stats
                    s['modbus'] = {'requests': m['requests'], 'exceptions': m['exceptions'],
                                   'dropped': m['dropped'], 'connections': device.modbus.conns,
                                   'masters_seen': sorted(m['clients'])}
                if device.snmp:
                    m = device.snmp.stats
                    s['snmp'] = {'requests': m['requests'], 'dropped': m['dropped'],
                                 'bad_community': m['bad_community'], 'managers_seen': sorted(m['managers'])}
                return self.reply(200, s)
            if path == '/power':
                return self.reply(200, device.feed())
            if path == '/manifest':
                return self.reply(200, device.manifest)
            self.reply(404, {'error': 'not found'})

        def do_POST(self):
            if not self.authorised():
                return
            parts = [p for p in self.path.split('/') if p]
            if len(parts) == 2 and parts[0] == 'inject':
                try:
                    device.inject(parts[1])
                except KeyError:
                    return self.reply(400, {'error': f'unknown fault {parts[1]}',
                                            'available': list(device.manifest.get('faults', {}))})
                return self.reply(200, {'injected': parts[1]})
            if parts and parts[0] == 'clear' and len(parts) <= 2:
                device.clear(parts[1] if len(parts) == 2 else None)
                return self.reply(200, {'cleared': parts[1] if len(parts) == 2 else 'all'})
            self.reply(404, {'error': 'not found'})

    httpd = ThreadingHTTPServer((host, port), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    log.info('lab control on %s:%s', host, port)
    return httpd
