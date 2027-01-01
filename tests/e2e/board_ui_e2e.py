import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

BOARD_URL = os.environ["E2E_BOARD_URL"]
BOARD_TOKEN = os.environ["E2E_BOARD_TOKEN"]
UI_HTML_PATH = Path(os.environ["E2E_UI_HTML"])
SHOT_DIR = Path(os.environ["E2E_SHOT_DIR"])
SHOT_DIR.mkdir(parents=True, exist_ok=True)


def daemon_call(method: str, path: str, body: dict | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{BOARD_URL}{path}",
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {BOARD_TOKEN}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        raise RuntimeError(f"Daemon HTTP {e.code}: {raw}")


def handle_mcp_tool(name: str, args: dict):
    if name == "board_app_snapshot":
        qs = []
        if args.get("project"):
            qs.append(f"project={urllib.request.quote(str(args['project']))}")
        if args.get("search"):
            qs.append(f"search={urllib.request.quote(str(args['search']))}")
        suffix = f"?{'&'.join(qs)}" if qs else ""
        return daemon_call("GET", f"/api/snapshot{suffix}")
    if name == "board_app_ticket_detail":
        return daemon_call("GET", f"/api/tickets/{args['ticket_id']}")
    if name == "board_app_create_ticket":
        return daemon_call("POST", "/api/human/tickets", args)
    if name == "board_app_human_comment":
        tid = args["ticket_id"]
        payload = {k: v for k, v in args.items() if k != "ticket_id"}
        return daemon_call("POST", f"/api/human/tickets/{tid}/comments", payload)
    if name == "board_app_human_decision":
        tid = args["ticket_id"]
        payload = {k: v for k, v in args.items() if k != "ticket_id"}
        return daemon_call("POST", f"/api/human/tickets/{tid}/decision", payload)
    if name == "board_app_update_ticket":
        tid = args["ticket_id"]
        payload = {k: v for k, v in args.items() if k != "ticket_id"}
        return daemon_call("PATCH", f"/api/human/tickets/{tid}", payload)
    if name == "board_app_retry_delivery":
        return daemon_call("POST", f"/api/human/deliveries/{args['delivery_id']}/retry", {})
    if name == "board_app_update_project_policy":
        slug = args["slug"]
        payload = {k: v for k, v in args.items() if k != "slug"}
        return daemon_call("PATCH", f"/api/projects/{slug}/policy", payload)
    raise RuntimeError(f"Unknown tool: {name}")


HOST_HTML = """<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;}</style>
</head>
<body>
<iframe id="app" src="/app?lang=en"></iframe>
<script>
const iframe = document.getElementById('app');
let currentTheme = 'light';
window.__setTheme = (theme) => {
  currentTheme = theme;
  iframe.contentWindow.postMessage({
    jsonrpc: '2.0',
    method: 'ui/notifications/host-context-changed',
    params: { theme }
  }, '*');
};
window.addEventListener('message', async (ev) => {
  const msg = ev.data;
  if (!msg || msg.jsonrpc !== '2.0' || !msg.method) return;
  if (msg.method === 'ui/initialize') {
    iframe.contentWindow.postMessage({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'antigravity-e2e', version: '1.0.0' },
        hostCapabilities: { serverTools: { listChanged: false } },
        hostContext: { theme: currentTheme, platform: 'web', displayMode: 'inline' }
      }
    }, '*');
    return;
  }
  if (msg.method === 'ui/notifications/initialized') {
    return;
  }
  if (msg.method === 'tools/call') {
    try {
      const resp = await fetch('/bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg.params || {})
      });
      const data = await resp.json();
      if (!resp.ok) {
        iframe.contentWindow.postMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: { isError: true, content: [{ type: 'text', text: data.error || 'bridge error' }] }
        }, '*');
        return;
      }
      iframe.contentWindow.postMessage({
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: 'ok' }], structuredContent: data }
      }, '*');
    } catch (err) {
      iframe.contentWindow.postMessage({
        jsonrpc: '2.0',
        id: msg.id,
        result: { isError: true, content: [{ type: 'text', text: String(err) }] }
      }, '*');
    }
  }
});
</script>
</body>
</html>
"""


class HarnessHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(HOST_HTML.encode("utf-8"))
        elif self.path == "/app" or self.path.startswith("/app?"):
            html = UI_HTML_PATH.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(html)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        if self.path != "/bridge":
            self.send_response(404)
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        try:
            result = handle_mcp_tool(payload["name"], payload.get("arguments") or {})
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result).encode("utf-8"))
        except Exception as e:
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))


