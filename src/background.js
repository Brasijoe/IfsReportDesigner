// Öffnet das Side Panel per Klick auf das Extension-Icon.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error('[RD] setPanelBehavior', err));
