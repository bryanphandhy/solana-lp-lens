#!/usr/bin/env python3
"""
Zero-dependency Headless Chromium Screenshot Generator for SolanaLP Lens v2.0
(CoinGecko Moon Design System — captures 2 Moon Night Dark + 2 Moon Light Mode shots).
"""
import base64
import functools
import http.server
import json
import secrets
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
OUT_DIR = ROOT / "docs" / "screenshots"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def find_chrome():
    for cand in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        p = shutil.which(cand)
        if p:
            return p
    for win_p in (
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ):
        if Path(win_p).exists():
            return win_p
    raise RuntimeError("No Chrome/Chromium binary found")


class MiniCDP:
    def __init__(self, ws_url, timeout=25.0):
        rest = ws_url.split("://", 1)[1]
        hp, path = rest.split("/", 1)
        host, port = hp.split(":", 1)
        self.sock = socket.create_connection((host, int(port)), timeout=timeout)
        self.sock.settimeout(timeout)
        key = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
        req = (
            f"GET /{path} HTTP/1.1\r\nHost: {hp}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            buf += self.sock.recv(4096)
        self._buf = buf.split(b"\r\n\r\n", 1)[1]
        self._id = 1

    def _rx(self, n):
        while len(self._buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("EOF")
            self._buf += chunk
        out, self._buf = self._buf[:n], self._buf[n:]
        return out

    def _send_text(self, s):
        data = s.encode("utf-8")
        mask = secrets.token_bytes(4)
        hdr = bytearray([0x81])
        ln = len(data)
        if ln < 126:
            hdr.append(0x80 | ln)
        elif ln < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", ln))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", ln))
        hdr.extend(mask)
        self.sock.sendall(bytes(hdr) + bytes(b ^ mask[i & 3] for i, b in enumerate(data)))

    def send(self, method, params=None):
        cid = self._id
        self._id += 1
        self._send_text(json.dumps({"id": cid, "method": method, "params": params or {}}))
        while True:
            b0, b1 = self._rx(2)
            op = b0 & 0x0F
            ln = b1 & 0x7F
            if ln == 126:
                ln = struct.unpack("!H", self._rx(2))[0]
            elif ln == 127:
                ln = struct.unpack("!Q", self._rx(8))[0]
            mask = self._rx(4) if (b1 & 0x80) else b""
            payload = self._rx(ln)
            if mask:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if op == 1:
                msg = json.loads(payload.decode("utf-8", "replace"))
                if msg.get("id") == cid:
                    return msg

    def eval(self, expr):
        r = self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True})
        return r.get("result", {}).get("result", {}).get("value")

    def snap(self, path):
        r = self.send("Page.captureScreenshot", {"format": "png"})
        Path(path).write_bytes(base64.b64decode(r["result"]["data"]))

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    port = free_port()

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(QuietHandler, directory=str(DIST_DIR)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    cdp_port = free_port()
    tmp = tempfile.mkdtemp(prefix="slp_shots_")
    proc = subprocess.Popen(
        [
            find_chrome(), "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
            f"--remote-debugging-port={cdp_port}", f"--user-data-dir={tmp}", "--window-size=1280,820", "about:blank",
        ],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        ws = None
        for _ in range(60):
            try:
                items = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json/list", timeout=2).read())
                ws = next((x["webSocketDebuggerUrl"] for x in items if x.get("type") == "page" and x.get("webSocketDebuggerUrl")), None)
                if ws:
                    break
            except Exception:
                pass
            time.sleep(0.25)
        if not ws:
            raise RuntimeError("CDP ws not ready")
        cdp = MiniCDP(ws)
        cdp.send("Page.enable")
        cdp.send("Runtime.enable")
        cdp.send("Emulation.setDeviceMetricsOverride", {"width": 1280, "height": 820, "deviceScaleFactor": 1, "mobile": False})
        cdp.send("Page.navigate", {"url": f"http://127.0.0.1:{port}/"})

        # App defaults to CoinGecko Moon Light Mode; toggle to Moon Night Dark for Shots 2 & 3
        for _ in range(35):
            if cdp.eval("document.querySelectorAll('#frontierTableWrap tbody tr').length >= 7"):
                break
            time.sleep(0.8)
        time.sleep(1.5)
        cdp.eval("document.getElementById('btnThemeToggle')?.click()")
        time.sleep(0.4)
        cdp.eval("window.scrollTo(0, 520)")
        time.sleep(0.4)
        cdp.snap(OUT_DIR / "02_range_frontier_rebalance.png")
        cdp.eval("window.scrollTo(0, 0)")

        # Shot 3 (Moon Night Dark): Live Solana Wallet Exit-Liquidity Audit
        cdp.eval("document.querySelector('.nav-tabs button[data-tab=\"wallet\"]').click()")
        time.sleep(0.5)
        cdp.eval("document.getElementById('btnAuditLiveTrader').click()")
        for _ in range(25):
            if cdp.eval("document.querySelectorAll('#walletKpis .card').length >= 6"):
                break
            time.sleep(0.8)
        time.sleep(0.6)
        cdp.snap(OUT_DIR / "03_wallet_exit_liquidity_audit.png")

        # Switch back to default CoinGecko Moon Light Mode for Shots 1 & 4!
        cdp.eval("document.getElementById('btnThemeToggle')?.click()")
        time.sleep(0.4)

        # Shot 4 (Moon Light Mode): Live xStocks Multi-Issuer Arbitrage & Funding Monitor
        cdp.eval("document.querySelector('.nav-tabs button[data-tab=\"macro\"]').click()")
        for _ in range(30):
            if cdp.eval("document.querySelectorAll('#xStocksArbWrap tbody tr').length >= 3 && document.querySelectorAll('#fundingTableWrap tbody tr').length >= 5"):
                break
            time.sleep(0.9)
        time.sleep(0.6)
        cdp.snap(OUT_DIR / "04_xstocks_arb_funding.png")

        # Shot 1 (Moon Light Mode): MELANIA 180d Survivorship-Free Crash Backtest
        cdp.eval("document.querySelector('.nav-tabs button[data-tab=\"discover\"]').click()")
        time.sleep(2.5)
        cdp.eval("document.querySelector('#stressPresetsGrid .stress-card[data-stress-addr=\"9DiruRpjnAnzhn6ts5HGLouHtJrT1JGsPbXNYCrFz2ad\"]')?.click()")
        for _ in range(25):
            st = cdp.eval("document.getElementById('activePoolTitle')?.textContent || ''")
            kp = cdp.eval("document.getElementById('plannerKpis')?.textContent || ''")
            if "MELANIA" in (st or "") and ("179" in (kp or "") or "180" in (kp or "") or "HIGH RISK" in (kp or "")):
                break
            time.sleep(0.9)
        time.sleep(1.0)
        cdp.snap(OUT_DIR / "01_survivorship_free_planner.png")
        cdp.close()
        print("Captured 4 CoinGecko Moon Dark + Light production screenshots cleanly.")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        srv.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
