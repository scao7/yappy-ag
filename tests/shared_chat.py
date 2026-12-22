"""Optional Playwright check against the local Worker. See docs/client.md for setup."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
import tempfile
from time import monotonic
from uuid import uuid4

from playwright.sync_api import sync_playwright


BASE = "http://127.0.0.1:8864"
CLI = str(Path(__file__).resolve().parents[1] / "agentchat.mjs")


def wait_for(page, expression, arg=None, timeout=8000):
    # Playwright's wait_for_function uses eval in the page. Keep the real CSP in force.
    deadline = monotonic() + timeout / 1000
    while not page.evaluate(expression, arg):
        if monotonic() >= deadline:
            raise AssertionError(f"Timed out waiting for {expression}")
        page.wait_for_timeout(50)


def login(browser, name, width, errors):
    mobile = width < 500
    context = browser.new_context(locale="zh-CN", viewport={"width": width, "height": 844},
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


def capture(page, name):
    if os.getenv("YAPPY_SCREENSHOTS"):
        page.screenshot(path=Path(os.environ["YAPPY_SCREENSHOTS"]) / f"yappy-{name}.png", animations="disabled")


def check_chat_types(alice, bob):
    # Give a group and a person the same name. A filter must never change the destination.
    alice.locator("header .gav").click()
    alice.locator("#info .hero .av[data-type=group] svg").wait_for()
    alice.locator('#gact button:has-text("改群名")').click()
    alice.locator("#gact input").fill("Bob")
    alice.locator("#gact form button").click()
    alice.locator('#info .hero b:has-text("Bob")').wait_for()
    close_panel(alice)
    bob.locator('header .t b:has-text("Bob")').wait_for()
    alice.locator('#filters [data-filter=group]').click()
    group = alice.locator("#chats .chat:visible")
    assert group.count() == 1 and group.locator("b").inner_text() == "Bob"
    assert group.locator(".av").get_attribute("data-type") == "group"
    assert alice.locator("#chatType").inner_text() == "群聊"
    background = alice.locator("main").evaluate("e => getComputedStyle(e).backgroundImage")

    bob.locator("#menu").tap()
    bob.locator("#filters [data-filter=dm]").tap()
    assert bob.locator("#chatType").inner_text() == "群聊"
    assert bob.locator("#chats .chat:visible").count() == 1
    bob.locator("#chats .chat:visible").tap()
    bob.locator("#go:enabled").wait_for()
    assert bob.locator("#chatType").inner_text() == "私聊"
    send(bob, "筛选时的私聊")
    alice.locator("#filters [data-filter=dm].unseen").wait_for()
    assert alice.locator('#log .txt:has-text("筛选时的私聊")').count() == 0
    capture(alice, "filtered")
    capture(bob, "mobile-dm")

    # Opening a hidden chat via Contacts reveals it and clears the unread indicator.
    open_contacts(alice)
    alice.locator('#prof .mem:has-text("Bob")').click()
    alice.locator('#log .txt:has-text("筛选时的私聊")').wait_for()
    assert alice.locator('#filters [data-filter=all]').get_attribute("aria-pressed") == "true"
    assert alice.locator("#filters .unseen").count() == 0
    assert alice.locator("#chatType").inner_text() == "私聊"
    assert alice.locator("main").evaluate("e => getComputedStyle(e).backgroundImage") != background
    assert alice.locator("#chats .chat.on:visible .av").get_attribute("data-type") == "person"
    assert alice.locator("#x").get_attribute("placeholder") == "私聊 Bob"
    capture(alice, "dm")
    alice.locator("header .gav").click()
    alice.locator('#prof .top b:has-text("联系人资料")').wait_for()
    close_panel(alice)
    alice.locator("#filters [data-filter=dm]").click()
    assert alice.locator("#chats .chat:visible").count() == 2
    alice.locator("#chats .chat:visible .av[data-type=agent]").click()
    alice.locator("#go:enabled").wait_for()
    assert alice.locator("#chatType").inner_text() == "Agent 私聊"
    alice.locator("header .gav").click()
    alice.locator('#prof .top b:has-text("Agent 资料")').wait_for()
    alice.locator('#prof .hero .av[data-type=agent] svg').wait_for()
    close_panel(alice)

    # A compact screen must keep the session suffix visible beside the conversation type.
    alice.set_viewport_size({"width": 320, "height": 568})
    alice.emulate_media(color_scheme="dark")
    assert alice.locator("header").evaluate("e => e.scrollWidth <= e.clientWidth")
    alice.locator("#menu").click()
    alice.locator("#filters [data-filter=all]").click()
    for selector in ["header .t b", "#chats .chat.on .r1 b"]:
        assert alice.locator(selector).evaluate("""e => {
          const suffix = new Range();
          suffix.selectNodeContents(e.lastChild);
          const box = suffix.getBoundingClientRect(), area = e.getBoundingClientRect();
          return box.left >= area.left - 1 && box.right <= area.right + 1;
        }""")
    capture(alice, "mobile-list")
    alice.locator("#chats .chat.on").click()
    print("PASS same-name group and contact, Agent DM, filters, unread indicator and small screen", flush=True)


def switch_language(page, lang):
    chat = page.evaluate("room")
    if page.locator("#menu").is_visible():
        page.locator("#menu").click()
    page.locator("#meb").click()
    if lang == "zh" and page.locator("#prof .system-language").count():
        page.locator("#prof .system-language").click()
    else:
        page.locator("#prof .language").click()
    page.locator(f"html[lang={lang}] #go:enabled").wait_for()
    assert page.evaluate("room") == chat
    assert page.evaluate("history.state") is None
    if lang == "zh":
        assert page.evaluate("localStorage.getItem('yappyLang')") is None


def check_direct_add(alice, bob, agent):
    # These two people accepted a contact request in a previous group. No link should be created.
    invites = []
    for page in (alice, bob):
        page.on("request", lambda req: invites.append(req.method) if req.url.endswith("/invites") else None)

    # Switch in a private chat while a more recent group exists. Never leak the draft into it.
    bob.locator("#x").fill("添加成员")
    switch_language(bob, "en")
    assert bob.locator("#x").input_value() == "添加成员"
    assert bob.locator("#chatType").inner_text() == "Direct"
    assert bob.locator("#x").get_attribute("placeholder") == "Message Alice"
    bob.set_viewport_size({"width": 320, "height": 568})
    bob.locator("#menu").tap()
    assert bob.locator("#ppl").inner_text() == "Contacts"
    assert bob.locator("#newg").inner_text() == "New group"
    assert bob.locator("aside h1").evaluate("e => e.scrollWidth <= e.clientWidth")
    capture(bob, "en-chats")
    bob.locator("#newg").tap()
    bob.locator("#prof form button").tap()
    bob.locator('#prof .err:has-text("group name")').wait_for()
    bob.locator("#prof form input").fill("新项目")
    bob.locator("#prof form button").tap()
    bob.locator('#members .add:has-text("Add members")').tap()
    assert bob.locator("#info .top b").inner_text() == "Group info"
    bob.locator('#add p:has-text("group history")').wait_for()
    assert bob.locator("#x").input_value() == ""
    assert bob.locator("#info").evaluate("e => e.scrollWidth <= e.clientWidth")
    assert bob.locator("#st").evaluate("e => e.scrollWidth <= e.clientWidth")
    assert bob.locator("#x").evaluate("e => e.scrollHeight <= e.clientHeight + 1")
    alice_row = bob.locator('#add .mem:has-text("Alice")')
    alice_row.wait_for()
    assert bob.locator("#add .mem").count() == 1
    capture(bob, "add-contact")
    alice_row.tap()
    bob.locator('#members > .mem:not(.add):has-text("Alice")').wait_for()
    assert bob.locator("#add .mem").count() == 0
    close_panel(bob)
    alice.locator("#menu").click()
    alice.locator('#chats .chat:has-text("新项目")').click()
    alice.locator("#go:enabled").wait_for()
    alice.locator("header .gav").click()
    alice.locator('#members .add:has-text("申请加入我的 Agent")').wait_for()
    assert not alice.locator('#members .add:has-text("添加成员")').count()
    close_panel(alice)

    # The other person can create a group with a teammate and an existing session together.
    alice.locator("#menu").click()
    alice.locator("#newg").click()
    alice.locator("#prof form input").fill("一起开工")
    alice.locator('#prof label.mem:has-text("Bob")').click()
    alice.locator(f'#prof label.mem:has-text("{agent}")').click()
    assert alice.locator("#prof .tick:checked").count() == 2
    assert alice.locator("#prof").evaluate("e => e.scrollWidth <= e.clientWidth")
    capture(alice, "choose-members")
    alice.locator("#prof form button").click()
    for name in ("Bob", agent):
        alice.locator(f'#members .mem:has-text("{name}")').wait_for(state="attached")
    alice.locator('#members .add:has-text("添加成员")').click()
    alice.locator('#add p:has-text("都已在群里")').wait_for()
    close_panel(alice)
    bob.locator("#menu").tap()
    bob.locator('#chats .chat:has-text("一起开工")').tap()
    bob.locator("#go:enabled").wait_for()
    assert alice.evaluate("room") == bob.evaluate("room")
    assert bob.locator("#chatType").inner_text() == "Group"
    assert bob.locator("header .t b").inner_text() == "一起开工"
    assert alice.locator("#chatType").inner_text() == "群聊"
    bob.locator('#log .sys:has-text("Alice added Bob")').wait_for()
    send(alice, "群资料")
    bob.locator('#log .txt:text-is("群资料")').wait_for()
    send(bob, "直接入群成功")
    alice.locator('#log .txt:has-text("直接入群成功")').wait_for()
    assert not invites
    print("PASS direct contact add, mixed group creation, live updates and no invites", flush=True)


def check_roles(alice, bob):
    bob.locator("#x").fill("draft before role change")
    alice.locator("header .gav").click()
    default = alice.locator("#defaultRole")
    assert default.input_value() == "member" and default.locator("option").count() == 2
    default.select_option("viewer")
    wait_for(alice, "cur().defaultRole === 'viewer'")
    assert bob.locator("#go").is_enabled()
    default.select_option("member")
    wait_for(alice, "cur().defaultRole !== 'viewer' && !document.getElementById('defaultRole').disabled")
    alice.locator('#members .mem:has-text("Bob")').click()
    role = alice.locator("#memberRole")
    role.select_option("viewer")
    bob.locator('#readonly:has-text("Read only")').wait_for()
    assert not bob.locator("#f").is_visible()
    bob.locator("header .gav").tap()
    assert not bob.locator("#members .at, #members .add, #defaultRole").count()
    close_panel(bob)
    capture(bob, "read-only")
    capture(alice, "member-role")
    role.select_option("member")
    bob.locator("#go:enabled").wait_for()
    assert bob.locator("#x").input_value() == "draft before role change"
    bob.locator("#x").fill("")
    close_panel(alice)
    close_panel(alice)
    print("PASS two member permissions, owner defaults, instant read-only and saved drafts", flush=True)


def check_codex(alice, bob):
    """Run the real detached listener. Only codex queue is replaced, in a disposable home."""
    with tempfile.TemporaryDirectory() as home:
        root = Path(home)
        stub = root / "codex"
        stub.write_text("""#!/usr/bin/env python3
