"""Tests for video.safe_fetch and its use in video.routes, against real local HTTP servers:
exactly the internal addresses that must be refused when no allowlist is set."""

import http.server
import threading

import pytest
import requests

from video import routes, safe_fetch
from video.safe_fetch import UnsafeAddress, is_public, public_only_session

# The routes' fake embedding and fixture video, so these tests do not run CLIP.
from test_routes import make_app, simple_sampling, three_scenes  # noqa: F401


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",  # loopback
        "10.1.2.3",  # private
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",  # link-local: cloud metadata
        "100.64.0.1",  # shared (carrier-grade NAT)
        "0.0.0.0",
        "224.0.0.1",  # multicast
        "::1",
        "fe80::1%eth0",
        "fd00::1",  # unique local
        "::ffff:127.0.0.1",  # IPv4-mapped
        "::ffff:169.254.169.254",
        "2002:7f00:1::",  # 6to4 around 127.0.0.1
    ],
)
def test_internal_addresses_are_not_public(address):
    assert not is_public(address)


@pytest.mark.parametrize("address", ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])
def test_public_addresses_are_public(address):
    assert is_public(address)


def serve(host, routes_by_path):
    """An HTTP server on host answering GET from {path: (status, headers, body)}."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            status, headers, body = routes_by_path.get(self.path, (404, {}, b""))
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer((host, 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://{host}:{server.server_port}"


@pytest.fixture
def local():
    """Two servers, on 127.0.0.1 and 127.0.0.2, filled in by each test."""
    first, second = {}, {}
    servers = [serve("127.0.0.1", first), serve("127.0.0.2", second)]
    yield (first, servers[0][1]), (second, servers[1][1])
    for server, _ in servers:
        server.shutdown()
        server.server_close()


def test_a_session_refuses_a_loopback_address(local):
    (paths, base), _ = local
    paths["/v"] = (200, {}, b"video")
    with public_only_session() as session, pytest.raises(UnsafeAddress):
        session.get(f"{base}/v")


def test_a_session_reaches_a_public_address(local, monkeypatch):
    (paths, base), _ = local
    paths["/v"] = (200, {}, b"video")
    monkeypatch.setattr(safe_fetch, "is_public", lambda address: True)
    with public_only_session() as session:
        assert session.get(f"{base}/v").content == b"video"


def test_a_session_ignores_proxy_settings(local, monkeypatch):
    # a proxy would be the connected address, hiding the real one
    (paths, base), _ = local
    paths["/v"] = (200, {}, b"video")
    monkeypatch.setenv("HTTP_PROXY", "http://8.8.8.8:3128")
    with public_only_session() as session, pytest.raises(UnsafeAddress):
        session.get(f"{base}/v", timeout=2)


class TestRoutes:
    def test_without_an_allowlist_an_internal_address_is_refused(self, local, three_scenes):
        (paths, base), _ = local
        paths["/v.avi"] = (200, {}, three_scenes)
        response = make_app().test_client().get("/v/frames", query_string={"url": f"{base}/v.avi"})
        assert response.status_code == 400
        assert "unsafe" in response.get_json()["message"]

    def test_without_an_allowlist_a_redirect_to_an_internal_address_is_refused(
        self, local, three_scenes, monkeypatch
    ):
        (first, first_base), (second, second_base) = local
        first["/v.avi"] = (302, {"Location": f"{second_base}/v.avi"}, b"")
        second["/v.avi"] = (200, {}, three_scenes)
        monkeypatch.setattr(safe_fetch, "is_public", lambda address: address == "127.0.0.1")
        response = make_app().test_client().get("/v/frames", query_string={"url": f"{first_base}/v.avi"})
        assert response.status_code == 400

    def test_a_listed_host_may_be_internal(self, local, three_scenes):
        (paths, base), _ = local
        paths["/v.avi"] = (200, {}, three_scenes)
        client = make_app(ALLOWED_HOSTNAMES={"127.0.0.1"}).test_client()
        response = client.get("/v/frames", query_string={"url": f"{base}/v.avi"})
        assert response.status_code == 200
        assert len(response.get_json()["frames"]) == 3

    def test_only_listed_hosts_skip_the_address_check(self, monkeypatch):
        with make_app(ALLOWED_HOSTNAMES={"videos.example"}).app_context():
            assert not isinstance(routes.http_session().get_adapter("http://x/"), safe_fetch._PublicOnlyAdapter)
        with make_app().app_context():
            assert isinstance(routes.http_session().get_adapter("http://x/"), safe_fetch._PublicOnlyAdapter)

