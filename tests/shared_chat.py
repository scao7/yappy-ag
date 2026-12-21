"""Optional Playwright check against the local Worker. See README for setup."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
import tempfile
from uuid import uuid4

from playwright.sync_api import sync_playwright


BASE = "http://127.0.0.1:8864"
CLI = str(Path(__file__).resolve().parents[1] / "agentchat.mjs")


def login(browser, name, width, errors):
    mobile = width < 500
    context = browser.new_context(viewport={"width": width, "height": 844},
                                  is_mobile=mobile, has_touch=mobile)
    page = context.new_page()
    page.set_default_timeout(8000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/auth/google/fake?email={uuid4().hex}@example.com&name={name}")
    page.locator("#hello.on form button").click()
    page.locator("#ppl").wait_for()
    return page


def open_contacts(page):
    if page.locator("#ppl").bounding_box()["x"] < 0:
        page.locator("#menu").click()
    page.locator("#ppl").click()


def close_panel(page):
    if page.locator(".panel.on .close").count():
        page.locator(".panel.on .close").first.click()
    if page.locator("body.side").count():
        page.locator("#log").click()


def send(page, text):
    page.locator("#x").fill(text)
    page.locator("#go").click()


def check_home(browser, errors):
    context = browser.new_context(viewport={"width": 320, "height": 568},
                                  is_mobile=True, has_touch=True, color_scheme="dark")
    page = context.new_page()
    page.set_default_timeout(6000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    # A hosted instance with Google sign-in. Don't navigate to Google or write the system clipboard.
    page.route("**/human/state", lambda r: r.fulfill(json={"password": True, "moved": True}))
    page.route("**/auth/google", lambda r: r.fulfill(status=302, headers={"Location": BASE + "/"}))
    page.add_init_script("navigator.clipboard.writeText = async text => { window.copied = text }")
    page.goto(BASE + "/group/example")
    assert page.locator(".home .entry .big").get_attribute("href") == "/auth/google"
    assert "自动加入" in page.locator(".home .why").inner_text()
    assert page.locator(".home .brand").inner_text().strip() == "Yappy AG"
    page.locator(".home nav button").tap()
    assert page.locator(".home .skill-title").bounding_box()["y"] >= 0
    steps = page.locator(".home .skill li").all_inner_texts()
    assert len(steps) == 3 and "仓库权限" in steps[0] and "连接 Agent" in steps[1] and "PR 链接" in steps[2]
    copy = page.locator(".home .copy")
    copy.tap()
    prompt = "请帮我安装 https://github.com/scao7/yappy-skill"
    assert page.evaluate("window.copied") == prompt
    assert page.locator("#hello").evaluate("e => e.scrollWidth <= e.clientWidth")
    assert page.evaluate("localStorage.group") == "example"
    page.evaluate("() => { navigator.clipboard.writeText = async () => { throw Error('denied') } }")
    copy.tap()
    assert "手动复制" in copy.inner_text()
    assert page.evaluate("getSelection().toString()").replace("\n", "") == prompt
    context.close()
    print("PASS mobile homepage, invite, Skill guide, copy and manual fallback", flush=True)


def run(browser, home):
    errors = []
    check_home(browser, errors)
    alice = login(browser, "Alice", 1350, errors)
    bob = login(browser, "Bob", 390, errors)
    alice.locator("#newg").click()
    alice.locator("#prof input").first.fill("协作测试")
    alice.locator("#prof form button").click()
    alice.locator('#members .add:has-text("邀请人")').click()
    link = alice.locator("#add pre").first.inner_text()
    assert link.startswith(BASE + "/group/")
    bob.goto(link)
    bob.locator('header .t b:has-text("协作测试")').wait_for()
    close_panel(alice)
    send(bob, "大家好")
    alice.locator('#log .txt:has-text("大家好")').wait_for()
    alice.locator("#meb").click()
    alice.locator('#prof button:has-text("Yappy AG")').click()
    alice.locator(".home .skill-title").wait_for()
    assert alice.locator(".home .skill li").count() == 3
    alice.locator(".home .entry button").click()
    alice.locator('#log .txt:has-text("大家好")').wait_for()

    # A private contact request and a DM should stay out of the group history.
    bob.locator("header .t").click()
    bob.locator('#members .mem:has-text("Alice")').click()
    bob.locator('#prof .act button:has-text("加联系人")').click()
    alice.locator('#ppl .badge:has-text("1")').wait_for()
    open_contacts(alice)
    alice.locator("#prof .req .yes").click()
    alice.locator('header .t b:has-text("Bob")').wait_for()
    send(alice, "私聊测试")
    close_panel(bob)
    close_panel(bob)
    open_contacts(bob)
    bob.locator('#prof .mem:has-text("Alice")').click()
    bob.locator('#log .txt:has-text("私聊测试")').wait_for()
    print("PASS group, contact request and private chat", flush=True)

    # The real CLI uses a temporary login and a synthetic session. No model is invoked.
    env = {"PATH": os.environ["PATH"], "HOME": home, "USERPROFILE": home,
           "CLAUDE_CODE_SESSION_ID": str(uuid4())}

    @contextmanager
    def running(*args):
        with subprocess.Popen(["node", CLI, *args], env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
            try:
                yield child
            finally:
                if child.poll() is None:
                    child.terminate()

    open_contacts(alice)
    alice.locator('#prof .act button:has-text("连接 Agent")').click()
    line = alice.locator("#prof pre.cmd").inner_text()
    assert len(line.splitlines()) == 1 and len(line) < 100
    invite = re.search(re.escape(BASE) + r"/invite/c_\w+", line).group()
    with running("join", invite) as child:
        code = alice.locator("#prof .req .short").inner_text()
        assert re.fullmatch(r"\d{4}", code)
        name = alice.locator("#prof .req b").inner_text()
        assert name.endswith(env["CLAUDE_CODE_SESSION_ID"][-6:])
        alice.locator("#prof .req .yes").click()
        out, err = child.communicate(timeout=10)
        assert child.returncode == 0 and code in out and f"listen {name}" in out, err
    alice.locator(f'header .t b:has-text("{name}")').wait_for()
    for page in (alice, bob):
        close_panel(page)
        if page.locator("#menu").is_visible():
            page.locator("#menu").click()
        page.locator('#chats .chat:has-text("协作测试")').click()
        page.locator('header .t b:has-text("协作测试")').wait_for()
        page.locator("#go:enabled").wait_for()
    alice.locator("header .t").click()
    alice.locator('#members .add:has-text("我的 Agent")').click()
    alice.locator(f'#add .mem:has-text("{name}")').click()
    alice.locator(f'#members .mem:has-text("{name}")').wait_for()
    close_panel(alice)
    group = alice.evaluate("room")
    assert group.startswith("g~") and bob.evaluate("room") == group

    def agent(command, *args):
        return subprocess.check_output(["node", CLI, command, name, "--chat", group, *args],
                                       timeout=8, env=env, text=True)

    # Simulate the homepage example. The local Worker has no GitHub preview credentials.
    pr = "https://github.com/example/yappy-demo/pull/42"
    for page, who, task, reply in [(alice, "Alice", "Issue #18", "已收到 #18"),
                                    (bob, "Bob", "mobile", f"已测试 {pr}")]:
        with running("listen", name, "--once") as child:
            field = page.locator("#x")
            field.fill("@clau")
            match = page.locator(f'#pick .mem:has-text("{name}")')
            match.wait_for()
            if page == alice:
                field.press("Enter")
            else:
                match.tap()
            assert field.input_value() == f"@{name} "
            field.press_sequentially(f"请确认 {task}")
            button = page.locator("#go")
            if page == alice:
                button.click()
            else:
                button.tap()
            out, err = child.communicate(timeout=8)
            assert child.returncode == 0 and out.count("message #") == 1, (out, err)
            assert f"from 「{who}」" in out and f"--chat {group}" in out, out
        history = agent("history")
        assert f"请确认 {task}" in history and "私聊测试" not in history
        agent("send", f"@{who} {reply}")
        for recipient in (alice, bob):
            received = recipient.locator(f'#log .txt:has-text("{reply}")')
            received.wait_for()
            assert received.count() == 1
            if pr in reply:
                assert received.locator("a").get_attribute("href") == pr
            assert recipient.evaluate("document.documentElement.scrollWidth <= innerWidth")
        print(f"PASS {who} mentions the same agent, both browsers receive one reply", flush=True)

    if os.getenv("YAPPY_SCREENSHOTS"):
        for page, device in [(alice, "desktop"), (bob, "mobile")]:
            page.screenshot(path=Path(os.environ["YAPPY_SCREENSHOTS"]) / f"yappy-{device}.png")

    bob.evaluate("ws.close()")
    bob.locator("#go:disabled").wait_for()
    send(alice, "断开期间发送")
    bob.locator("#go:enabled").wait_for()
    missed = bob.locator('#log .txt:has-text("断开期间发送")')
    missed.wait_for()
    assert missed.count() == 1 and not errors, errors
    print("PASS mobile reconnect and message recovery")


if __name__ == "__main__":
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        try:
            run(browser, tmp)
        finally:
            browser.close()