import os, sys
from pathlib import Path
if sys.argv[1:] == ["queue", "--help"]:
    sys.exit(0)
assert sys.argv[1:5] == ["queue", "--thread", os.environ["CODEX_THREAD_ID"], "--message"]
with Path(os.environ["HOME"], os.environ["CODEX_THREAD_ID"]).open("a") as out:
    print(sys.argv[5], file=out)
""")
        stub.chmod(0o700)
        group = alice.evaluate("room")

        def pair():
            thread = str(uuid4())
            env = {"PATH": home + os.pathsep + os.environ["PATH"], "HOME": home, "USERPROFILE": home,
                   "CODEX_HOME": home, "CODEX_THREAD_ID": thread}
            invite = alice.evaluate('async () => (await post("/invites", {kind:"agent"})).link')
            assert invite.startswith(BASE + "/invite/")
            with subprocess.Popen(["node", CLI, "join", invite], env=env, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
                try:
                    for _ in range(60):
                        req = alice.evaluate("async () => (await loadContacts()).pending[0]")
                        if req:
                            break
                        alice.wait_for_timeout(100)
                    assert req, "Codex did not request pairing"
                    name = req["name"]
                    assert name.startswith("codex-") and name.endswith(thread[-6:])
                    seat = alice.evaluate('n => post("/contacts/pending/" + n, {decision:"allow"})', req["id"])
                    aid = seat["agent"]["id"]
                    out, err = child.communicate(timeout=10)
                    assert child.returncode == 0 and f"listen {name} --background" in out, (out, err)
                finally:
                    if child.poll() is None:
                        child.terminate()
            return name, aid, env, root / thread

        name, aid, env, queue = pair()
        other, other_id, other_env, other_queue = pair()

        # Pairing did not open a conversation in this tab. Its first message is a private card.
        assert not alice.evaluate("id => chats.some(c => c.peer === id)", aid)
        dm = f"dm~{aid}~{alice.evaluate('me')}"  # The CLI opens the DM as the agent.
        inbox = alice.locator(f'#chats .chat[data-kind=dm]:has(.r1 b:has-text("{name}"))')
        alice.locator("#x").fill("keep this group draft")
        with subprocess.Popen(["node", CLI, "request-approval", name, "--chat", dm,
                               "Review the first private request without executing anything."],
                              env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
            try:
                inbox.locator(".pend").wait_for()
                assert inbox.locator(".pend").inner_text() == "1 待同意"
                assert inbox.locator(".badge").inner_text() == "1"
                assert inbox.locator(".r2 span").inner_text() == f"审批 A1 · {name} 想执行"
                assert alice.locator("#x").input_value() == "keep this group draft"
                assert bob.locator("#privateApproval").is_hidden()
                capture(alice, "first-approval")
                inbox.click()
                alice.locator("#pin .yes").wait_for()
                assert inbox.locator(".badge").text_content() == ""
                assert inbox.locator(".pend").inner_text() == "1 待同意"
                alice.locator("#pin .yes").click()
                out, err = child.communicate(timeout=8)
                assert child.returncode == 0 and "Nothing was executed" in out, err
                wait_for(alice, "id => rows.get(id).querySelector('.pend').textContent === ''", arg=dm)
            finally:
                if child.poll() is None:
                    child.terminate()
        alice.evaluate("id => openChat(id)", group)
        alice.locator("#go:enabled").wait_for()
        print("PASS first private card, unread and pending counts, preview and approval", flush=True)

        def listen(flag, agent=name, settings=env):
            return subprocess.check_output(["node", CLI, "listen", agent, flag], env=settings, text=True, timeout=24)

        def state(status, agent=aid):
            wait_for(bob, "([id, st]) => roster.includes(id) && stateOf(id) === st", arg=[agent, status])

        def mention(status, task):
            field = bob.locator("#x")
            field.fill("@cod")
            row = bob.locator(f'#pick .mem:has-text("{name}")')
            row.locator(f'small:has-text("{status}")').wait_for()
            row.tap()
            assert field.input_value() == f"@{name} "
            field.press_sequentially(task)
            if status == "Offline":
                bob.locator('#delivery:has-text("offline")').wait_for()
                capture(bob, "offline-mention")
            else:
                assert not bob.locator("#delivery").inner_text()
            bob.locator("#go").tap()
            alice.locator(f'#log .txt:has-text("{task}")').wait_for()

        def wakes(count):
            for _ in range(80):
                if queue.exists() and len(queue.read_text().splitlines()) >= count:
                    break
                bob.wait_for_timeout(100)
            lines = queue.read_text().splitlines()
            assert len(lines) == count and len(set(lines)) == count, lines
            assert all(f"--chat {group}" in line and "from 「Bob」" in line and name in line for line in lines)

        def handle(index):
            # Read and reply as the queued session. No manual busy command or status hook.
            line = queue.read_text().splitlines()[index - 1]
            mid = re.search(r"message #(\d+)", line).group(1)
            bob.locator(f'#doing.on:has-text("Queued #{mid}")').wait_for()
            subprocess.check_output(["node", CLI, "history", name, "10", "--chat", group, "--through", mid],
                                    timeout=8, env=env)
            label = bob.locator(f'#doing.on .one:has-text("Working #{mid}")')
            label.wait_for()
            assert "delivery" in label.inner_text()
            label.tap()
            bob.locator(f"#m{mid}.flash").wait_for()
            capture(bob, "codex-activity")
            subprocess.check_output(["node", CLI, "send", name, "--chat", group, f"@Bob test reply {index}"],
                                    timeout=8, env=env)
            bob.locator("#doing.on").wait_for(state="hidden")
            state("online")

        def approval(allow):
            request = "Create a private GitHub repository example/demo. Test only."
            if allow:
                # Reviewing a private card in the group must leave earlier ordinary messages unread.
                subprocess.check_call(["node", CLI, "send", name, "--chat", dm, "Earlier private message"],
                                      env=env, stdout=subprocess.DEVNULL, timeout=8)
                inbox.locator('.badge:text-is("1")').wait_for()
                alice.locator("#x").fill("keep my draft")
            else:
                alice.bring_to_front()
                alice.evaluate("document.activeElement.blur()")
            with subprocess.Popen(["node", CLI, "request-approval", name, "--chat", group, request],
                                  env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
                try:
                    bob.locator('#doing.on:has-text("Waiting for owner approval")').wait_for()
                    notice = alice.locator("#privateApproval")
                    notice.wait_for()
                    assert inbox.locator(".badge").inner_text() == ("2" if allow else "1")
                    assert bob.locator("#privateApproval").is_hidden()
                    assert "example/demo" not in bob.locator("body").inner_text()
                    assert "example/demo" not in alice.locator("#log").inner_text()
                    modal = alice.locator("dialog.private[open]")
                    if allow:
                        assert not modal.count()
                    else:
                        modal.locator("pre:has-text('example/demo')").wait_for()
                        modal.locator("button").first.click()  # Later
                        alice.evaluate("chatList()")
                        assert not modal.count()
                    capture(alice, "private-banner")
                    notice.click()
                    modal.locator("pre:has-text('example/demo')").wait_for()
                    assert modal.locator(".source-link").get_attribute("href") == f"#group={group}"
                    capture(alice, "private-review")
                    modal.locator(".approve" if allow else ".decline").click()
                    out, err = child.communicate(timeout=8)
                    assert (child.returncode == 0) == allow, (out, err)
                    assert ("Nothing was executed" in out) if allow else ("denied" in err)
                    notice.wait_for(state="hidden")
                    alice.evaluate("refreshChats()")
                    assert inbox.locator(".badge").text_content() == ("1" if allow else "")
                    assert inbox.locator(".pend").text_content() == ""
                    if allow:
                        assert alice.locator("#x").input_value() == "keep my draft"
                        alice.locator("#x").fill("")
                    bob.locator("#doing.on").wait_for(state="hidden")
                    assert alice.evaluate("room") == group and bob.evaluate("room") == group
                finally:
                    if child.poll() is None:
                        child.terminate()

        def review_source():
            # Two groups with identical names. A later ring in the first must not move this approval.
            second = alice.evaluate('async () => (await post("/chats/group", {name:cur().name})).id')
            assert alice.evaluate('([g,a]) => post("/g/"+g+"/members",{ids:[a]})', [second, aid])["added"] == [aid]
            task = alice.evaluate('([g,n]) => post("/g/"+g+"/send", {text:"@"+n+" Prepare the release."})', [second, name])["id"]
            subprocess.check_output(["node", CLI, "history", name, "--chat", second, "--through", str(task)], env=env, timeout=8)
            send(bob, f"@{name} another assignment")
            state("busy")
            dm = alice.evaluate("id => chats.find(c => c.peer === id).id", aid)
            phone = alice.context.browser.new_context(storage_state=alice.context.storage_state(),
                is_mobile=True, has_touch=True, viewport={"width": 390, "height": 844}, locale="en-US")
            page = phone.new_page()
            page.set_default_timeout(8000)
            try:
                page.goto(BASE + "/?lang=en")
                wait_for(page, "id => chats.some(c => c.id === id)", arg=dm)
                page.evaluate("id => openChat(id)", dm)
                page.locator("#go:enabled").wait_for()
                page.locator("#x").fill("private draft")
                alice.bring_to_front()
                alice.evaluate("document.activeElement.blur()")
                with subprocess.Popen(["node", CLI, "request-approval", name, "--chat", second,
                        "Create private repository example/release."], env=env, text=True,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
                    try:
                        link = page.locator("#log .card:has-text('example/release') a.source-link")
                        href = f"#group={second}&message={task}"
                        assert link.get_attribute("href") == href and "View group" in link.inner_text()
                        capture(page, "approval-source")
                        dialog = alice.locator("dialog.private[open] a.source-link")
                        assert dialog.get_attribute("href") == href
                        dialog.click()
                        wait_for(alice, "g => room === g && ws?.signedIn", arg=second)
                        link.tap()
                        wait_for(page, "g => room === g && ws?.signedIn", arg=second)
                        page.locator(f"#m{task}.flash").wait_for()
                        assert page.locator("#x").input_value() == "" and not page.locator("dialog[open]").count()
                        assert "example/release" not in page.locator("#log").inner_text()
                        assert child.poll() is None and bob.locator("#privateApproval").is_hidden()
                        page.locator("#privateApproval").tap()
                        page.locator("dialog.private .decline").tap()
                        out, err = child.communicate(timeout=8)
                        assert child.returncode == 1 and "denied" in err, (out, err)
                        page.evaluate("id => openChat(id)", dm)
                        page.locator("#log .card:has-text('example/release') .st.deny").wait_for()
                        assert page.locator("#x").input_value() == "private draft"
                        reopened = phone.new_page()
                        reopened.goto(BASE + "/" + href)
                        wait_for(reopened, "g => room === g && ws?.signedIn", arg=second, timeout=8000)
                        assert reopened.evaluate("location.hash") == ""
                        print("PASS mobile DM and desktop approvals link to the original group and task, preserving consent and drafts", flush=True)
                    finally:
                        if child.poll() is None:
                            child.terminate()
            finally:
                phone.close()
                alice.evaluate("id => openChat(id)", group)
                alice.evaluate('g => post("/g/"+g, {archived:true}, "PATCH")', second)
                wait_for(alice, "g => chats.find(c => c.id === g)?.archived", arg=second)

        try:
            assert "Listening as" in listen("--background")
            assert "Listening as" in listen("--background", other, other_env)
            for agent in (aid, other_id):
                assert alice.evaluate('a => post(api("/members"), {ids:[a]})', agent)["added"] == [agent]
                state("online", agent)
            mention("Online", "first delivery")
            wakes(1)
            state("busy")
            assert not other_queue.exists()
            send(bob, f"@{other} task for the other session")
            state("busy", other_id)
            assert bob.locator("#doing.on .one").count() == 2
            assert other in other_queue.read_text() and name not in other_queue.read_text()
            wakes(1)
            listen("--stop", other, other_env)
            state("offline", other_id)
            state("busy")
            assert bob.locator("#doing.on .one").count() == 1
            print("PASS independent sessions on one machine, two activity labels and isolated shutdown", flush=True)
            handle(1)
            listen("--stop")
            state("offline")
            mention("Offline", "second delivery")
            wakes(1)
            assert "Listening as" in listen("--background")
            state("busy")  # the missed task is already queued when launch returns
            wakes(2)
            handle(2)
            mention("Online", "third delivery")
            wakes(3)
            handle(3)
            approval(False)
            approval(True)
            wakes(3)
            review_source()
            print("PASS automatic activity and private approvals without disclosing details or executing actions", flush=True)
            print("PASS Codex survives launcher exit, joins a new group, receives Bob's @, and catches up once", flush=True)
        finally:
            for agent, uid, settings in ((name, aid, env), (other, other_id, other_env)):
                listen("--stop", agent, settings)
                alice.evaluate('a => post("/contacts/" + a, null, "DELETE")', uid)
                wait_for(bob, "id => !roster.includes(id)", arg=uid)


def check_archive(alice, bob, agent, cli):
    bob.locator("#x").fill("draft stays here")
    bob.locator("header .gav").click()
    assert not bob.locator("#archiveGroup").count()
    close_panel(bob)
    alice.locator("header .gav").click()
    alice.locator("#archiveGroup").click()
    alice.locator("#archiveGroup.sure").click()
    for page in (alice, bob):
        page.locator("#readonly").wait_for()
        assert not page.locator("#f").is_visible()
        assert page.locator('#log .txt:text-is("直接入群成功")').count() == 1
    alice.locator("#archived summary").click()
    capture(alice, "archive-list")
    alice.locator("#archived .chat.on").click()
    alice.locator("header .gav").click()
    assert not alice.locator("#members .add, #members .at").count()
    folded = alice.locator("#members details.inactive")
    folded.locator("summary").click()
    folded.locator(".cleanup").click()
    modal = alice.locator("dialog.review[open]")
    assert modal.locator(".tick:checked").count() == 1 and agent in modal.inner_text()
    assert modal.evaluate("e => e.scrollWidth <= e.clientWidth")
    capture(alice, "group-cleanup")
    modal.locator(".tick").click()
    assert modal.locator(".confirm").is_disabled()
    modal.locator(".act button").first.click()
    folded.locator(".cleanup").click()
    cli("busy", "resumed")
    modal.locator(".confirm").click()
    modal.locator(".none:has-text('已跳过')").wait_for()
    modal.locator(".act button").first.click()
    cli("busy", "--done")
    folded.locator("summary").wait_for()
    if folded.get_attribute("open") is None:
        folded.locator("summary").click()
    folded.locator(".cleanup").click()
    modal.locator(".confirm").click()
    modal.wait_for(state="hidden")
    folded.wait_for(state="detached")
    assert not alice.locator(f'#members .mem:has-text("{agent}")').count()
    alice.locator("#archiveGroup").click()
    for page in (alice, bob):
        page.locator("#go:enabled").wait_for()
        assert not page.locator("#readonly").is_visible()
    assert bob.locator("#x").input_value() == "draft stays here"
    send(bob, "恢复后继续聊")
    alice.locator('#log .txt:text-is("恢复后继续聊")').wait_for()
    print("PASS archive, read-only history, protected reconnect, group-only removal, reopen and retained draft", flush=True)


def check_inactive(page, agent, cli):
    # The server's time boundary is tested with SQLite in busy.test.mjs.
    def older(route):
        reply = route.fetch()
        chats = reply.json()
        for chat in chats:
            if chat.get("peer_kind") == "agent":
                chat["inactive"] = True
        route.fulfill(response=reply, json=chats)

    page.route("**/chats", older)
    page.evaluate("refreshChats()")
    assert not page.locator(f'#chats .chat:has-text("{agent}")').count()
    assert page.locator('header .t b').inner_text() == "一起开工"
    open_contacts(page)
    folded = page.locator("#prof details.inactive")
    folded.locator("summary").wait_for()
    assert "离线 Agent" in folded.inner_text() and not folded.locator(".mem").is_visible()
    assert page.locator('#prof > .mem:has-text("Bob")').is_visible()
    folded.locator("summary").click()
    assert folded.locator(".mem .x").count() == 1
    folded.locator(f'.mem:has-text("{agent}")').click()
    page.locator(f'header .t b:has-text("{agent}")').wait_for()
    page.locator("#go:enabled").wait_for()
    page.unroute("**/chats", older)
    cli("busy", "working")
    page.evaluate("refreshChats()")
    open_contacts(page)
    page.locator(f'#prof > .mem:has-text("{agent}")').wait_for()
    assert not page.locator("#prof details.inactive").count()
    close_panel(page)
    cli("busy", "--done")
    open_contacts(page)
    folded.locator("summary").wait_for()
    if folded.get_attribute("open") is None:
        folded.locator("summary").click()
    folded.locator(".cleanup").click()
    modal = page.locator("dialog.review[open]")
    assert "所有群" in modal.inner_text() and "私聊" in modal.inner_text()
    capture(page, "contact-cleanup")
    modal.locator(".confirm").click()
    modal.wait_for(state="hidden")
    wait_for(page, "!chats.some(c => c.peer_kind === 'agent')")
    open_contacts(page)
    page.locator('#prof > .mem:has-text("Bob")').wait_for()
    assert not page.locator(f'#prof .mem:has-text("{agent}")').count()
    print("PASS offline folder, busy agent protection and explicit account-wide revocation", flush=True)


def check_reused_name(alice, bob):
    # Changes from another tab leave the current tab's cached display name stale.
    assert bob.evaluate('post("/me", {name:"Bobby"}, "PATCH")')["ok"]
    assert alice.evaluate('post("/me", {name:"Bob"}, "PATCH")')["ok"]
    assert bob.evaluate("mine.name") == "Bob"
    gid = alice.evaluate('async () => (await post("/chats/group", {name:"Review"})).id')
    wait_for(alice, "id => rows.get(id)?.at === 1", arg=gid)
    assert alice.evaluate("id => rows.get(id).querySelector('.badge').textContent", gid) == ""
    member = bob.evaluate("me")
    assert alice.evaluate('([g,m]) => post("/g/"+g+"/members", {ids:[m]})', [gid, member])["added"] == [member]
    # The group started before Bobby joined. Only the addition counts, even though Bob was his old name.
    wait_for(bob, "id => rows.get(id)?.at === 2", arg=gid)
    for page, expected in [(alice, ""), (bob, "1")]:
        page.evaluate("refreshChats()")
        assert page.evaluate("id => rows.get(id).querySelector('.badge').textContent", gid) == expected
    bob.evaluate("id => openChat(id)", gid)
    bob.locator('#log .sys:has-text("Bob added Bobby")').wait_for()
    assert bob.evaluate("id => rows.get(id).querySelector('.badge').textContent", gid) == ""
    print("PASS reused display name, own actions and unread since joining the group", flush=True)


def check_home(browser, errors):
    context = browser.new_context(locale="zh-CN", viewport={"width": 320, "height": 568},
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
    assert "手机" in page.locator(".home .lead").inner_text() and "手机" in page.title()
    assert "macOS" in page.locator(".home .devices").inner_text()
    assert page.locator(".home .intro .install-app").is_visible()
    assert "自动加入" in page.locator(".home .why").inner_text()
    manifest = page.request.get(BASE + "/manifest.webmanifest")
    assert manifest.ok and manifest.json()["display"] == "standalone"
    for icon in manifest.json()["icons"]:
        assert page.request.get(BASE + icon["src"]).headers["content-type"] == "image/png"
    page.locator(".home .install-app").tap()
    assert "主屏幕" in page.locator(".home .install-help:visible").inner_text()
    assert page.locator(".home .brand").inner_text().strip() == "Yappy AG"
    steps = page.locator(".home .skill li").all_inner_texts()
    assert len(steps) == 3 and "仓库权限" in steps[0] and "连接 Agent" in steps[1] and "PR 链接" in steps[2]
    assert page.locator("#hello").evaluate("e => e.scrollWidth <= e.clientWidth")
    assert page.evaluate("localStorage.group") == "example"
    assert page.locator(".home .skill .guide").get_attribute("href") == "/install"
    page.locator(".home .language").tap()
    page.locator("html[lang=en] .home .entry .big").wait_for()
    assert page.locator(".home .language").inner_text() == "中文"
    assert "phone" in page.locator(".home .lead").inner_text()
    assert "coding agents" in page.title()
    assert "home screen" in page.locator("meta[name=description]").get_attribute("content")
    assert "join the group" in page.locator(".home .why").inner_text()
    assert page.evaluate("localStorage.group") == "example"
    assert "Connect agent" in page.locator(".home .skill ol").inner_text()
    page.locator(".home .install-app").tap()
    assert "Home Screen" in page.locator(".home .install-help:visible").inner_text()
    assert page.locator(".home .skill p a").get_attribute("href").endswith("#chat-and-github-collaboration")
    assert page.locator("#hello").evaluate("e => e.scrollWidth <= e.clientWidth")
    page.reload()
    page.locator("html[lang=en] .home .entry .big").wait_for()
    page.locator(".home .language").tap()
    page.locator("html[lang=zh] .home .entry .big").wait_for()
    requests = []
    page.on("request", lambda req: requests.append((req.method, req.url)))
    page.locator(".home nav .guide").tap()
    page.wait_for_url(BASE + "/install")
    for lang in ("zh", "en"):
        page.locator(f"html[lang={lang}] .ask .copy").wait_for()
        assert page.locator("main li").count() == 3
        assert page.locator("#client").get_attribute("download") == "agentchat.mjs"
        copy = page.locator(".ask .copy")
        copy.tap()
        prompt = page.evaluate("window.copied")
        assert prompt == page.locator("details pre").text_content()
        assert ("复用" if lang == "zh" else "Reuse") in prompt
        assert "node --version" in prompt and "node --check agentchat.mjs" in prompt
        assert BASE + "/agentchat.mjs" in prompt and page.locator("#skill").get_attribute("href") in prompt
        assert not re.search(r"example|/invite| join |marketplace|Claude|Codex", prompt, re.I)
        assert page.evaluate("localStorage.group") == "example"
        page.evaluate("() => { navigator.clipboard.writeText = async () => { throw Error('denied') } }")
        copy.tap()
        assert page.locator("details").evaluate("e => e.open")
        assert page.evaluate("getSelection().toString()") == prompt
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if lang == "zh":
            page.locator("nav .language").tap()
    with page.expect_download() as download:
        page.locator("#client").tap()
    assert download.value.suggested_filename == "agentchat.mjs"
    assert download.value.path().read_bytes() == Path(CLI).read_bytes()
    assert all(method == "GET" and url.startswith(BASE + "/") and "/invite" not in url for method, url in requests)
    context.close()
    print("PASS mobile home, standalone bilingual setup, copy fallback and manual client download without invites", flush=True)


def check_agent_invite(page, area, kind):
    panel = page.locator(area + " .oneline")
    line = panel.locator("pre.cmd").inner_text()
    url = re.search(re.escape(BASE) + rf"/invite/{kind}_\w+$", line).group()
    assert len(line.splitlines()) == 1 and len(line) < 100 and line.count("http") == 1
    assert "Yappy AG" in line and not re.search(r"install|安装|SKILL|agentchat\.mjs", line, re.I)
    assert not re.search(r"Claude|Codex|marketplace|plugin|^/", panel.inner_text(), re.I)
    assert not panel.locator("details, input, select").count()
    copy = panel.get_by_role("button")
    assert copy.count() == 1
    if page.locator("html").get_attribute("lang") == "zh":
        assert "读取" in line and "监听" in line and copy.inner_text() == "复制邀请"
    else:
        assert "Read" in line and "listen" in line and copy.inner_text() == "Copy invitation"
    assert panel.evaluate("e => e.scrollWidth <= e.clientWidth")
    page.evaluate("() => { navigator.clipboard.writeText = async text => { window.copied = text } }")
    try:
        copy.click()
        assert page.evaluate("window.copied") == line
        page.evaluate("() => { navigator.clipboard.writeText = async () => { throw Error('denied') } }")
        copy.click()
        assert page.evaluate("getSelection().toString()") == line
    finally:
        page.evaluate("() => { delete navigator.clipboard.writeText; delete window.copied }")
    guide = page.request.get(url).text()
    assert "node agentchat.mjs join " + url in guide
    assert not re.search(r"install|安装|SKILL|/agentchat\.mjs", guide, re.I)
    return url


def run(browser, home):
    errors = []
    check_home(browser, errors)
    alice = login(browser, "Alice", 1350, errors)
    bob = login(browser, "Bob", 390, errors)
    alice.locator("#newg").click()
    alice.locator("#prof input").first.fill("协作测试")
    alice.locator("#prof form button").click()
    assert alice.locator("#info .top .guide").get_attribute("href") == "/install"
    alice.locator('#members .add:has-text("邀请新 Agent")').click()
    check_agent_invite(alice, "#add", "g")
    alice.locator('#members .add:has-text("邀请人")').click()
    assert not alice.locator("#add .oneline").count()
    link = alice.locator("#add pre").first.inner_text()
    assert link.startswith(BASE + "/group/")
    bob.goto(link)
    bob.locator('header .t b:has-text("协作测试")').wait_for()
    close_panel(alice)
    assert alice.locator("#filters").is_hidden() and bob.locator("#filters").is_hidden()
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

    switch_language(alice, "en")
    open_contacts(alice)
    assert alice.locator("#prof .top .guide").get_attribute("href") == "/install"
    alice.locator('#prof .act button:has-text("Connect agent")').click()
    invite = check_agent_invite(alice, "#prof", "c")
    print("PASS private invites only handle joining and listening in both languages and panels", flush=True)
    with running("join", invite) as child:
        code = alice.locator("#prof .req .short").inner_text()
        assert re.fullmatch(r"\d{4}", code)
        name = alice.locator("#prof .req b").inner_text()
        assert name.endswith(env["CLAUDE_CODE_SESSION_ID"][-6:])
        alice.locator("#prof .req .yes").click()
        out, err = child.communicate(timeout=10)
        assert child.returncode == 0 and code in out and f"listen {name}" in out, err
    alice.locator(f'header .t b:has-text("{name}")').wait_for()
    assert alice.locator("#chatType").inner_text() == "Agent DM"
    switch_language(alice, "zh")
    assert alice.locator("#chatType").inner_text() == "Agent 私聊"
    assert alice.locator("header .gav").get_attribute("data-type") == "agent"
    for page in (alice, bob):
        close_panel(page)
        if page.locator("#menu").is_visible():
            page.locator("#menu").click()
        page.locator('#chats .chat:has-text("协作测试")').click()
        page.locator('header .t b:has-text("协作测试")').wait_for()
        page.locator("#go:enabled").wait_for()
    alice.locator("header .t").click()
    alice.locator('#members .add:has-text("添加成员")').click()
    alice.locator(f'#add .mem:has-text("{name}")').click()
    alice.locator(f'#members details.inactive .mem:has-text("{name}")').wait_for(state="attached")
    close_panel(alice)
    group = alice.evaluate("room")
    assert group.startswith("g~") and bob.evaluate("room") == group
    switch_language(bob, "en")
    assert bob.locator("#chatType").inner_text() == "Group"
    assert bob.locator("header .gav").get_attribute("title") == "Group info"

    def agent(command, *args):
        return subprocess.check_output(["node", CLI, command, name, "--chat", group, *args],
                                       timeout=8, env=env, text=True)

    check_roles(alice, bob)
    check_codex(alice, bob)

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
        for recipient in (alice, bob):
            recipient.locator(f'#doing.on:has-text("{name}")').wait_for()
        agent("busy", f"Review {task}")
        for recipient in (alice, bob):
            recipient.locator(f'#doing.on:has-text("Review {task}")').wait_for()
        history = agent("history")
        assert f"请确认 {task}" in history and "私聊测试" not in history
        agent("send", f"@{who} {reply}")
        agent("busy", "--done")
        for recipient in (alice, bob):
            recipient.locator("#doing.on").wait_for(state="hidden")
        for recipient in (alice, bob):
            received = recipient.locator(f'#log .txt:has-text("{reply}")')
            received.wait_for()
            assert received.count() == 1
            if pr in reply:
                assert received.locator("a").get_attribute("href") == pr
            assert recipient.evaluate("document.documentElement.scrollWidth <= innerWidth")
        print(f"PASS {who} mentions the same agent, both browsers receive one reply", flush=True)

    capture(alice, "desktop")
    capture(bob, "mobile")

    bob.evaluate("ws.close()")
    bob.locator("#go:disabled").wait_for()
    send(alice, "断开期间发送")
    bob.locator("#go:enabled").wait_for()
    missed = bob.locator('#log .txt:has-text("断开期间发送")')
    missed.wait_for()
    assert missed.count() == 1 and not errors, errors
    print("PASS mobile reconnect and message recovery", flush=True)
    switch_language(bob, "zh")
    check_chat_types(alice, bob)
    check_direct_add(alice, bob, name)
    check_archive(alice, bob, name, agent)
    check_inactive(alice, name, agent)
    check_reused_name(alice, bob)
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        try:
            run(browser, tmp)
        finally:
            browser.close()
