// Push only. Never persist private pages, replies or API responses.
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  const data = event.data?.json();
  const events = new Map([
    ["test", "Test notification"],
    ["complete", "Task complete"],
    ["blocked", "Task blocked"],
    ["question", "Question"],
    ["permission", "Permission request"],
    ["progress", "Progress update"],
  ]);
  if (
    !data ||
    !["Claude Code", "Claude", "Codex", "Agent Inbox"].includes(data.agent) ||
    !events.has(data.event) ||
    !/^[a-f0-9-]{36}$/.test(data.id)
  )
    return;
  event.waitUntil(
    self.registration.showNotification(data.agent, {
      body: events.get(data.event),
      icon: "icon-192.png",
      tag: data.id,
      data: { id: data.id },
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(self.registration.scope);
  target.hash = event.notification.data.id;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window" });
      const existing = clients.find((c) => new URL(c.url).pathname === target.pathname);
      if (!existing) return self.clients.openWindow(target.href);
      await existing.focus();
      existing.postMessage({ open: target.hash });
    })(),
  );
});