def seed_clean_projects():
    for slug, display_name in [
        ("support-bot", "Support Bot"),
        ("backend-api", "Backend API"),
        ("web-client", "Web Client"),
    ]:
        daemon_call("POST", "/api/projects", {
            "slug": slug,
            "display_name": display_name,
            "dispatch_mode": "persistent_subscriber",
            "auto_spawn_on_missing": slug != "support-bot",
        })


def main():
    seed_clean_projects()

    server = HTTPServer(("127.0.0.1", 0), HarnessHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    console_errors = []
    page_errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(viewport={"width": 1280, "height": 800})
            page = context.new_page()
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
            frame = page.frame_locator("#app")

            # 1. Empty state visible (English default)
            frame.get_by_text("No tickets match the current filters").wait_for(timeout=10000)

            # 2. Create a P1 ticket via native <dialog> with labels
            frame.get_by_role("button", name="+ New").first.click()
            dlg = frame.locator("dialog[open]")
            dlg.wait_for(timeout=5000)
            dlg.get_by_label("From project").select_option("support-bot")
            dlg.get_by_label("To project").select_option("backend-api")
            dlg.get_by_label("Severity").select_option("P1")
            dlg.get_by_label("Title").fill("API gateway intermittent 502 timeout")
            dlg.get_by_label("Description").fill("Burst traffic occasionally triggers HTTP 502 before upstream keep-alive resets.")
            dlg.get_by_label(re.compile(r"Labels")).fill("gateway, reliability")
            dlg.get_by_role("button", name="Create ticket").click()

            frame.get_by_text("API gateway intermittent 502 timeout").wait_for(timeout=10000)
            all_tickets = daemon_call("GET", "/api/tickets")["tickets"]
            p1_ticket = next(t for t in all_tickets if t["title"] == "API gateway intermittent 502 timeout")
            assert p1_ticket["severity"] == "P1"
            assert sorted(p1_ticket["labels"]) == ["gateway", "reliability"]

            # 3. Seed dependent P2 ticket (depends_on P1), verify Blocked badge + Ready hides it
            dep_created = daemon_call("POST", "/api/tickets", {
                "source_project": "backend-api",
                "target_project": "web-client",
                "kind": "feature",
                "severity": "P2",
                "title": "Improve frontend retry banner",
                "description": "Add a graceful retry countdown banner after the gateway timeout fix ships.",
                "labels": ["ui", "v0.1"],
                "depends_on": [p1_ticket["id"]],
            })
            dep_id = dep_created["ticket"]["id"]
            frame.get_by_text("Improve frontend retry banner").wait_for(timeout=10000)
            dep_card = frame.locator("button.ab-card", has_text=dep_id)
            dep_card.get_by_text("Blocked").wait_for(timeout=5000)

            frame.get_by_role("button", name="Ready").click()
            frame.get_by_text("API gateway intermittent 502 timeout").wait_for(timeout=5000)
            assert dep_card.count() == 0, "Blocked ticket should be hidden under Ready filter"
            frame.get_by_role("button", name="All").click()
            dep_card.wait_for(timeout=5000)

            # 4. Seed clean in_progress + resolved tickets and a P0 waiting_human ticket
            prog_ticket = daemon_call("POST", "/api/tickets", {
                "source_project": "support-bot",
                "target_project": "backend-api",
                "kind": "bug",
                "severity": "P1",
                "title": "Webhook retry queue backlog",
                "description": "Applying exponential backoff with jitter to prevent retry storms during spikes.",
                "labels": ["queue"],
            })["ticket"]
            daemon_call("POST", f"/api/tickets/{prog_ticket['id']}/status", {
                "status": "in_progress",
                "author_project": "backend-api",
            })

            done_ticket = daemon_call("POST", "/api/tickets", {
                "source_project": "web-client",
                "target_project": "backend-api",
                "kind": "feature",
                "severity": "P2",
                "title": "Cursor pagination for exports",
                "description": "Replace offset pagination with stable keyset cursors for large export jobs.",
                "labels": ["export"],
            })["ticket"]
            daemon_call("POST", f"/api/tickets/{done_ticket['id']}/resolve", {
                "resolution_summary": "Shipped backwards-compatible cursor parameter on GET /v1/exports.",
                "verification_evidence": "Integration suite passed across 100k synthetic rows (exit 0).",
                "author_project": "backend-api",
            })

            wh_created = daemon_call("POST", "/api/tickets", {
                "source_project": "support-bot",
                "target_project": "backend-api",
                "kind": "ops",
                "severity": "P0",
                "title": "Emergency production rate-limit adjustment",
                "description": "Traffic spike triggered false positives. Requesting temporary QPS ceiling change from 1200 to 2000 with a 5-minute canary window.",
                "labels": ["ops", "prod"],
            })
            wh_id = wh_created["ticket"]["id"]
            daemon_call("POST", f"/api/tickets/{wh_id}/status", {
                "status": "waiting_human",
                "reason": "Production config change requires explicit approval",
                "author_project": "backend-api",
            })

            frame.get_by_text("Emergency production rate-limit adjustment").wait_for(timeout=10000)
            frame.get_by_text("1 ticket is waiting for your approval.").wait_for(timeout=5000)
            page.screenshot(path=str(SHOT_DIR / "board-light.png"))

            # 5. Open P0 approval <dialog>, capture screenshot, approve & post directive
            frame.get_by_role("button", name=wh_id).first.click()
            detail_dlg = frame.locator("dialog[open]")
            detail_dlg.wait_for(timeout=5000)
            detail_dlg.get_by_text("Approval required to continue").wait_for(timeout=5000)
            box = detail_dlg.bounding_box()
            assert box and box["width"] > 300 and box["height"] > 200, f"Bad dialog box: {box}"
            page.screenshot(path=str(SHOT_DIR / "ticket-approval.png"))

            detail_dlg.get_by_role("button", name="Approve").click()
            detail_dlg.get_by_text("Approved to continue.").wait_for(timeout=10000)
            detail_dlg.get_by_label("Directive or note").fill("Please verify health checks and report measured p95 latency.")
            detail_dlg.get_by_role("button", name="Send").click()
            detail_dlg.locator(".ab-msg-body", has_text="Please verify health checks and report measured p95 latency.").wait_for(timeout=10000)

            detail_db = daemon_call("GET", f"/api/tickets/{wh_id}")
            assert detail_db["ticket"]["status"] == "in_progress", f"Expected in_progress, got {detail_db['ticket']['status']}"
            assert any(c["author_type"] == "human" and "p95 latency" in c["body"] for c in detail_db["comments"])

            detail_dlg.get_by_role("button", name="Close").click()

            # 5b. Markdown rendering & XSS safety verification in Chromium (light, dark, 380px)
            md_desc = "\n".join([
                "### Rollout checklist (`services/router`)",
                "1. Update `router/config_gen.py`:",
                "   - Verify `allow_home` and `_validate_config()` remain **isolated**;",
                "   - Confirm `alpha`/`beta` docs at [guide](https://example.com/guide).",
                "2. Run regression checks:",
                "```sh",
                "pytest tests/test_router.py -k routing_and_isolation",
                "```",
                "",
                "| Check | Status | Count |",
                "| :--- | :---: | ---: |",
                "| `a | b` | **Pass** | 42 |",
                "",
                "<script>window.__md_xss=1</script> [bad](javascript:alert(1))",
            ])
            md_ticket = daemon_call("POST", "/api/tickets", {
                "source_project": "support-bot",
                "target_project": "backend-api",
                "kind": "ops",
                "severity": "P2",
                "title": "Markdown rendering check",
                "description": md_desc,
                "labels": ["docs"],
            })["ticket"]
            daemon_call("POST", f"/api/tickets/{md_ticket['id']}/comments", {
                "comment_type": "progress",
                "body": "Verified **header**, `config_gen.py`, and [release notes](https://example.com/notes).",
                "author_type": "agent",
                "author_project": "backend-api",
            })

            frame.get_by_role("button", name=md_ticket["id"]).first.click()
            md_dlg = frame.locator("dialog[open]")
            md_dlg.wait_for(timeout=5000)
            md_dlg.locator("h5.ab-md-h3", has_text="Rollout checklist").wait_for(timeout=5000)
            assert md_dlg.locator("ol ul li").count() == 2, "Nested list items missing"
            assert md_dlg.locator("code", has_text="config_gen.py").count() >= 2
            assert md_dlg.locator("em").count() == 0, "snake_case identifiers must not turn italic"
            assert md_dlg.locator("strong", has_text="isolated").count() == 1
            assert md_dlg.locator("pre.ab-md-pre code").count() == 1
            assert md_dlg.locator("table.ab-md-table").count() == 1
            assert md_dlg.locator('a[rel="noopener noreferrer"]').count() >= 2
            assert md_dlg.locator('a[href^="javascript:"]').count() == 0
            assert md_dlg.locator("img").count() == 0
            assert md_dlg.locator("script").count() == 0
            assert page.evaluate("() => window.__md_xss") is None
            page.screenshot(path=str(SHOT_DIR / "md-drawer-light.png"))

            page.evaluate("() => window.__setTheme('dark')")
            time.sleep(0.2)
            page.screenshot(path=str(SHOT_DIR / "md-drawer-dark.png"))

            page.set_viewport_size({"width": 380, "height": 780})
            time.sleep(0.2)
            overflow = md_dlg.evaluate("(el) => el.scrollWidth > el.clientWidth + 1")
            assert not overflow, "Markdown dialog overflowed horizontally at 380px"
            page.screenshot(path=str(SHOT_DIR / "md-drawer-380-dark.png"))

            md_dlg.get_by_role("button", name="Close").click()
            page.set_viewport_size({"width": 1280, "height": 800})
            page.evaluate("() => window.__setTheme('light')")
            time.sleep(0.15)

            # 6. Dark theme screenshot (1280x800) + verify diagnostics drawer toggle
            page.evaluate("() => window.__setTheme('dark')")
            time.sleep(0.25)
            page.screenshot(path=str(SHOT_DIR / "board-dark.png"))

            frame.get_by_role("button", name="Diagnostics").click()
            frame.get_by_text("Project dispatch policies").wait_for(timeout=5000)
            frame.get_by_role("button", name="Diagnostics").click()

            # 7. Live language switching: en -> zh-CN (capture board-light-zh.png) -> ja -> en
            page.evaluate("() => window.__setTheme('light')")
            time.sleep(0.2)
            lang_select = frame.locator("select.ab-lang-select")
            lang_select.select_option("zh-CN")
            frame.get_by_role("heading", name="跨项目协作看板").wait_for(timeout=5000)
            frame.get_by_text("已阻塞").first.wait_for(timeout=5000)
            page.screenshot(path=str(SHOT_DIR / "board-light-zh.png"))

            lang_select.select_option("ja")
            frame.get_by_role("button", name="取得可能").wait_for(timeout=5000)
            frame.get_by_text("ブロック中").first.wait_for(timeout=5000)

            # 8. Medium viewport 760x900
            lang_select.select_option("en")
            frame.get_by_role("button", name="Ready").wait_for(timeout=5000)
            page.set_viewport_size({"width": 760, "height": 900})
            time.sleep(0.2)
            assert frame.locator("header.ab-header").is_visible()

            # 9. Narrow aux_pane viewport 380x780 + compact header check in BOTH en and zh-CN
            page.set_viewport_size({"width": 380, "height": 780})
            time.sleep(0.2)
            header_en = frame.locator("header.ab-header").bounding_box()
            assert header_en and header_en["height"] <= 115, f"Header too tall on 380px (en): {header_en}"

            lang_select.select_option("zh-CN")
            frame.get_by_role("heading", name="跨项目协作看板").wait_for(timeout=5000)
            time.sleep(0.15)
            header_zh = frame.locator("header.ab-header").bounding_box()
            assert header_zh and header_zh["height"] <= 115, f"Header too tall on 380px (zh-CN): {header_zh}"

            browser.close()
    finally:
        server.shutdown()

    assert not console_errors, f"Console errors: {console_errors}"
    assert not page_errors, f"Page errors: {page_errors}"
    print(f"E2E_OK header_380_en={round(header_en['height'], 1)} header_380_zh={round(header_zh['height'], 1)}")


if __name__ == "__main__":
    main()
