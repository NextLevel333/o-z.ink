#!/usr/bin/env python3
"""Loopback-only static server for the extracted legacy-v1 parity snapshot.

Equivalent to `python3 -m http.server --bind 127.0.0.1 --directory DIR PORT` (same handler and
HTTP/1.0 protocol), but routine 1xx-3xx request lines are not logged. Startup information,
4xx/5xx responses, handler errors and exceptions are still written to stderr.
"""
import argparse
import functools
import http.server
import ipaddress
import os
import sys


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def log_request(self, code='-', size='-'):
        try:
            status = int(getattr(code, 'value', code))
        except (TypeError, ValueError):
            status = 0
        if status == 0 or status >= 400:
            super().log_request(code, size)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--directory', required=True)
    options = parser.parse_args()

    try:
        loopback = ipaddress.ip_address(options.bind).is_loopback
    except ValueError:
        loopback = False
    if not loopback:
        parser.error(f'refusing non-loopback bind address {options.bind!r} (IP literal required)')
    if not 1 <= options.port <= 65535:
        parser.error(f'invalid port {options.port}')
    directory = os.path.realpath(options.directory)
    if not os.path.isfile(os.path.join(directory, 'index.html')):
        parser.error(f'no index.html in {directory}')

    handler = functools.partial(QuietHandler, directory=directory)
    with http.server.ThreadingHTTPServer((options.bind, options.port), handler) as server:
        print(f'legacy-server: serving {directory} on http://{options.bind}:{options.port}/ '
              '(logging 4xx/5xx and errors only)', file=sys.stderr, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
