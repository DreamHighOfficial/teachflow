self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then((w) => (w.length ? w[0].focus() : clients.openWindow('./'))));
});
