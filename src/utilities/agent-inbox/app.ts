import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import {
  accountHref,
  refreshSession,
  subscribeSession,
  type AccountSession,
} from "../../../packages/accounts/client";
import { assistantRequest, type AssistantConnection } from "../accounts/assistant-client";
import { forget, pairBrowser, pairSet, parseInvite, readPrompt, visibleText, type Pair } from "./native";
import type { Invitation } from "./pairing";
import { claudeAnswers, type Selection } from "./claude";

const events = {
  question: "Questions",
  permission: "Permission requests",
  complete: "Completed tasks",
  blocked: "Blocked tasks",
  progress: "Progress updates",
};
const labels = {
  test: "Test notification",
  question: "Question",
  permission: "Permission request",
  complete: "Task complete",
  blocked: "Blocked",
  progress: "Progress",
};
interface Message {
  id: string;
  source: string;
  agent: string;
  created: number;
  deadline: number;
  kind: keyof typeof labels;
  state: string;
  answer?: string;
  data: {
    project: string;
    task: string;
    message: string;
    mode: string;
    choices?: string[];
    envelope?: string;
    requestId: string;
  };
}
interface Entry {
  id: string;
  created: number;
}
interface Inbox {
  items: Message[];
  keys: Entry[];
  pairs: Pair[];
  more: boolean;
  vapid: string | null;
  pushStatus: "storage" | "busy" | "keys" | "setup" | null;
  devices: (Entry & { currentSession: number; prefs: string })[];
}
type Result = { permit: string; pem: string; keyId: string; signature?: string };
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const review = el<HTMLDialogElement>("review"),
  confirm = el<HTMLButtonElement>("confirm"),
  dismiss = el<HTMLButtonElement>("dismiss"),
  feed = el("feed");
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = cls;
  return element;
};
const date = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const status = (s: string) => {
  el("status").textContent = s;
};
const errorText = (error: unknown) =>
  error instanceof Error && error.name === "Error"
    ? error.message
    : "Could not complete that action. Check your connection and try again.";
let session: AccountSession,
  snapshot: Inbox | undefined,
  connected: AssistantConnection[] = [],
  serial = 0,
  offset = 0;
let busy = false,
  currentDevice = "",
  activeUser = "",
  registration: ServiceWorkerRegistration | undefined;
