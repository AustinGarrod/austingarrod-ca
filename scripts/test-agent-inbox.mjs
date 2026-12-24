import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  pairing,
  permission,
  decision,
  browserCode,
  encode,
  startPairing,
  checkPairing,
} from "../apps/agent-inbox-helper/protocol.mjs";
import { unpackInvitation } from "../src/utilities/agent-inbox/pairing.ts";
import { claudeAnswers, claudeQuestions } from "../src/utilities/agent-inbox/claude.ts";

// Use the real settings UI and account database, with a local stand-in for the
// browser's push provider. PHP delivery is exercised separately with a PSR mock.
async function checkPushControls(page, click, user, fixture) {
  await page.evaluate(async () => {
    const encodeKey = (buffer) =>
      btoa(String.fromCharCode(...new Uint8Array(buffer)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const data = {
      endpoint: "https://fcm.googleapis.com/fcm/send/local-inbox-fixture",
      expirationTime: null,
      keys: {
        auth: encodeKey(crypto.getRandomValues(new Uint8Array(16))),
        p256dh: encodeKey(await crypto.subtle.exportKey("raw", pair.publicKey)),
      },
    };
    let subscription = null;
    PushManager.prototype.getSubscription = async () => subscription;
    PushManager.prototype.subscribe = async (options) => {
      if (!options.userVisibleOnly || !/^[\w-]{87}$/.test(options.applicationServerKey))
        throw new Error("Missing Web Push key");
      subscription = {
        toJSON: () => data,
        unsubscribe: async () => {
          subscription = null;
          return true;
        },
      };
      return subscription;
    };
  });
  const devices = () =>
    page.evaluate(async (id) => {
      const res = await fetch("/api/v1/inbox.php", { headers: { "X-Account-ID": id } });
      return (await res.json()).devices;
    }, user.id);
  await click("Enable notifications");
  await page.getByText("Notification settings saved.").waitFor();
  const first = await devices();
  assert.equal(first.length, 1);
  assert.ok(JSON.parse(first[0].prefs).includes("progress"));
  await click("Settings");
  await page.getByRole("checkbox", { name: "Progress updates" }).uncheck();
  await click("Save notification settings");
  await page.getByText("Notification settings saved.").waitFor();
  const saved = await devices();
  assert.equal(saved.length, 1);
  assert.deepEqual(JSON.parse(saved[0].prefs), ["question", "permission", "complete", "blocked"]);
  await click("Send a test");
  await page.getByText(/retry automatically/).waitFor();
  await click("Send a test");
  await page.getByText(/push service accepted the test/).waitFor();
  assert.deepEqual(fixture.targets, [saved[0].id, saved[0].id]);
  await click("Remove device");
  await page.locator("dialog #confirm").click();
  await page.locator("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Enable notifications" }).waitFor();
  assert.deepEqual(await devices(), []);
  assert.equal(
    await page.evaluate(async () => (await navigator.serviceWorker.ready).pushManager.getSubscription()),
    null,
  );
  // Hold the next read so a fast tap can never hit a stale approval button.
  const pending = Promise.withResolvers();
  fixture.pause = pending.promise;
  try {
    await page.getByRole("button", { name: /^Inbox/ }).click();
    await page.getByText("Loading messages…").waitFor();
    assert.equal(await page.locator("#feed button").count(), 0);
  } finally {
    fixture.pause = null;
    pending.resolve();
  }
  await page.getByRole("button", { name: "Approve", exact: true }).waitFor();
}

export async function testInbox({
  connect,
  users,
  browser,
  rpc,
  rpcBody,
  tool,
  origin,
  request,
  browserHeaders,
  config,
  writeConfig,
  root,
}) {
  const app = "agent-inbox",
    endpoint = "/api/v1/inbox.php";
  const writer = await connect(users.one, app, "write"),
    reader = await connect(users.one, app, "read");
  const other = await connect(users.two, app, "write");
  const call = (name, fields, err) => tool(app, writer, name, fields, err);
  const methods = async (method, params) =>
    (await rpcBody(await rpc(app, writer.access_token, method, params))).result;
  assert.deepEqual((await methods("tools/list")).tools.map((t) => t.name).sort(), [
    "ask",
    "cancel_question",
    "get_reply",
    "notify",
    "wait_for_reply",
  ]);
  const discovery = await rpcBody(
    await rpc(
      app,
      writer.access_token,
      "server/discover",
      {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "server/discover" },
    ),
  );
  assert.ok(discovery.result.capabilities.extensions["io.modelcontextprotocol/skills"]);
  assert.ok(discovery.result.capabilities.resources);
  const uri = "skill://agent-inbox/SKILL.md";
  const modern = async (method, params = {}) =>
    rpcBody(
      await rpc(
        app,
        writer.access_token,
        method,
        {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
        {
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": method,
          ...(method === "resources/read" ? { "Mcp-Name": params.uri } : {}),
        },
      ),
    );
  const { result: direct } = await modern("skills/get", { uri });
  const { result: list } = await modern("skills/list");
  const { result: read, error: readError } = await modern("resources/read", { uri });
  assert.ok(read, JSON.stringify(readError));
  for (const result of [direct, list, read]) {
    assert.equal(result.resultType, "complete");
    assert.equal(result.ttlMs, 0);
    assert.equal(result.cacheScope, "private");
  }
  assert.deepEqual(direct.skill, list.skills[0]);
  assert.equal((await modern("skills/get", { uri: "skill://other/SKILL.md" })).error.code, -32602);
  const text = read.contents[0].text;
  assert.match(text, /verified/);
  assert.equal(text, (await methods("resources/read", { uri })).contents[0].text);
  assert.deepEqual(direct.skill.resources, [
    {
      uri,
      size: Buffer.byteLength(text),
      digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
    },
  ]);
  assert.equal(
    (await rpc(app, reader.access_token, "tools/call", { name: "notify", arguments: {} })).status,
    403,
  );
  const input = {
    requestId: randomUUID(),
    project: "Sandbox",
    task: "Check the release notes",
    mode: "approval",
    message: "Publish the reviewed notes to the test workspace?",
  };
  const question = await call("ask", input);
  assert.deepEqual(await call("ask", input), question);
  await call("ask", { ...input, message: "Different question" }, "unavailable");
  const ref = { id: question.id, requestId: input.requestId };
  await tool(app, other, "get_reply", ref, "unavailable");
  await tool(app, reader, "get_reply", ref, "unavailable");
  assert.equal((await call("get_reply", ref)).state, "pending");
  const choices = await Promise.all(
    [
      { mode: "choice", choices: ["Morning", "Afternoon"], answer: "Afternoon" },
      { mode: "yes-no", answer: "Yes" },
      { mode: "text", answer: "Use the shorter version." },
    ].map(async ({ answer, ...args }) => {
      const sent = await call("ask", {
        ...input,
        ...args,
        requestId: randomUUID(),
        message: "Choose " + args.mode + ".",
      });
      return { id: sent.id, requestId: sent.requestId, mode: args.mode, answer };
    }),
  );
  const second = await call("ask", {
    ...input,
    requestId: randomUUID(),
    mode: "choice",
    choices: ["First", "Second"],
  });
  assert.equal(
    (await call("cancel_question", { id: second.id, requestId: second.requestId })).state,
    "cancelled",
  );
  await call("notify", {
    project: "Sandbox",
    task: "Local build",
    message: "All checks passed.",
    event: "complete",
    requestId: randomUUID(),
  });
  const otherList = await request(endpoint, { headers: browserHeaders(users.two) });
  assert.deepEqual((await otherList.json()).items, []);
  const post = (body, user = users.one, csrf) =>
    request(endpoint, {
      method: "POST",
      headers: { ...browserHeaders(user, "", csrf), Origin: config.allowedOrigin },
      body: JSON.stringify(body),
    });
  assert.equal((await post({ action: "reply", id: question.id, answer: "Approve" }, users.two)).status, 409);
  assert.equal((await post({ action: "register" }, users.one, "bad")).status, 403);
  assert.equal((await post({ action: "reply", id: question.id, answer: "Unexpected" })).status, 422);
  assert.equal(
    (await post({ action: "subscribe", events: [], subscription: { endpoint: "https://localhost/" } }))
      .status,
    422,
  );
  let helper = await pairing("Codex");
  const helperPost = (body, token = helper.token) =>
    request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
  const relay = async (body) => {
    const result = await helperPost(body);
    assert.equal(result.status, 200, body.action);
    return result.json();
  };

  const local = origin.replace("127.0.0.1", "localhost");
  const path = local + "/utilities/agent-inbox/";
  const ctx = await browser.browserType().launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    viewport: { width: 390, height: 844 },
  });
  const out = join(root, "output/agent-inbox");
  mkdirSync(out, { recursive: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (e) => console.error(e.message));
  const cdp = await ctx.newCDPSession(page);
  const workers = [];
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => workers.push(...e.registrations));
  await cdp.send("ServiceWorker.enable");
  await ctx.grantPermissions(["notifications"], { origin: local });
  await cdp.send("WebAuthn.enable");
  const addAuthenticator = () =>
    cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
  const { authenticatorId } = await addAuthenticator();
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
  let lastFinish;
  page.on("request", (req) => {
    if (req.url().endsWith(endpoint) && req.method() === "POST" && req.postDataJSON().action === "finish")
      lastFinish = req.postDataJSON();
  });
  const fixture = { targets: [], pause: null, secondKey: false };
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== local) return route.abort();
    if (url.pathname === endpoint) {
      if (req.method() === "GET" && fixture.pause) await fixture.pause;
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        if (body.action === "test-push") {
          fixture.targets.push(body.id);
          return route.fulfill({ json: { delivery: fixture.targets.length === 1 ? "retry" : "accepted" } });
        }
        if (body.action === "register" && body.permit) {
          await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
          await addAuthenticator();
          fixture.secondKey = true;
        }
      }
    }
    return route.continue();
  });
  config.allowedOrigin = local;
  writeConfig();
  try {
    await page.goto(path);
    await page.getByText("Take your tasks with you.").waitFor();
    await page.screenshot({ path: join(out, "sign-in.png"), fullPage: true });
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), path);
    assert.equal(await page.evaluate(() => Notification.permission), "granted");
    const registration = workers.find((r) => r.scopeURL === path);
    assert.ok(registration);
    const worker = ctx.serviceWorkers().find((w) => w.url() === path + "sw.js");
    assert.ok(worker);
    // Headless Chromium can discard OS notifications before getNotifications returns.
    // Capture the exact call, still awaiting the real showNotification promise.
    await worker.evaluate(() => {
      const show = self.registration.showNotification.bind(self.registration);
      self.registration.showNotification = async (title, options) => {
        try {
          await show(title, options);
        } catch (e) {
          self.observed = [e.name, e.message];
          return;
        }
        self.observed = [title, options.body, options.data];
      };
    });
    await cdp.send("ServiceWorker.deliverPushMessage", {
      origin: local,
      registrationId: registration.registrationId,
      data: JSON.stringify({
        agent: "Codex",
        event: "question",
        id: question.id,
        message: "private-message",
      }),
    });
    const alert = await worker.evaluate(async () => {
      for (let i = 0; i < 80; i++) {
        if (self.observed) return self.observed;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return null;
    });
    assert.deepEqual(alert, ["Codex", "Question", { id: question.id }]);
    const signedOutScan = await startPairing(["Codex"]);
    await page.goto(path + new URL(signedOutScan.url).hash);
    await page.getByText("Sign in here, then scan the QR code on your computer again.").waitFor();
    assert.equal(new URL(page.url()).hash, "");
    assert.ok(!(await page.locator("#sign-in").getAttribute("href")).includes(signedOutScan.invitation.secret));
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await ctx.addCookies([
      {
        name: "__Host-ag-session",
        value: users.one.token,
        url: local.replace("http:", "https:") + "/",
        secure: true,
        httpOnly: true,
      },
    ]);
    await page.reload();
    await click("Add passkey");
    await page.getByText("Passkey added.").waitFor();
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: join(out, "feed-" + width + ".png"), fullPage: true });
    }
    await checkPushControls(page, click, users.one, fixture);
    await click("Approve");
    await click("Verify and send");
    await page.getByText("Verified reply · Approve").waitFor();
    const replay = await post(lastFinish);
    assert.equal(replay.status, 409);
    assert.equal((await post({ action: "register" })).status, 403);
    // Add a second authenticator only after the original passkey verifies the
    // enrollment. All remaining replies must work with this new passkey alone.
    await click("Settings");
    await click("Add passkey");
    await page.getByRole("button", { name: "Remove passkey" }).nth(1).waitFor();
    assert.ok(fixture.secondKey);
    await page.getByRole("button", { name: /^Inbox/ }).click();
    await page.locator("#feed").waitFor({ state: "visible" });
    for (const { mode, answer } of choices) {
      if (mode === "text") {
        await click("Reply");
        await page.getByLabel("Your reply").fill(answer);
      } else await click(answer);
      await click("Verify and send");
      await page.getByText("Verified reply · " + answer).waitFor();
    }

    await page.goto(path + "#pair=" + encode(helper.invite).toString("base64url"));
    await click("Verify pairing");
    await page.locator("dialog pre").waitFor();
    const linked = await relay({ action: "paired" });
    assert.equal(await page.locator("dialog pre").textContent(), browserCode(linked, helper.invite, local));
    assert.throws(() =>
      browserCode({ ...linked, browser: helper.invite.helper.encrypt }, helper.invite, local),
    );
    assert.throws(() =>
      browserCode({ ...linked, proof: { ...linked.proof, signature: "bad" } }, helper.invite, local),
    );
    assert.throws(() => browserCode(linked, { ...helper.invite, tokenHash: "different" }, local));
    assert.throws(() => browserCode(linked, helper.invite, "https://example.com"));
    await click("Done");
    assert.equal(await page.locator("dialog").isVisible(), false);
    const pair = { ...linked, agent: "Codex", keys: helper.keys };
    const prompt = await permission(pair, {
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command: "echo local-only" },
      session_id: "test",
      cwd: "C:/sandbox",
    });
    assert.ok(!prompt.envelope.includes("local-only"));
    const { id } = await relay(prompt);
    await page.goto(path + "#" + id);
    await click("Review request");
    await page.locator("dialog pre").filter({ hasText: "echo local-only" }).waitFor();
    await page.screenshot({ path: join(out, "permission.png") });
    await click("Allow once");
    await click("Verify and allow once");
    await page.getByText(/Decision sent/).waitFor();
    const { receipt } = await relay({ action: "check", id });
    await assert.rejects(decision(pair, { ...prompt, envelope: prompt.envelope + "X" }, id, receipt, local));
    await assert.rejects(decision(pair, prompt, id, { ...receipt, signature: "invalid" }, local));
    await assert.rejects(decision(pair, { ...prompt, deadline: 0 }, id, receipt, local));
    const approved = await decision(pair, prompt, id, receipt, local);
    assert.deepEqual(approved.hookSpecificOutput.decision, { behavior: "allow" });
    await assert.rejects(decision(pair, prompt, id, receipt, local), /Unknown request/);
    await relay({ action: "close", id });
    const denyPrompt = await permission(pair, {
      hook_event_name: "PermissionRequest",
      tool_name: "Bash",
      tool_input: { command: "echo deny" },
      session_id: "test",
      cwd: "C:/sandbox",
    });
    const denied = await relay(denyPrompt);
    await page.goto(path + "#" + denied.id);
    await click("Review request");
    await click("Deny");
    await click("Verify and deny");
    await page.getByText(/Decision sent/).waitFor();
    const deniedReceipt = (await relay({ action: "check", id: denied.id })).receipt;
    assert.equal(deniedReceipt.answer.length, receipt.answer.length);
    assert.equal(
      (await decision(pair, denyPrompt, denied.id, deniedReceipt, local)).hookSpecificOutput.decision
        .behavior,
      "deny",
    );
    await relay({ action: "close", id: denied.id });
    await click("Settings");
    await page.getByText("How to review your hooks").click();
    await page.locator("#pairs").getByText(/Settings → Hooks/).waitFor();
    assert.equal(await page.locator("#pairs").getByText(/Claude Code/).count(), 0);
    await page.screenshot({ path: join(out, "settings.png"), fullPage: true });
    await click("Unpair");
    await page.locator("#confirm").click();
    await page.locator("#review").waitFor({ state: "hidden" });
    assert.equal(
      (
        await request(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + helper.token },
          body: '{"action":"paired"}',
        })
      ).status,
      401,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    helper = await pairing("Claude Code");
    await page.goto(path + "#pair=" + encode(helper.invite).toString("base64url"));
    await click("Verify pairing");
    await page.locator("dialog pre").waitFor();
    const claude = { ...(await relay({ action: "paired" })), agent: "Claude Code", keys: helper.keys };
    assert.equal(await page.locator("dialog pre").textContent(), browserCode(claude, helper.invite, local));
    await click("Done");
    assert.equal(await page.locator("dialog").isVisible(), false);
    async function interactive(tool_name, tool_input, respond) {
      const message = await permission(claude, {
        hook_event_name: "PermissionRequest",
        tool_name,
        tool_input,
        session_id: "test",
        cwd: "C:/sandbox",
      });
      assert.ok(!JSON.stringify(message).includes("Local-only"));
      const { id } = await relay(message);
      await page.goto(path + "#" + id);
      await click("Review request");
      await respond();
      await page.getByText(/Decision sent/).waitFor();
      const { receipt } = await relay({ action: "check", id });
      assert.equal(receipt.answer.length, deniedReceipt.answer.length);
      const outcome = await decision(claude, message, id, receipt, local);
      await relay({ action: "close", id });
      return outcome.hookSpecificOutput.decision;
    }
    const questions = [
      { question: "Local-only colour?", header: "Colour", options: [{ label: "Blue" }, { label: "Red" }] },
      {
        question: "Which days?",
        header: "Days",
        options: [{ label: "Monday" }, { label: "Friday" }],
        multiSelect: true,
      },
      { question: "Where?", header: "Location", options: [{ label: "Home" }, { label: "Office" }] },
    ];
    assert.throws(() => claudeQuestions({ questions: [questions[0], questions[0]] }));
    for (const bad of [[2], [0, 1], [0, 0], [-1], [], " "]) {
      assert.throws(() => claudeAnswers(questions, [bad, [0], [0]]));
    }
    const interaction = await interactive("AskUserQuestion", { questions }, async () => {
      await click("Review answers");
      await page.getByText("Select an answer for each question.").waitFor();
      for (const label of ["Red", "Monday", "Friday"]) await page.getByLabel(label, { exact: true }).check();
      await page.getByLabel("Custom answer 3").fill("Library");
      await page.screenshot({ path: join(out, "claude-questions.png") });
      await click("Review answers");
      await page.getByText("Monday, Friday", { exact: true }).waitFor();
      await click("Verify and send");
    });
    assert.deepEqual(interaction, {
      behavior: "allow",
      updatedInput: {
        questions,
        answers: {
          "Local-only colour?": "Red",
          "Which days?": "Monday, Friday",
          "Where?": "Library",
        },
      },
    });
    const fullPlan = { plan: "Local-only example\n\nRun the tests.", planFilePath: "C:/sandbox/plan.md" };
    await assert.rejects(
      interactive("ExitPlanMode", {}, () => {}),
      /complete plan/,
    );
    const planResult = await interactive("ExitPlanMode", fullPlan, async () => {
      await page.locator("dialog > #review-body > pre").filter({ hasText: "Local-only example" }).waitFor();
      await click("Approve plan");
      await click("Verify and approve plan");
    });
    assert.deepEqual(planResult, { behavior: "allow", updatedInput: fullPlan });

    // One QR and one WebAuthn ceremony, with separate trust records for both clients.
    const scan = async (agents) => {
      const session = await startPairing(agents);
      const { invitation, helpers, url } = session;
      const fragment = new URL(url).hash;
      assert.ok(fragment.length < 650);
      const parsed = unpackInvitation(fragment.slice(6));
      assert.deepEqual(
        parsed.invites.map((i) => i.agent),
        agents,
      );
      helper = helpers[0];
      const id = helper.invite.id;
      const posts = [];
      const capture = (req) => {
        if (req.url().endsWith(endpoint) && req.method() === "POST") posts.push(req.postDataJSON());
      };
      page.on("request", capture);
      await page.goto(path + fragment);
      await page.getByText("Pair " + agents.join(" and ") + "?").waitFor();
      assert.equal(new URL(page.url()).hash, "");
      await click("Verify with passkey");
      await page.locator(".pair-number").waitFor();
      page.off("request", capture);
      assert.equal(posts.filter((post) => post.action === "finish").length, 1);
      assert.ok(!JSON.stringify(posts).includes(invitation.secret));
      assert.ok(!helpers.some((h) => JSON.stringify(posts).includes(h.token)));
      assert.equal(await page.locator("dialog :is(input, textarea)").count(), 0);
      assert.ok(
        await page.evaluate(
          () => document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth,
        ),
      );
      const info = { action: "pair-info", id };
      const linked = await relay(info);
      const checked = await checkPairing(session, linked, local);
      assert.equal(await page.locator(".pair-number").textContent(), checked.number);
      assert.match(checked.number, /^\d{3} \d{3}$/);
      assert.equal((await helperPost({ action: "paired" })).status, 401);
      assert.equal((await post(posts.find((p) => p.action === "pair-ready"))).status, 409);
      assert.equal((await (await post({ action: "pair-state", id }, users.two)).json()).state, "closed");
      return { session, linked, id, checked, info, input: posts.find((p) => p.action === "pair-set") };
    };
    const dual = await scan(["Codex", "Claude Code"]);
    const { session: batch, linked: both, checked, info } = dual;
    await page.screenshot({ path: join(out, "pair-match.png") });
    assert.notDeepEqual(checked.records[0].browser, checked.records[1].browser);
    assert.notEqual(checked.records[0].token, checked.records[1].token);
    assert.notDeepEqual(checked.records[0].keys, checked.records[1].keys);
    assert.equal((await helperPost(info, batch.helpers[1].token)).status, 409);
    await assert.rejects(checkPairing(batch, { ...both, browsers: both.browsers.toReversed() }, local));
    await assert.rejects(checkPairing(batch, { ...both, keyId: "other" }, local));
    await assert.rejects(
      checkPairing(batch, { ...both, proof: { ...both.proof, seal: "A".repeat(43) } }, local),
    );
    await assert.rejects(
      checkPairing({ ...batch, invitation: { ...batch.invitation, secret: "A".repeat(43) } }, both, local),
    );
    await assert.rejects(
      checkPairing({ ...batch, invitation: { ...batch.invitation, expires: Date.now() - 1 } }, both, local),
    );
    await assert.rejects(checkPairing(batch, both, "https://example.com"));
    const accept = { action: "pair-accept", id: dual.id, seal: checked.seal };
    assert.equal((await helperPost({ ...accept, seal: "bad" })).status, 409);
    assert.deepEqual(await relay(accept), { paired: true });
    assert.equal((await helperPost(accept)).status, 409);
    assert.equal((await post(dual.input)).status, 409);
    await page.getByText("Codex and Claude Code paired", { exact: true }).waitFor();
    await page.locator("#review-body").getByText(/Settings → Hooks/).waitFor();
    await page.locator("#review-body").getByText("In Claude Code, open /hooks.").waitFor();
    await page.screenshot({ path: join(out, "pair-next-steps.png") });
    // Open a direct link while the confirmation is still visible on the phone.
    for (const record of checked.records) {
      helper = record;
      assert.equal((await relay({ action: "paired" })).id, record.id);
      const prompt = await permission(record, {
        hook_event_name: "PermissionRequest",
        tool_name: "Bash",
        tool_input: { command: "echo offline-" + record.agent },
        session_id: "scan-test",
        cwd: "C:/sandbox",
      });
      const { id: messageId } = await relay(prompt);
      await page.goto(path + "#" + messageId);
      await page.locator("dialog").waitFor({ state: "hidden" });
      await click("Review request");
      await page
        .locator("dialog pre")
        .filter({ hasText: "echo offline-" + record.agent })
        .waitFor();
      await click("Deny");
      await click("Verify and deny");
      await page.getByText(/Decision sent/).waitFor();
      const { receipt } = await relay({ action: "check", id: messageId });
      assert.equal(
        (await decision(record, prompt, messageId, receipt, local)).hookSpecificOutput.decision.behavior,
        "deny",
      );
      await relay({ action: "close", id: messageId });
      assert.equal((await post({ action: "unpair", id: record.id })).status, 200);
      assert.equal((await helperPost({ action: "paired" })).status, 401);
    }
    const single = await scan(["Claude Code"]);
    assert.deepEqual(await relay({ action: "pair-decline", id: single.id, seal: single.checked.seal }), {
      paired: false,
    });
    await page.getByText("Pairing stopped", { exact: true }).waitFor();
    assert.equal((await helperPost({ action: "paired" })).status, 401);
    assert.equal(
      (await helperPost({ action: "pair-accept", id: single.id, seal: single.checked.seal })).status,
      409,
    );
    assert.equal(
      (await post({ ...single.input, pairs: [...single.input.pairs, ...single.input.pairs] })).status,
      422,
    );
    assert.equal((await post({ ...single.input, expires: Date.now() - 5000 })).status, 422);
  } catch (error) {
    console.error(
      "Inbox browser status",
      await page.locator("#status").textContent(),
      await page.locator("#review-status").textContent(),
    );
    await page.screenshot({ path: join(out, "failure.png"), fullPage: true });
    throw error;
  } finally {
    config.allowedOrigin = origin;
    writeConfig();
    await ctx.close();
  }
  for (const { id, requestId, answer } of choices) {
    assert.equal((await call("get_reply", { id, requestId })).receipt.answer, answer);
  }
  const { receipt } = await call("wait_for_reply", ref);
  assert.equal(receipt.verified, true);
  assert.equal(receipt.answer, "Approve");
  assert.deepEqual(receipt.question, input);
  assert.equal((await call("cancel_question", ref)).state, "answered");
  console.log(
    "Agent Inbox passed authenticated MCP, account isolation, deduplication, passkeys, encrypted native approvals and replay checks.",
  );
}
