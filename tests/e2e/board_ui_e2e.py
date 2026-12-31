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
<iframe id="app" src="/app"></iframe>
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
        elif self.path == "/app":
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

            # 1. Empty state visible
            frame.get_by_text("当前筛选条件下暂无工单").wait_for(timeout=10000)

            # 2. Create a P1 ticket via native <dialog> with labels
            frame.get_by_role("button", name="+ 新建工单").first.click()
            dlg = frame.locator("dialog[open]")
            dlg.wait_for(timeout=5000)
            dlg.get_by_label("来源项目").select_option("support-bot")
            dlg.get_by_label("目标项目").select_option("backend-api")
            dlg.get_by_label("优先级").select_option("P1")
            dlg.get_by_label("标题").fill("登录令牌刷新偶发失败")
            dlg.get_by_label("详细描述").fill("高并发请求下刷新接口偶发返回 401，需增加原子锁。")
            dlg.get_by_label(re.compile(r"标签")).fill("auth, api")
            dlg.get_by_role("button", name="创建工单").click()

            frame.get_by_text("登录令牌刷新偶发失败").wait_for(timeout=10000)
            all_tickets = daemon_call("GET", "/api/tickets")["tickets"]
            p1_ticket = next(t for t in all_tickets if t["title"] == "登录令牌刷新偶发失败")
            assert p1_ticket["severity"] == "P1"
            assert sorted(p1_ticket["labels"]) == ["api", "auth"]

            # 3. Seed dependent P2 ticket (depends_on P1), verify 已阻塞 badge + 可认领 hides it
            dep_created = daemon_call("POST", "/api/tickets", {
                "source_project": "backend-api",
                "target_project": "web-client",
                "kind": "feature",
                "severity": "P2",
                "title": "更新前端会话重试提示",
                "description": "等待后端令牌刷新接口修复后，补充重试倒计时提示。",
                "labels": ["ui", "v0.1"],
                "depends_on": [p1_ticket["id"]],
            })
            dep_id = dep_created["ticket"]["id"]
            frame.get_by_text("更新前端会话重试提示").wait_for(timeout=10000)
            dep_card = frame.locator("button.ab-card", has_text=dep_id)
            dep_card.get_by_text("已阻塞").wait_for(timeout=5000)

            frame.get_by_role("button", name="可认领").click()
            frame.get_by_text("登录令牌刷新偶发失败").wait_for(timeout=5000)
            assert dep_card.count() == 0, "Blocked ticket should be hidden under 可认领 filter"
            frame.get_by_role("button", name="全部").click()
            dep_card.wait_for(timeout=5000)

            # 4. Seed clean in_progress + resolved tickets and a P0 waiting_human ticket
            prog_ticket = daemon_call("POST", "/api/tickets", {
                "source_project": "support-bot",
                "target_project": "backend-api",
                "kind": "bug",
                "severity": "P1",
                "title": "Webhook 重试队列积压",
                "description": "批量通知场景下重试间隔未做退避，正在调整指数退避策略。",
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
                "title": "导出任务增加分页游标",
                "description": "支持按 cursor 稳定翻页，避免深分页超时。",
                "labels": ["export"],
            })["ticket"]
            daemon_call("POST", f"/api/tickets/{done_ticket['id']}/resolve", {
                "resolution_summary": "已上线 cursor 分页参数并保持向后兼容。",
                "verification_evidence": "集成测试通过，10 万行导出稳定完成。",
                "author_project": "backend-api",
            })

            wh_created = daemon_call("POST", "/api/tickets", {
                "source_project": "support-bot",
                "target_project": "backend-api",
                "kind": "ops",
                "severity": "P0",
                "title": "生产环境调整限流阈值",
                "description": "峰值流量触发误限流，申请将全局 QPS 上限由 1200 调整为 2000，并保留 5 分钟灰度观察。",
                "labels": ["ops", "prod"],
            })
            wh_id = wh_created["ticket"]["id"]
            daemon_call("POST", f"/api/tickets/{wh_id}/status", {
                "status": "waiting_human",
                "reason": "涉及生产配置变更，需人工批准后执行",
                "author_project": "backend-api",
            })

            frame.get_by_text("生产环境调整限流阈值").wait_for(timeout=10000)
            frame.get_by_text("有 1 张工单等待你的审批。").wait_for(timeout=5000)
            page.screenshot(path=str(SHOT_DIR / "board-light.png"))

            # 5. Open P0 approval <dialog>, capture screenshot, approve & post directive
            frame.get_by_role("button", name=wh_id).first.click()
            detail_dlg = frame.locator("dialog[open]")
            detail_dlg.wait_for(timeout=5000)
            detail_dlg.get_by_text("需要你的批准才能继续").wait_for(timeout=5000)
            box = detail_dlg.bounding_box()
            assert box and box["width"] > 300 and box["height"] > 200, f"Bad dialog box: {box}"
            page.screenshot(path=str(SHOT_DIR / "ticket-approval.png"))

            detail_dlg.get_by_role("button", name="批准继续").click()
            detail_dlg.get_by_text("已批准继续执行。").wait_for(timeout=10000)
            detail_dlg.get_by_label("下达指示或补充信息").fill("切换后请验证健康检查并返回实测延迟。")
            detail_dlg.get_by_role("button", name="发送指示").click()
            detail_dlg.locator("p.ab-msg-body", has_text="切换后请验证健康检查并返回实测延迟。").wait_for(timeout=10000)

            detail_db = daemon_call("GET", f"/api/tickets/{wh_id}")
            assert detail_db["ticket"]["status"] == "in_progress", f"Expected in_progress, got {detail_db['ticket']['status']}"
            assert any(c["author_type"] == "human" and "健康检查" in c["body"] for c in detail_db["comments"])

            detail_dlg.get_by_role("button", name="关闭").click()

            # 6. Dark theme screenshot (1280x800) + verify diagnostics drawer toggle
            page.evaluate("() => window.__setTheme('dark')")
            time.sleep(0.25)
            page.screenshot(path=str(SHOT_DIR / "board-dark.png"))

            frame.get_by_role("button", name="高级与诊断").click()
            frame.get_by_text("项目派发策略").wait_for(timeout=5000)
            frame.get_by_role("button", name="高级与诊断").click()

            # 7. Medium viewport 760x900
            page.set_viewport_size({"width": 760, "height": 900})
            time.sleep(0.2)
            assert frame.locator("header.ab-header").is_visible()

            # 8. Narrow aux_pane viewport 380x780 + compact header check
            page.evaluate("() => window.__setTheme('light')")
            page.set_viewport_size({"width": 380, "height": 780})
            time.sleep(0.2)
            header_box = frame.locator("header.ab-header").bounding_box()
            assert header_box and header_box["height"] <= 115, f"Header too tall on 380px: {header_box}"

            browser.close()
    finally:
        server.shutdown()

    assert not console_errors, f"Console errors: {console_errors}"
    assert not page_errors, f"Page errors: {page_errors}"
    print("E2E_OK header_380_h=", round(header_box["height"], 1))


if __name__ == "__main__":
    main()