let invitation = location.hash.startsWith("#pair=") ? location.hash.slice(6) : "";
if (invitation) history.replaceState(null, "", location.pathname);
const focusId = () => (/^#[0-9a-f-]{36}$/.test(location.hash) ? location.hash.slice(1) : "");
function ensure(user: string) {
  if (!user || activeUser !== user) throw new Error("Your account changed. Reload the inbox.");
}
async function api<T>(body?: object, query = ""): Promise<T> {
  const user = activeUser;
  ensure(user);
  const response = await fetch("/api/v1/inbox.php" + query, {
    cache: "no-store",
    credentials: "same-origin",
    method: body ? "POST" : "GET",
    headers: {
      "X-Account-ID": user,
      ...(body ? { "X-CSRF-Token": session.csrfToken, "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  ensure(user);
  if (!response.ok) {
    if (response.status === 401 || data.error?.code === "account_changed") {
      clear();
      void refreshSession().catch(() => {});
    }
    throw new Error(data.error?.message ?? "Inbox unavailable.");
  }
  return data;
}
async function act(work: () => Promise<void> | void) {
  if (busy) return;
  busy = true;
  status("");
  try {
    await work();
  } catch (error) {
    if (review.open) el("review-status").textContent = errorText(error);
    else status(errorText(error));
  } finally {
    busy = false;
  }
}
function button(label: string, click: () => void | Promise<void>, cls = "") {
  const b = node("button", label, cls);
  b.type = "button";
  b.onclick = () => void act(click);
  return b;
}
function modal(title: string, details: HTMLElement[], action: string, send: () => Promise<void>) {
  const user = activeUser;
  el("review-title").textContent = title;
  el("review-body").replaceChildren(...details);
  el("review-status").textContent = "";
  confirm.hidden = false;
  confirm.textContent = action;
  dismiss.textContent = "Cancel";
  dismiss.classList.remove("dark");
  confirm.onclick = () =>
    void act(async () => {
      ensure(user);
      confirm.disabled = true;
      dismiss.disabled = true;
      try {
        await send();
        ensure(user);
        if (!confirm.hidden) review.close();
        await refresh();
      } finally {
        confirm.disabled = false;
        dismiss.disabled = false;
      }
    });
  if (!review.open) review.showModal();
  review.scrollTop = 0;
}
dismiss.onclick = () => {
  if (!busy) review.close();
};
review.oncancel = (event) => {
  if (busy) event.preventDefault();
};
review.onclose = () => {
  if (review.open) return;
  el("review-body").replaceChildren();
  confirm.onclick = null;
};
async function verify(
  action: string,
  fields: object = {},
  expected?: string | ((nonce: string) => Promise<string>),
): Promise<Result> {
  const user = activeUser;
  if (!window.PublicKeyCredential)
    throw new Error("This browser cannot verify passkeys. Use a supported browser.");
  const { challengeId, options, nonce } = await api<{
    challengeId: string;
    nonce?: string;
    options: PublicKeyCredentialCreationOptionsJSON | PublicKeyCredentialRequestOptionsJSON;
  }>({ action, ...fields });
  const challenge = typeof expected === "function" ? await expected(nonce ?? "") : expected;
  if (expected !== undefined && options.challenge !== challenge)
    throw new Error("Request changed. Close this prompt and refresh.");
  const credential =
    action === "register"
      ? await startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON })
      : await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
  ensure(user);
  const result = await api<Result>({ action: "finish", challengeId, credential });
  if (action === "pair" || action === "pair-set") {
    if (result.keyId !== credential.id || !("signature" in credential.response))
      throw new Error("Passkey changed. Start a new pairing.");
    // Only the assertion this browser actually made may confirm the scan.
    return { ...result, signature: credential.response.signature };
  }
  return result;
}
async function addKey() {
  const permit = snapshot?.keys.length ? (await verify("add-key")).permit : undefined;
  await verify("register", { permit });
  await refresh();
  status("Passkey added.");
}
el("add").onclick = () => void act(addKey);
function hookInstructions(pairs: { agent: string }[]) {
  const agents = new Set(pairs.map(({ agent }) => agent));
  const steps = [node("p", "On your computer, review the Agent Inbox hooks, then start a new session.")];
  if (agents.has("Codex"))
    steps.push(node("p", "In Codex, open Settings → Hooks or use /hooks in the CLI. Trust only the hooks you want."));
  if (agents.has("Claude Code")) steps.push(node("p", "In Claude Code, open /hooks."));
  return steps;
}
function followPairing(user: string, info: Invitation, label: string, state: HTMLElement) {
  const waiting = () => review.open && state.isConnected && activeUser === user;
  const check = async () => {
    if (!waiting()) return;
    try {
      const result = await api<{ state: "paired" | "waiting" | "closed" }>({
        action: "pair-state",
        id: info.invites[0].id,
      });
      if (!waiting()) return;
      if (result.state !== "waiting") {
        const paired = result.state === "paired";
        el("review-title").textContent = paired ? label + " paired" : "Pairing stopped";
        el("review-body").replaceChildren(
          node(
            "p",
            paired
              ? "You can review encrypted permission requests here. Verify each decision with your passkey."
              : "This computer didn’t connect. Start pairing again to get a new QR code.",
          ),
        );
        if (paired) el("review-body").append(...hookInstructions(info.invites));
        dismiss.textContent = "Done";
        dismiss.classList.add("dark");
        if (!paired) await Promise.all(info.invites.map(({ id }) => forget(user, id)));
        if (activeUser === user) await refresh();
        return;
      }
      state.textContent = "Waiting for your computer…";
    } catch {
      if (waiting()) state.textContent = "Reconnecting to check the pairing…";
    }
    if (!waiting()) return;
    if (Date.now() >= info.expires) {
      el("review-title").textContent = "Check your computer";
      el("review-body").replaceChildren(node("p", "If pairing didn’t finish, scan a new QR code."));
      return;
    }
    window.setTimeout(check, 2000);
  };
  window.setTimeout(check, 1500);
}

function pairing() {
  const text = invitation;
  invitation = "";
  const info = parseInvite(text);
  const user = activeUser;
  if ("invites" in info) {
    const label = info.invites.map(({ agent }) => agent).join(" and ");
    modal(
      "Pair " + label + "?",
      [
        node(
          "p",
          "Continue only if you just scanned your own computer. This browser will receive encrypted permission requests.",
        ),
        node("p", "Verify with your passkey, then check that both screens show the same number."),
      ],
      "Verify with passkey",
      async () => {
        const number = await pairSet(
          user,
          info,
          (pairs, expected) => {
            ensure(user);
            return verify("pair-set", { pairs, expires: info.expires }, expected);
          },
          (id, seal) => {
            ensure(user);
            return api<void>({ action: "pair-ready", id, seal });
          },
        );
        ensure(user);
        const state = node("p", "Waiting for your computer…", "pair-state");
        state.setAttribute("role", "status");
        el("review-title").textContent = "Check both screens";
        el("review-body").replaceChildren(
          node("p", label),
          node("div", number, "pair-number"),
          node("p", "If the numbers match, confirm on your computer. If they differ, cancel there."),
          state,
        );
        confirm.hidden = true;
        dismiss.textContent = "Close";
        followPairing(user, info, label, state);
      },
    );
    return;
  }
  // A v1 helper still requires the original complete fingerprint.
  modal(
    "Pair " + info.agent + "?",
    [
      node(
        "p",
        "Only continue if you started this pairing on your own computer. It can send encrypted permission requests to this browser.",
      ),
    ],
    "Verify pairing",
    async () => {
      const code = await pairBrowser(user, info, (pair, expected) => verify("pair", { pair }, expected));
      ensure(user);
      el("review-body").replaceChildren(
        node(
          "p",
          "This older helper needs the five groups below. Enter them on your computer only. The latest helper lets you confirm with a click.",
        ),
        node("pre", code),
      );
      confirm.hidden = true;
      dismiss.textContent = "Done";
    },
  );
}
async function showNative(item: Message) {
  const user = activeUser;
  const native = await readPrompt(user, item);
  ensure(user);
  const { questions, plan } = native;
  const details = () => {
    const args = node("pre", native.display);
    if (!questions && !plan) return [args];
    const full = node("details");
    full.append(node("summary", "Exact tool arguments"), args);
    return plan ? [node("pre", plan), full] : [full];
  };
  function choose(allow: boolean, selections?: Selection[]) {
    const answers = allow && questions ? claudeAnswers(questions, selections ?? []) : null;
    const preview = answers
      ? Object.entries(answers).flatMap(([q, a]) => [
          node("p", visibleText(q), "message"),
          node("strong", visibleText(a), "message"),
        ])
      : [];
    modal(
      !allow
        ? "Deny this action?"
        : questions
          ? "Send these answers?"
          : plan
            ? "Approve this plan?"
            : "Allow this action once?",
      [node("p", item.agent + " · " + date(item.deadline)), ...preview, ...details()],
      !allow
        ? "Verify and deny"
        : questions
          ? "Verify and send"
          : plan
            ? "Verify and approve plan"
            : "Verify and allow once",
      async () => {
        const { answer, challenge } = await native.decide(allow ? "allow" : "deny", selections);
        ensure(user);
        await verify("reply", { id: item.id, answer }, challenge);
        status("Decision sent to the paired helper. Check the client for the outcome.");
      },
    );
  }
  const fields: HTMLElement[] = [];
  const readSelections = questions?.map((q, index) => {
    const group = node("fieldset");
    group.append(node("legend", visibleText(q.question)));
    if (q.multiSelect) group.append(node("p", "Choose one or more."));
    const other = node("textarea");
    other.rows = 2;
    other.maxLength = 240;
    other.setAttribute("aria-label", "Custom answer " + (index + 1));
    const inputs = q.options.map((option) => {
      const label = node("label");
      const input = node("input");
      input.type = q.multiSelect ? "checkbox" : "radio";
      input.name = "question-" + index;
      input.onchange = () => {
        other.value = "";
        el("review-status").textContent = "";
      };
      const body = node("span");
      body.append(node("strong", visibleText(option.label)));
      if (option.description) body.append(node("span", visibleText(option.description)));
      label.append(input, body);
      group.append(label);
      return input;
    });
    other.oninput = () => {
      el("review-status").textContent = "";
      if (other.value.trim())
        inputs.forEach((input) => {
          input.checked = false;
        });
    };
    other.placeholder = "Or enter a short answer";
    group.append(other);
    fields.push(group);
    return () => other.value.trim() || inputs.flatMap((input, i) => (input.checked ? [i] : []));
  });
  const controls = node("div", "", "actions");
  controls.append(
    button("Deny", () => choose(false)),
    button(
      questions ? "Review answers" : plan ? "Approve plan" : "Allow once",
      () =>
        choose(
          true,
          readSelections?.map((get) => get()),
        ),
      "dark",
    ),
  );
  modal(
    questions ? "Answer Claude Code" : plan ? "Review plan" : "Review permission",
    [node("p", item.agent + " · Expires " + date(item.deadline)), ...fields, ...details(), controls],
    "",
    async () => {},
  );
  confirm.hidden = true;
}
function reply(item: Message, answer?: string) {
  const { data } = item;
  const text = node("textarea");
  text.maxLength = 1000;
  text.rows = 4;
  text.setAttribute("aria-label", "Your reply");
  modal(
    "Reply to " + item.agent,
    [
      node("p", data.project + " / " + data.task),
      node("p", data.message, "message"),
      answer ? node("strong", answer) : text,
    ],
    "Verify and send",
    async () => {
      const value = answer ?? text.value.trim();
      if (!value) throw new Error("Enter a reply first.");
      text.readOnly = true;
      try {
        await verify("reply", { id: item.id, answer: value });
      } finally {
        text.readOnly = false;
      }
      status("Verified reply saved. The agent can now retrieve it.");
    },
  );
}
function card(item: Message) {
  const { data, kind, state } = item,
    pending = state === "pending";
  const article = node("article", "", state);
  article.id = item.id;
  const line = node("div", "", "line");
  line.append(node("span", item.agent + " / " + labels[kind], "meta"), node("time", date(item.created)));
  article.append(line);
  const actions = node("div", "", "actions");
  if (kind === "permission") {
    article.append(
      node("h3", "Encrypted request"),
      node("p", "Review on the paired browser by " + date(item.deadline) + "."),
    );
    actions.append(button("Review request", () => showNative(item), "dark"));
  } else {
    article.append(node("h3", data.project + " / " + data.task), node("p", data.message, "message"));
    if (pending) {
      const choices =
        data.mode === "approval"
          ? ["Approve", "Reject"]
          : data.mode === "yes-no"
            ? ["Yes", "No"]
            : data.choices;
      if (choices) for (const choice of choices) actions.append(button(choice, () => reply(item, choice)));
      else actions.append(button("Reply", () => reply(item), "dark"));
    } else {
      if (item.answer) article.append(node("p", "Verified reply · " + item.answer, "message"));
      if (state === "cancelled") article.append(node("p", "Cancelled"));
      actions.append(
        button("Delete", () =>
          modal(
            "Delete this message?",
            [
              node(
                "p",
                "This also removes the saved reply. An agent that has not checked yet will lose access to it.",
              ),
            ],
            "Delete",
            async () => {
              await api({ action: "delete", id: item.id });
              history.replaceState(null, "", location.pathname);
            },
          ),
        ),
      );
    }
  }
  article.append(actions);
  return article;
}
function renderFeed(data: Inbox) {
  const pending = data.items.filter((m) => m.state === "pending");
  el("count").textContent = pending.length
    ? String(pending.length) + (pending.length === 30 && data.more ? "+" : "")
    : "";
  const parts: HTMLElement[] = [];
  const page = (n: number) => openMessages(n);
  if (focusId()) parts.push(button("All messages", () => page(0)));
  parts.push(node("h2", "Needs your input"));
  if (!pending.length)
    parts.push(
      node(
        "p",
        focusId() && !data.items.length
          ? "This request is no longer available."
          : "No questions waiting for you.",
        "notice",
      ),
    );
  parts.push(...pending.map(card));
  if (!pending.length || data.items.length > pending.length) {
    parts.push(node("h2", "Activity"));
    if (!data.items.length) parts.push(node("p", "Task updates and verified replies will appear here."));
    parts.push(...data.items.filter((m) => m.state !== "pending").map(card));
  }
  const pager = node("div", "", "actions");
  if (offset) pager.append(button("Previous", () => page(Math.max(0, offset - 30))));
  if (data.more) pager.append(button("Next", () => page(offset + 30)));
  feed.replaceChildren(...parts, pager);
}

function settingRow(title: string, action: string, work: () => Promise<unknown>) {
  const line = node("div", "", "line");
  line.append(
    node("span", title),
    button(action, () =>
      modal(action + "?", [node("p", title)], action, async () => {
        await work();
      }),
    ),
  );
  return line;
}
function renderSettings(data: Inbox) {
  el("keys").replaceChildren(
    ...data.keys.map((key, i) =>
      settingRow("Passkey " + (i + 1) + " · " + date(key.created), "Remove passkey", () =>
        verify("remove-key", { id: key.id }),
      ),
    ),
  );
  el("pairs").replaceChildren(
    ...data.pairs.map((pair) =>
      settingRow(pair.agent + " · " + date(pair.created), "Unpair", async () => {
        const user = activeUser;
        await api({ action: "unpair", id: pair.id });
        await forget(user, pair.id);
      }),
    ),
  );
  if (data.pairs.length) {
    const help = node("details");
    help.append(node("summary", "How to review your hooks"), ...hookInstructions(data.pairs));
    el("pairs").append(help);
  }
  el("connections").replaceChildren(
    ...connected.map((c) =>
      settingRow(c.client + (c.canWrite ? " · Can send" : " · Read only"), "Disconnect", () =>
        assistantRequest("connections", session, { id: c.id }),
      ),
    ),
  );
  el("devices").replaceChildren(
    ...data.devices.map((d) =>
      settingRow(
        (d.id === currentDevice ? "This browser" : "Device") + " · " + date(d.created),
        "Remove device",
        async () => {
          await api({ action: "remove-device", id: d.id });
          if (d.id === currentDevice) {
            await (await registration?.pushManager.getSubscription())?.unsubscribe();
            currentDevice = "";
            localStorage.removeItem("agent-inbox-device");
            el("test-status").textContent = "";
          }
        },
      ),
    ),
  );
  const device = data.devices.find(
    (d) =>
      d.id === currentDevice &&
      Number(d.currentSession) === 1 &&
      "Notification" in window &&
      Notification.permission === "granted",
  );
  const enabled: string[] = device ? JSON.parse(device.prefs) : Object.keys(events);
  el("events").replaceChildren(
    node("legend", "Alert me about"),
    ...Object.entries(events).map(([value, title]) => {
      const label = node("label", title),
        box = node("input");
      box.type = "checkbox";
      box.value = value;
      box.checked = enabled.includes(value);
      label.prepend(box);
      return label;
    }),
  );
  el("push").textContent = !data.vapid
    ? "Push unavailable"
    : device
      ? "Save notification settings"
      : "Enable notifications";
  el<HTMLButtonElement>("push").disabled = !data.vapid;
  const steps = el("steps");
  steps.replaceChildren();
  const pushIssues = {
    storage: "The server could not open its private notification settings.",
    busy: "The notification service is busy. Try again in a moment.",
    keys: "The server needs a notification key.",
    setup: "The server could not finish setting up notifications.",
  };
  el("setup-description").textContent = !data.vapid
    ? (data.pushStatus ? pushIssues[data.pushStatus] : "Push delivery is unavailable on the server.") +
      " You can still check this inbox and reply with a passkey."
    : !data.keys.length
      ? "Add a passkey to verify each reply with your fingerprint, face or PIN."
      : !device
        ? "Enable notifications on this device. Only the agent and event type appear on your lock screen."
        : "Connect Codex or Claude with read and write access to start receiving messages.";
  if (!data.keys.length) steps.append(button("Add passkey", addKey, "dark"));
  if (!device && data.vapid) steps.append(button("Enable notifications", enablePush));
  el("test-push").hidden = !device || !data.vapid;
  if (!connected.some((c) => c.canWrite)) {
    const a = node("a", "Connect an agent →");
    a.href = "/account/assistants/";
    steps.append(a);
  }
  el("setup").hidden = (Boolean(data.vapid) && !steps.childElementCount) || feed.hidden;
}
async function enablePush() {
  const user = activeUser;
  el("test-status").textContent = "";
  if (!snapshot?.vapid) throw new Error("Push delivery is not configured on this server yet.");
  if (!registration || !("PushManager" in window) || !("Notification" in window))
    throw new Error("Install this app or use a browser with Web Push.");
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Allow notifications in your browser’s site settings.");
  const existing = await registration.pushManager.getSubscription();
  if (existing && !snapshot.devices.some((d) => d.id === currentDevice)) await existing.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: snapshot.vapid,
  });
  ensure(user);
  const selected = Array.from(
    document.querySelectorAll<HTMLInputElement>("#events input:checked"),
    (input) => input.value,
  );
  const result = await api<{ id: string }>({
    action: "subscribe",
    subscription: subscription.toJSON(),
    events: selected,
  });
  currentDevice = result.id;
  localStorage.setItem("agent-inbox-device", currentDevice);
  await refresh();
  status("Notification settings saved.");
}
el("push").onclick = () => void act(enablePush);
el("test-push").onclick = () =>
  void act(async () => {
    const user = activeUser;
    const output = el("test-status");
    const messages = {
      accepted: "The push service accepted the test. Check this device for the notification.",
      retry: "The push service has not accepted the test yet. We’ll retry automatically.",
      expired: "This subscription expired. Enable notifications again on this device.",
      failed: "The test could not be sent. Check your notification settings and try again.",
      queued: "Test notification queued for this browser.",
    };
    output.textContent = "Sending a test…";
    try {
      const { delivery } = await api<{ delivery?: keyof typeof messages }>({
        action: "test-push",
        id: currentDevice,
      });
      if (delivery === "expired") await refresh();
      ensure(user);
      output.textContent = messages[delivery ?? "queued"];
    } catch (error) {
      if (activeUser === user) output.textContent = errorText(error);
    }
  });
function tab(settings: boolean) {
  feed.hidden = settings;
  el("preferences").hidden = !settings;
  el("messages").setAttribute("aria-pressed", String(!settings));
  el("settings").setAttribute("aria-pressed", String(settings));
  el("setup").hidden = settings || (Boolean(snapshot?.vapid) && !el("steps").childElementCount);
}
el("settings").onclick = () => tab(true);
el("messages").onclick = () => void act(() => openMessages());
async function openMessages(start = 0, hash = "") {
  const user = activeUser;
  offset = start;
  history.replaceState(null, "", location.pathname + hash);
  tab(false);
  // A tap during navigation must never target a card from the previous view.
  el("setup").hidden = true;
  feed.replaceChildren(node("p", "Loading messages…", "notice"));
  try {
    await refresh();
  } catch (error) {
    if (user === activeUser) feed.replaceChildren(button("Try again", () => openMessages(start, hash)));
    throw error;
  }
}
async function refresh() {
  const seq = ++serial;
  const [data, access] = await Promise.all([
    api<Inbox>(undefined, focusId() ? "?id=" + focusId() : "?offset=" + offset),
    assistantRequest<{ connections: AssistantConnection[] }>("connections", session),
  ]);
  if (seq !== serial) return;
  connected = access.connections.filter((c) => c.utility === "Agent Inbox");
  snapshot = data;
  el("workspace").hidden = false;
  renderSettings(data);
  renderFeed(data);
  if (invitation && !review.open) {
    if (!data.keys.length) status("Add a passkey to finish pairing.");
    else pairing();
  }
}
function clear() {
  serial++;
  if (activeUser) invitation = "";
  activeUser = "";
  snapshot = undefined;
  connected = [];
  offset = 0;
  review.close();
  el("workspace").hidden = true;
  for (const id of ["feed", "keys", "pairs", "connections", "devices", "steps", "review-body", "test-status"])
    el(id).replaceChildren();
  el("account").textContent = "Account";
  el("count").textContent = "";
  status("");
  tab(false);
}
function showPairingSignInHint() {
  if (invitation) status("Sign in here, then scan the QR code on your computer again.");
}
subscribeSession((value) => {
  session = value;
  if (value.user && activeUser === value.user.id) return;
  clear();
  el("welcome").hidden = !!value.user;
  if (!value.user) {
    el<HTMLAnchorElement>("sign-in").href = accountHref(location.pathname);
    showPairingSignInHint();
    return;
  }
  activeUser = value.user.id;
  el("account").textContent = value.user.email;
  currentDevice = localStorage.getItem("agent-inbox-device") ?? "";
  void refresh().catch((error) => status(errorText(error)));
});
void refreshSession().catch(() => {
  el("welcome").hidden = false;
  status("Could not reach accounts. Reconnect and reload.");
});
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker
    .register("./sw.js", { scope: "./" })
    .then(() => navigator.serviceWorker.ready)
    .then((r) => {
      registration = r;
    })
    .catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (/^#[a-f0-9-]{36}$/.test(event.data?.open) && !busy) {
      if (review.open) review.close();
      if (activeUser) void act(() => openMessages(0, event.data.open));
      else history.replaceState(null, "", location.pathname + event.data.open);
    }
  });
}
window.addEventListener("hashchange", () => {
  if (location.hash === "#main") return;
  // A new deep link can reuse this tab while a previous pairing is still visible.
  if (!busy && review.open && (focusId() || location.hash.startsWith("#pair="))) review.close();
  if (location.hash.startsWith("#pair=")) {
    invitation = location.hash.slice(6);
    history.replaceState(null, "", location.pathname);
    if (!activeUser) showPairingSignInHint();
  }
  if (activeUser) void act(() => openMessages(0, focusId() ? location.hash : ""));
});
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  el("install").hidden = false;
  el("install").onclick = async () => {
    await (event as Event & { prompt(): Promise<void> }).prompt();
    el("install").hidden = true;
  };
});
window.addEventListener("pagehide", clear);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
setInterval(() => {
  if (
    !activeUser ||
    !snapshot ||
    busy ||
    document.hidden ||
    review.open ||
    feed.hidden ||
    feed.contains(document.activeElement)
  )
    return;
  const seq = serial;
  void api<Inbox>(undefined, focusId() ? "?id=" + focusId() : "?offset=" + offset)
    .then((data) => {
      if (seq !== serial || review.open || busy) return;
      if (JSON.stringify(data.items) !== JSON.stringify(snapshot?.items)) {
        snapshot = data;
        renderFeed(data);
      }
    })
    .catch(() => status("Unable to refresh. Check your connection."));
}, 12000);
